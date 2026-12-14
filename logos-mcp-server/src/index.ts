#!/usr/bin/env node

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { existsSync } from "fs";
import {
  SERVER_NAME,
  SERVER_VERSION,
  LOGOS_DATA_DIR,
  LOGOS_CATALOG_DIR,
  DB_PATHS,
  BIBLIA_API_KEY,
  OPTIONAL_DB_NAMES,
  RESTORE_FOCUS,
  DEFAULT_BIBLE,
} from "./config.js";
import {
  DISPATCHED_NOTE,
  uiFollowUpHint,
  logosStateText,
  formatKnowledgeChoices,
  windowTitlesAvailable,
  windowTitleShows,
  emptySermonNote,
  openConfirmationText,
} from "./utils/tool-text.js";
import { resolveLimit, sanitizeLimit, toJsonText } from "./utils/output.js";
import { passageListsText, viewPassageLists } from "./utils/passage-lists.js";

// Service imports
import { getBibleText, searchBible, scanReferences, comparePassages, getAvailableBibles, getPassageWithContext } from "./services/biblia-api.js";
import { launchLogosUrl, isLogosRunning } from "./services/logos-app.js";
import {
  buildPassageUrl,
  buildResourceUrl,
  buildGuideUrl,
  buildFactbookUrl,
  buildWordStudyUrl,
  buildSearchUrl,
  lemmaLanguage,
  SEARCH_HISTORY_KIND,
  type SearchKind,
} from "./services/logos-urls.js";
import { resolveKnowledgeId, resolveGuideTarget, lookupKnowledgeLabels } from "./services/knowledge-lookup.js";
import { expandRange, parseReference } from "./services/reference-parser.js";
import { logosRawToHuman } from "./services/logos-books.js";
import {
  getUserHighlights,
  getClippings,
  getFavorites,
  getWorkflowTemplates,
  getWorkflowInstances,
  getReadingProgress,
  getUserNotes,
} from "./services/sqlite-reader.js";
import { searchCatalog, getResourceTypeSummary, typeLabel, getPreferredBibleResourceId, findPassageResources, resourceIdProblem, getResourceTitleInfo, getResourceIdsByTitle } from "./services/catalog-reader.js";
import { captureLogosPanel, getLogosWindowTitles } from "./services/screenshot-capture.js";
import { getReadingPlans, getResourceReadingProgress, getReadingHistory, getPassageLists, snapshotHistory, confirmWithResend, waitForHistoryVisit, lastVisitOfResources } from "./services/study-data.js";
import { readPanelText, readResourcePanelUnlocked, type PanelSelector } from "./services/panel-text.js";
import {
  listWindowsPanes,
  listWindowsPanels,
  readCautions,
  openedPanes,
  frontmostPanes,
  lastOpenedLine,
  replacedNote,
  chooseWindowsPane,
  readWindowsPane,
  tabShowsResource,
  windowsReadHeader,
  type WindowsPane,
} from "./services/panel-text-windows.js";
import { withUiLock } from "./utils/ui-lock.js";
import { openDb } from "./services/db.js";
import { sqliteEngine } from "./services/sqlite.js";
import { getSermons, getSermon } from "./services/documents-reader.js";
import { SOCRATIC_PROMPT_NAME, SOCRATIC_TOOL_NAME, socraticStudyText } from "./prompts/socratic.js";
import type { CaptureToolType, GuideTarget, GuideTargetResolution, HistoryTarget, HistoryConfirmation, PassageResource, ReadingPlan, ReadingProgress } from "./types.js";

function text(s: string) {
  return { content: [{ type: "text" as const, text: s }] };
}

const NO_BOOK_PANEL =
  "No book panel is open in Logos. Guides and searches have no text to read: open a book or Bible (open_resource, navigate_passage) first.";

function err(s: string) {
  return { content: [{ type: "text" as const, text: s }], isError: true as const };
}

function image(base64: string, description: string) {
  return {
    content: [
      { type: "image" as const, data: base64, mimeType: "image/png" },
      { type: "text" as const, text: description },
    ],
  };
}

function json(data: unknown) {
  return text(toJsonText(data));
}

const formatParam = z.enum(["text", "json"]).optional()
  .describe('Output format: "text" (default) for reading, or "json" for structured data — raw and readable references, ISO dates, resource IDs and titles — to process further');

const LOGOS_NOT_RUNNING =
  "Logos is not running. Ask the user to launch Logos first, or use get_bible_text / search_bible, which work without the app.";

// Canonical lowercase form of a Bible reference ("Ro 8:28" -> "romans 8:28",
// "Genesis 1:1-3" -> "genesis 1:1-3"). Returns null when the input isn't a
// parseable reference — callers fall back to plain string comparison then.
function canonicalReference(input: string): string | null {
  try {
    const ref = parseReference(input);
    let result = `${ref.book} ${ref.chapter}`;
    if (ref.verse !== undefined) {
      result += `:${ref.verse}`;
    }
    if (ref.endChapter !== undefined) {
      if (ref.endVerse !== undefined) {
        result += ref.endChapter === ref.chapter ? `-${ref.endVerse}` : `-${ref.endChapter}:${ref.endVerse}`;
      } else {
        result += `-${ref.endChapter}`;
      }
    }
    return result.toLowerCase();
  } catch {
    return null;
  }
}

function formatReadingPlan(p: ReadingPlan): string {
  const book = p.resourceTitle ?? p.resourceId;
  const header = `- **${p.title}**${book ? ` — ${book}` : ""}`;
  if (p.sessionsRead === null) {
    return `${header}\n  progress unknown (ReadSessions = "${p.unparsedReadSessions}")`;
  }
  if (p.completed) {
    return `${header}\n  all ${p.sessionsWithReadings} sessions read`;
  }
  if (p.sessionsWithReadings === 0) {
    return `${header}\n  no sessions stored for this plan`;
  }
  const parts = [`${p.sessionsRead} of ${p.sessionsWithReadings} sessions read`];
  if (p.nextReading) {
    const readings = p.nextReading.readings.map((r) => r.reference).join(", ");
    parts.push(`next: ${readings}${p.nextReading.date ? ` (${p.nextReading.date})` : ""}`);
  }
  if (p.daysBehind !== null) parts.push(`${p.daysBehind} days behind`);
  return `${header}\n  ${parts.join(" · ")}`;
}

function formatReadingLists(progress: ReadingProgress): string {
  const sections: string[] = [
    `## Reading Lists\n\n**Overall**: ${progress.completedItems}/${progress.totalItems} items (${progress.percentComplete}%)`,
  ];
  if (progress.statuses.length > 0) {
    sections.push(progress.statuses.map((s) => `- **${s.title}** by ${s.author} — ${s.statusLabel}`).join("\n"));
  }
  if (progress.items.length > 0) {
    const MAX_ITEMS = 20;
    const itemLines = progress.items.slice(0, MAX_ITEMS).map((i) => `- ${i.isRead ? "[read]" : "[unread]"} ${i.readingListPath}`);
    const extra = progress.items.length > MAX_ITEMS ? `\n+${progress.items.length - MAX_ITEMS} more` : "";
    sections.push(`### Items\n\n${itemLines.join("\n")}${extra}`);
  }
  return sections.join("\n\n");
}

// Logos does not report a Factbook ID that does not exist: the panel keeps
// showing the previous entry, while history still records a row for the
// request under the previous entry's name. So a confirmed open is only
// trusted when the name Logos reports is one it lists for the requested ID.
function factbookCaution(kbId: string, confirmation: HistoryConfirmation): string {
  if (confirmation.status !== "confirmed") return "";
  // Logos records a Factbook visit with the entry's name in the title
  // ("Factbook | Abraham") and an empty subtitle.
  const shownName = (confirmation.visit.subtitle ?? confirmation.visit.title.replace(/^Factbook\s*\|\s*/i, "")).trim();
  if (!shownName) return "";
  let labels: string[];
  try {
    labels = lookupKnowledgeLabels(kbId);
  } catch {
    return "";
  }
  if (labels.length === 0) return "";
  const shown = shownName.toLowerCase();
  return labels.some((l) => l.trim().toLowerCase() === shown)
    ? ""
    : ` Caution: Logos's Factbook reports "${shownName}", which is not a name Logos lists for \`${kbId}\`, so the entry may not have opened. Check the panel.`;
}

// Whether an open that Logos does not confirm is sent once more. macOS only:
// there a guide can open as an empty tab on the first try and fill in on the
// second. On Windows a link sent to a busy Logos can start a second Logos
// process that opens nothing, so repeating it could add to the problem.
const RESEND_UNCONFIRMED = process.platform === "darwin";

// Open a link and wait for Logos to record the visit, as one serialised UI
// operation: a second open running alongside could otherwise be mistaken for
// this one in the history check.
function openAndConfirm(
  target: HistoryTarget,
  build: () => string
): Promise<{ success: true; confirmation: HistoryConfirmation } | { success: false; error: string }> {
  return withUiLock(async () => {
    const before = snapshotHistory(target);
    const result = await launchLogosUrl(build);
    if (!result.success) return { success: false as const, error: result.error ?? "unknown error" };
    const resend = RESEND_UNCONFIRMED ? async () => (await launchLogosUrl(build)).success : null;
    let confirmation = await confirmWithResend(target, before, resend);
    // No new history row, only an earlier visit: that is a likelihood, not a
    // sighting. Where window titles can be read, one that names the visit
    // settles it.
    if (confirmation.status === "seen_before" && windowTitlesAvailable()) {
      const titles = await getLogosWindowTitles();
      if (windowTitleShows(titles, confirmation.visit)) {
        confirmation = { status: "already_open", visit: confirmation.visit };
      }
    }
    return { success: true as const, confirmation };
  });
}

async function main() {
  const server = new McpServer({ name: SERVER_NAME, version: SERVER_VERSION });

  // ── 1. navigate_passage ──────────────────────────────────────────────────
  server.tool(
    "navigate_passage",
    "SIDE EFFECT ONLY — opens the Logos UI on screen; returns no data. Open a Bible passage in the Logos Bible Software UI, in bible_resource_id if given, otherwise in the user's preferred Bible. Provide a reference like 'Genesis 1:1' or 'Romans 8:28-30'. Use to show the user a passage in Logos, or to position the app before capture_panel_screenshot. Waits several seconds for Logos to confirm the passage opened and reports what it opened.",
    {
      reference: z.string().describe("Bible reference (e.g., 'Genesis 1:1', 'Romans 8:28-30')"),
      bible_resource_id: z.string().optional()
        .describe("Resource ID of the Bible to open it in, e.g. 'LLS:LEB' (find IDs with get_library_catalog type 'Bible'). Default: the user's preferred Bible"),
    },
    async ({ reference, bible_resource_id }) => {
      const problem = bible_resource_id ? resourceIdProblem(bible_resource_id) : null;
      if (problem) return err(problem);
      if (!(await isLogosRunning())) return text(LOGOS_NOT_RUNNING);
      // With no Bible named, the link opens the user's preferred Bible; the
      // history check then accepts whichever resource landed on the reference.
      const target: HistoryTarget = { kind: "resource", resourceId: bible_resource_id, reference };
      const opened = await openAndConfirm(target, () => buildPassageUrl(reference, bible_resource_id));
      if (!opened.success) return err(`Failed to open passage: ${opened.error}`);
      const what = bible_resource_id
        ? `Bible passage ${reference} in \`${bible_resource_id}\``
        : `Bible passage ${reference} in the preferred Bible`;
      return text(openConfirmationText(opened.confirmation, what, "bible"));
    }
  );

  // ── 2. get_bible_text ────────────────────────────────────────────────────
  server.tool(
    "get_bible_text",
    `Retrieve the text of a Bible passage. Default version: ${DEFAULT_BIBLE} (set LOGOS_DEFAULT_BIBLE to change). Provide a reference like 'Genesis 1:1-5', 'Romans 8:28-30' or 'Romanos 8:28-30' (English and Spanish book names accepted). Returns the passage text with its version. Useful for reading Scripture directly when the Logos app isn't running or when plain text is enough.`,
    {
      passage: z.string().describe("Bible reference (e.g., 'Genesis 1:1-5', 'John 3:16')"),
      bible: z.string().optional()
        .describe(`Bible version code, case-insensitive (default ${DEFAULT_BIBLE}; also RVR60, RVA, LEB, KJV, ASV and more). Served by the free Biblia web API (requires network + BIBLIA_API_KEY), NOT the user's Logos library. Call get_available_bibles for the full list.`),
    },
    async ({ passage, bible }) => {
      try {
        const result = await getBibleText(passage, bible);
        return text(`**${result.passage}** (${result.bible})\n\n${result.text}`);
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        const note = msg.includes("BIBLIA_API_KEY")
          ? "\n\nNote: only the Biblia-backed Bible-text tools need this key — the Logos library, notes, highlights, navigation, and screenshot tools all still work."
          : "";
        return err(`${msg}${note}`);
      }
    }
  );

  // ── 3. get_passage_context ───────────────────────────────────────────────
  server.tool(
    "get_passage_context",
    "Get a Bible passage along with surrounding verses for context. Useful when examining a verse that might be taken out of context. Returns the passage text with its version.",
    {
      passage: z.string().describe("Bible reference to center on"),
      context_verses: z.number().optional().describe("Verses before/after to include (default: 5)"),
      bible: z.string().optional()
        .describe(`Bible version code, case-insensitive (default ${DEFAULT_BIBLE}; also RVR60, RVA, LEB, KJV, ASV and more). Served by the free Biblia web API (requires network + BIBLIA_API_KEY), NOT the user's Logos library. Call get_available_bibles for the full list.`),
    },
    async ({ passage, context_verses, bible }) => {
      try {
        const result = await getPassageWithContext(passage, Math.max(0, Math.floor(context_verses ?? 5)), bible);
        return text(`**${result.passage}** (${result.bible}) — context around ${passage}\n\n${result.text}`);
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        const note = msg.includes("BIBLIA_API_KEY")
          ? "\n\nNote: only the Biblia-backed Bible-text tools need this key — the Logos library, notes, highlights, navigation, and screenshot tools all still work."
          : "";
        return err(`${msg}${note}`);
      }
    }
  );

  // ── 4. search_bible ──────────────────────────────────────────────────────
  server.tool(
    "search_bible",
    "Search the Bible for a word, phrase, or topic. Returns matching verses with previews. Useful for topical studies and finding related passages. NOTE: multiple words are matched as OR by default — 'traditions delivered handed down' returns any verse containing any of those terms. Pass match='phrase' to find the words together as a phrase.",
    {
      query: z.string().describe("Search terms (e.g., 'justification by faith')"),
      match: z.enum(["any", "phrase"]).optional()
        .describe("'any' (default) matches verses containing ANY of the words; 'phrase' matches the words together as a contiguous phrase."),
      limit: z.number().optional().describe("Max results (default: 20)"),
      bible: z.string().optional()
        .describe(`Bible version code, case-insensitive (default ${DEFAULT_BIBLE}; also RVR60, RVA, LEB, KJV, ASV and more). Served by the free Biblia web API (requires network + BIBLIA_API_KEY), NOT the user's Logos library. Call get_available_bibles for the full list.`),
    },
    async ({ query, match, limit, bible }) => {
      try {
        const result = await searchBible(query, { limit: sanitizeLimit(limit, 20), bible, match });
        if (result.resultCount === 0) {
          const hint = (match ?? "any") === "phrase"
            ? " Try match='any' to match the words separately."
            : "";
          return text(`No results for ${result.query}.${hint}`);
        }
        const lines = result.results.map((r) => `**${r.title}**: ${r.preview}`);
        return text(`Found ${result.resultCount} results for ${result.query}:\n\n${lines.join("\n\n")}`);
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        const note = msg.includes("BIBLIA_API_KEY")
          ? "\n\nNote: only the Biblia-backed Bible-text tools need this key — the Logos library, notes, highlights, navigation, and screenshot tools all still work."
          : "";
        return err(`${msg}${note}`);
      }
    }
  );

  // ── 5. get_cross_references ──────────────────────────────────────────────
  server.tool(
    "get_cross_references",
    "Find verses with overlapping key vocabulary using Biblia full-text search. NOTE: this is keyword similarity, not a curated cross-reference index — results share wording, not necessarily theology or true parallels. Returns matching verses with previews.",
    {
      passage: z.string().describe("Bible reference (e.g., 'Romans 8:28')"),
      key_terms: z.string().optional().describe("Specific terms to search instead of auto-extracting"),
    },
    async ({ passage, key_terms }) => {
      try {
        let searchQuery: string;
        if (key_terms) {
          searchQuery = key_terms;
        } else {
          const passageResult = await getBibleText(passage);
          const stopWords = new Set([
            "the","a","an","and","or","but","in","on","at","to","for","of","with",
            "by","from","is","are","was","were","be","been","have","has","had","do",
            "does","did","will","would","could","should","may","might","shall","that",
            "this","these","those","it","its","he","she","they","them","his","her",
            "their","not","no","nor","as","if","then","than","so","all","who","which",
            "what","when","where","how","i","me","my","we","us","you","your","him",
            "up","out","into","upon",
          ]);
          const words = passageResult.text
            .replace(/[^\w\s]/g, "")
            .split(/\s+/)
            .filter((w) => w.length > 3 && !stopWords.has(w.toLowerCase()))
            .slice(0, 5);
          searchQuery = words.join(" ");
        }
        const results = await searchBible(searchQuery, { limit: 15 });
        // Exclude the source verse itself. Compare canonical parsed forms so
        // abbreviations/formatting differences ("Ro 8:28" vs "Romans 8:28")
        // still match; fall back to the old string comparison when either
        // side fails to parse.
        const canonicalPassage = canonicalReference(passage);
        const filtered = results.results.filter((r) => {
          const canonicalTitle = canonicalReference(r.title);
          if (canonicalTitle !== null && canonicalPassage !== null) {
            return canonicalTitle !== canonicalPassage;
          }
          return r.title.toLowerCase() !== passage.toLowerCase();
        });
        if (filtered.length === 0) return text(`No cross-references found for ${passage}.`);
        const lines = filtered.map((r) => `**${r.title}**: ${r.preview}`);
        return text(`Cross-references for **${passage}**:\n\n${lines.join("\n\n")}`);
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        const note = msg.includes("BIBLIA_API_KEY")
          ? "\n\nNote: only the Biblia-backed Bible-text tools need this key — the Logos library, notes, highlights, navigation, and screenshot tools all still work."
          : "";
        return err(`${msg}${note}`);
      }
    }
  );

  // ── 6. get_user_notes ────────────────────────────────────────────────────
  server.tool(
    "get_user_notes",
    "Read the user's study notes from Logos Bible Software. Can filter by notebook title, full-text query, or Bible passage anchor. Returns note content, dates, anchors, and tags.",
    {
      notebook_title: z.string().optional().describe("Filter by notebook title (partial match)"),
      query: z.string().optional().describe("Only notes whose text contains this (case-insensitive)"),
      passage: z.string().optional().describe("Only notes anchored within this book, chapter or verse range, e.g. 'John', 'Romans 8' or 'Romans 8:28-30'"),
      limit: z.number().optional().describe("Max notes to return (default: 20; up to 1000 with format 'json')"),
      format: formatParam,
    },
    async ({ notebook_title, query, passage, limit, format }) => {
      const notes = getUserNotes({ notebookTitle: notebook_title, query, passage, limit: resolveLimit(limit, 20, format) });
      if (format === "json") return json(notes);
      if (notes.length === 0) {
        if (notebook_title) {
          return text(`No notes matched notebook '${notebook_title}'. Try get_user_notes without filters to see all notebooks, or check the spelling.`);
        }
        if (query) {
          return text(`No notes matched query "${query}". Try removing the filter or broadening the search.`);
        }
        if (passage) {
          return text(`No notes matched passage '${passage}'. Try a different passage, or call get_user_notes without the passage filter to see all notes.`);
        }
        return text("No notes matched this query.");
      }
      const lines = notes.map((n) => {
        const header = n.notebookTitle ? `[${n.notebookTitle}]` : "[No notebook]";
        const date = n.modifiedDate ?? n.createdDate;
        const anchor = n.anchorReference ? ` — anchored to ${n.anchorReference}` : "";
        const tags = n.tags.length > 0 ? ` [tags: ${n.tags.join(", ")}]` : "";
        return `${header}${anchor}${tags} (${date})\n${n.content}`;
      });
      return text(`Found ${notes.length} notes:\n\n${lines.join("\n\n---\n\n")}`);
    }
  );

  // ── 7. get_user_highlights ───────────────────────────────────────────────
  server.tool(
    "get_user_highlights",
    "Read the user's highlights and visual markup from Logos Bible Software. Shows which passages have been highlighted and with what styles. Returns each highlight's style, the resource title it lives in, the Bible passage it covers, and its date.",
    {
      resource_id: z.string().optional().describe("Filter by resource ID"),
      style_name: z.string().optional().describe("Filter by highlight style name"),
      passage: z
        .string()
        .optional()
        .describe("Only highlights anchored within this book, chapter or verse range, e.g. 'Job', 'Ephesians 1' or 'Ephesians 1:3-14'"),
      limit: z.number().optional().describe("Max highlights to return (default: 50; up to 1000 with format 'json')"),
      format: formatParam,
    },
    async ({ resource_id, style_name, passage, limit, format }) => {
      const highlights = getUserHighlights({
        resourceId: resource_id,
        styleName: style_name,
        passage,
        limit: resolveLimit(limit, 50, format),
      });
      if (format === "json") return json(highlights);
      if (highlights.length === 0) {
        const filter = passage
          ? `passage '${passage}'`
          : resource_id
            ? `resource '${resource_id}'`
            : style_name
              ? `style '${style_name}'`
              : null;
        return text(filter
          ? `No highlights matched ${filter}. Try removing the filters to see all highlights.`
          : "No highlights matched this query.");
      }
      const lines = highlights.map((h) => {
        const title = h.resourceTitle ?? h.resourceId;
        const ref = h.reference ? ` — ${h.reference}` : "";
        const date = h.syncDate ? ` (${h.syncDate.slice(0, 10)})` : "";
        return `- **${h.styleName}** — ${title}${ref}${date}`;
      });
      return text(`Found ${highlights.length} highlights:\n\n${lines.join("\n")}`);
    }
  );

  // ── 8. get_clippings ─────────────────────────────────────────────────────
  server.tool(
    "get_clippings",
    "Read the user's saved clippings from Logos (excerpt text from resources the user clipped). Returns clipping titles, excerpt content, source resource, collection, tags, and notes.",
    {
      resource_id: z.string().optional().describe("Filter by resource ID"),
      tag: z.string().optional().describe("Filter by clipping tag text (partial match)"),
      limit: z.number().optional().describe("Max clippings to return (default: 20; up to 1000 with format 'json')"),
      format: formatParam,
    },
    async ({ resource_id, tag, limit, format }) => {
      const clippings = getClippings({
        resourceId: resource_id,
        tag,
        limit: resolveLimit(limit, 20, format),
      });
      if (format === "json") return json(clippings);

      if (clippings.length === 0) {
        const filter = resource_id ? `resource '${resource_id}'` : tag ? `tag '${tag}'` : null;
        return text(filter
          ? `No clippings matched ${filter}. Try removing the filters to see all clippings.`
          : "No clippings matched this query.");
      }

      const lines = clippings.map((c) => {
        const heading = c.title ? `**${c.title}**` : `**${c.resourceId}**`;
        const content = c.content ?? "(no content)";
        const source = `Source: ${c.resourceId}${c.collectionTitle ? ` | Collection: ${c.collectionTitle}` : ""}`;
        const tags = c.tags ? `Tags: ${c.tags}` : null;
        const notes = c.notes ? `Notes: ${c.notes}` : null;
        return [heading, content, source, tags, notes].filter(Boolean).join("\n");
      });

      return text(`Found ${clippings.length} clippings:\n\n${lines.join("\n\n---\n\n")}`);
    }
  );

  // ── 9. get_favorites ─────────────────────────────────────────────────────
  server.tool(
    "get_favorites",
    "List the user's saved favorites/bookmarks in Logos Bible Software. Returns each favorite's title and the command it runs.",
    {
      limit: z.number().optional().describe("Max favorites to return (default: 30; up to 1000 with format 'json')"),
      format: formatParam,
    },
    async ({ limit, format }) => {
      const favorites = getFavorites(resolveLimit(limit, 30, format));
      if (format === "json") return json(favorites);
      if (favorites.length === 0) return text("No favorites found — the Logos favorites database appears empty.");
      const lines = favorites.map((f) => `- **${f.title}** → ${f.appCommand}`);
      return text(`Found ${favorites.length} favorites:\n\n${lines.join("\n")}`);
    }
  );

  // ── 10. get_reading_progress ─────────────────────────────────────────────
  server.tool(
    "get_reading_progress",
    "Show the user's Logos reading plans: for each plan its book, how many sessions are read, the next reading with its scheduled date, and how many days behind schedule it is. Also shows lists from Logos's older reading-list store when it has any. Use format 'json' for structured data (e.g. to build a new plan from where the user is).",
    { format: formatParam },
    async ({ format }) => {
      const plans = getReadingPlans();
      let lists: ReadingProgress | null;
      try {
        lists = getReadingProgress();
      } catch {
        lists = null; // ReadingLists.db absent
      }
      if (format === "json") return json({ readingPlans: plans, readingLists: lists });
      if (plans === null && lists === null) {
        return err("No reading plan store found (neither ReadingPlan.db nor ReadingLists.db). Run diagnose to check the Logos data paths.");
      }

      const sections: string[] = [];
      if (plans !== null) {
        sections.push(plans.length > 0
          ? `## Reading Plans\n\n${plans.map(formatReadingPlan).join("\n\n")}`
          : "## Reading Plans\n\nNo reading plans found.");
      }
      // Logos 54 keeps an empty older store; show it only when it is the only
      // store or actually holds lists.
      if (lists !== null && (plans === null || lists.statuses.length > 0 || lists.items.length > 0)) {
        sections.push(formatReadingLists(lists));
      }
      return text(sections.join("\n\n"));
    }
  );

  // ── 11. open_word_study ──────────────────────────────────────────────────
  server.tool(
    "open_word_study",
    "SIDE EFFECT ONLY — opens the Logos UI on screen; returns no data. Open Bible Word Study in Logos for a Greek, Hebrew, or English word. The study runs on the word given: pass Greek or Hebrew in its own script (e.g. 'ἀγάπη', 'חֶסֶד') for an original-language study; a transliteration such as 'agape' is studied as an English word. Waits several seconds for Logos to confirm and reports what it opened.",
    { word: z.string().describe("The word to study, in its own script (e.g., 'ἀγάπη', 'חֶסֶד', 'justification')") },
    async ({ word }) => {
      if (!(await isLogosRunning())) return text(LOGOS_NOT_RUNNING);
      // Logos records the study under "lemma.lbs.<lang>.<word>".
      const lemma = `lemma.lbs.${lemmaLanguage(word)}.${word.trim()}`;
      const target: HistoryTarget = { kind: "guide", guideTitle: "Bible Word Study", lemma };
      const opened = await openAndConfirm(target, () => buildWordStudyUrl(word));
      if (!opened.success) return err(`Failed to open word study: ${opened.error}`);
      return text(openConfirmationText(opened.confirmation, `Bible Word Study on "${word}"`, "wordstudy"));
    }
  );

  // ── 12. open_factbook ────────────────────────────────────────────────────
  server.tool(
    "open_factbook",
    "SIDE EFFECT ONLY — opens the Logos UI on screen; returns no data. Open the Logos Factbook for a person, place, event, or topic (e.g., 'Moses', 'Jerusalem', 'Passover'). The name is looked up in Logos's own index; when it matches several entries (e.g. Moses the person and Moses the topic) nothing opens and the reply lists them — call again with kb_id. Waits several seconds for Logos to confirm the entry opened and reports what it opened.",
    {
      topic: z.string().optional().describe("Name to look up (e.g., 'Moses', 'Jerusalem', 'Passover')"),
      kb_id: z.string().optional()
        .describe("Knowledge-base ID to open directly (e.g., 'bk.#Moses'), as listed when a topic name is ambiguous. Takes precedence over topic"),
    },
    async ({ topic, kb_id }) => {
      const input = kb_id ?? topic;
      if (!input) return err("Provide a topic name or a kb_id.");
      if (!(await isLogosRunning())) return text(LOGOS_NOT_RUNNING);

      const resolution = resolveKnowledgeId(input);
      if (resolution.status === "unavailable") return err(resolution.message);
      if (resolution.status === "not_found") {
        return text(`No Factbook entry named "${input}". Check the spelling or try a broader name; a knowledge-base ID such as "bk.#Moses" can also be passed as kb_id.`);
      }
      if (resolution.status === "ambiguous") {
        return text(`"${input}" matches ${resolution.matches.length} Factbook entries, so nothing was opened. Call open_factbook again with kb_id set to the one you mean:\n\n${formatKnowledgeChoices(resolution.matches)}`);
      }
      const { entry } = resolution;
      // An ID missing from the index almost certainly does not exist. Logos
      // still records a history row for it while showing the previous entry,
      // so the history check cannot be trusted here: send it and say so.
      if (resolution.indexed === false) {
        const sent = await withUiLock(() => launchLogosUrl(() => buildFactbookUrl(entry.id)));
        if (!sent.success) return err(`Failed to open Factbook: ${sent.error}`);
        return text(`Sent Factbook ID \`${entry.id}\` to Logos, but that ID is not in Logos's index, so it probably does not exist. Logos does not report a missing entry: its Factbook keeps showing the previous one. Look the name up with the topic parameter instead.`);
      }
      const opened = await openAndConfirm({ kind: "factbook", kbId: entry.id }, () => buildFactbookUrl(entry.id));
      if (!opened.success) return err(`Failed to open Factbook: ${opened.error}`);
      const what = `Factbook entry ${entry.label} (\`${entry.id}\`)`;
      return text(openConfirmationText(opened.confirmation, what, "factbook") + factbookCaution(entry.id, opened.confirmation));
    }
  );

  // ── 13. get_study_workflows ──────────────────────────────────────────────
  server.tool(
    "get_study_workflows",
    "List available study workflow templates and active workflow instances from Logos Bible Software. Workflows provide structured, step-by-step study approaches like 'Inductive Bible Study', 'Lectio Divina', etc. Returns template titles and instance progress.",
    {
      include_instances: z.boolean().optional().describe("Also show active workflow instances (default: true)"),
      instance_limit: z.number().optional().describe("Max active instances to return (default: 10; up to 1000 with format 'json')"),
      format: formatParam,
    },
    async ({ include_instances, instance_limit, format }) => {
      const templates = getWorkflowTemplates();
      if (format === "json") {
        const instances = include_instances !== false ? getWorkflowInstances(resolveLimit(instance_limit, 10, format)) : [];
        return json({ templates, instances });
      }
      const sections: string[] = [];
      if (templates.length > 0) {
        const tLines = templates.map((t) => `- **${t.title}** (${t.externalId})`);
        sections.push(`## Workflow Templates\n\n${tLines.join("\n")}`);
      } else {
        sections.push("No workflow templates found.");
      }
      if (include_instances !== false) {
        const instances = getWorkflowInstances(sanitizeLimit(instance_limit, 10));
        if (instances.length > 0) {
          // The instance key is a raw Logos anchor ("bible.70.1.4-70.1.14").
          // Decode it to a canonical reference. Titles usually carry the
          // passage too, but they are free text and may not; the key always
          // has it. Non-bible keys (topic studies, e.g. "bk.%goodnessOfGod")
          // do not decode and stay raw.
          const iLines = instances.map((i) => {
            const status = i.completedDate ? "Completed" : `Step: ${i.currentStep ?? "unknown"}`;
            const subject = logosRawToHuman(i.key) ?? i.key;
            return `- **${i.title}** — ${subject} · ${status}, ${i.completedSteps.length} steps done`;
          });
          sections.push(`## Active Instances\n\n${iLines.join("\n")}`);
        }
      }
      return text(sections.join("\n\n"));
    }
  );

  // ── 14. get_library_catalog ──────────────────────────────────────────────
  server.tool(
    "get_library_catalog",
    "Search the user's Logos library catalog by type, author, keyword or language. By default returns only LICENSED resources (the catalog also lists titles merely available for purchase; pass licensed_only=false to include them — they are flagged 'not licensed'). Returns title, author, resource ID, type, languages and license status. Useful for finding resources to open with open_resource.",
    {
      type: z.string().optional().describe("Filter by resource type — a human label from get_resource_types (e.g., 'commentary'), matching exactly the resources counted under it, or a raw dotted type or part of one (e.g., 'text.monograph.commentary.bible')"),
      query: z.string().optional().describe("Search titles, descriptions, and subjects"),
      author: z.string().optional().describe("Filter by author name"),
      language: z.string().optional().describe("ISO language code, e.g. 'es' (Spanish), 'en', 'grc' (Greek), 'he' (Hebrew)"),
      licensed_only: z.boolean().optional().describe("Only resources the user actually owns (default: true). Set false to also see catalog entries not licensed."),
      limit: z.number().optional().describe("Max results to return (default: 25; up to 1000 with format 'json')"),
      format: formatParam,
    },
    async ({ type, query, author, language, licensed_only, limit, format }) => {
      try {
        const resources = searchCatalog({ type, query, author, language, licensedOnly: licensed_only ?? true, limit: resolveLimit(limit, 25, format) });
        if (format === "json") return json(resources.map((r) => ({ ...r, typeLabel: typeLabel(r.type) })));
        if (resources.length === 0) {
          if (type) {
            return text(`No resources matched type '${type}'. The type filter accepts either a human label from get_resource_types (e.g. 'Commentary') or a raw dotted type (e.g. 'text.monograph.commentary.bible'). Call get_resource_types to see valid labels, or remove the filter.`);
          }
          return text("No matches for this query.");
        }
        const lines = resources.map((r) => {
          const authorStr = r.authors ? ` — ${r.authors}` : "";
          const label = typeLabel(r.type);
          const lang = r.languages ? ` | Lang: ${r.languages}` : "";
          const lic = r.licensed ? "" : " | not licensed (not owned)";
          const pub = [r.publishers, r.publicationDate].filter(Boolean).join(", ");
          const pubStr = pub ? ` | ${pub}` : "";
          return `- **${r.title}**${authorStr}\n  ID: \`${r.resourceId}\` | Type: ${label}${lang}${pubStr}${lic}`;
        });
        const scope = licensed_only === false ? "catalog entries (licensed and not)" : "licensed resources";
        return text(`Found ${resources.length} ${scope}:\n\n${lines.join("\n\n")}`);
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        return err(`Library catalog error: ${msg}`);
      }
    }
  );

  // ── 15. open_resource ─────────────────────────────────────────────────────
  server.tool(
    "open_resource",
    "SIDE EFFECT ONLY — opens the Logos UI on screen; returns no data. Open a specific resource (commentary, lexicon, etc.) in Logos, optionally at a Bible passage. Use to show the user a resource, or to position Logos before capture_panel_screenshot. Waits several seconds for Logos to confirm the resource opened and reports what it opened.",
    {
      resource_id: z.string().describe("Resource ID from the library catalog (e.g., 'LLS:CLVNCOMM')"),
      reference: z.string().optional().describe("Bible reference to navigate to within the resource (e.g., 'Romans 12:1')"),
    },
    async ({ resource_id, reference }) => {
      const problem = resourceIdProblem(resource_id);
      if (problem) return err(problem);
      if (!(await isLogosRunning())) return text(LOGOS_NOT_RUNNING);
      const target: HistoryTarget = { kind: "resource", resourceId: resource_id, reference };
      const opened = await openAndConfirm(target, () => buildResourceUrl(resource_id, reference));
      if (!opened.success) return err(`Failed to open resource: ${opened.error}`);
      const what = `resource \`${resource_id}\`${reference ? ` at ${reference}` : ""}`;
      return text(openConfirmationText(opened.confirmation, what, "resource"));
    }
  );

  // ── 16. open_guide ────────────────────────────────────────────────────────
  server.tool(
    "open_guide",
    "SIDE EFFECT ONLY — opens the Logos UI on screen; returns no data. Open a guide in Logos: a Passage Guide or Exegetical Guide for a Bible passage, or a Topic Guide for a topic. A topic name is looked up in Logos's own index; when it matches several entries nothing opens and the reply lists their IDs — call again with one as reference. Waits several seconds for Logos to confirm the guide opened and reports what it opened.",
    {
      guide_type: z.string()
        .describe("Guide title as shown in Logos: 'Passage Guide', 'Exegetical Guide' or 'Topic Guide' (verified); 'Sermon Starter Guide' opens without its theme (Logos ignores the subject in the link)"),
      reference: z.string()
        .describe("Bible reference for Passage/Exegetical guides (e.g., 'Romans 12:1'); for Topic Guide a topic name (e.g., 'Sabbath') or knowledge-base ID (e.g., 'bk.%Sabbath')"),
    },
    async ({ guide_type, reference }) => {
      if (!(await isLogosRunning())) return text(LOGOS_NOT_RUNNING);

      const resolution: GuideTargetResolution = resolveGuideTarget(guide_type, reference);
      if (resolution.status === "unavailable") return err(resolution.message);
      if (resolution.status === "invalid") return err(`Failed to open guide: ${resolution.message}`);
      if (resolution.status === "not_found") {
        return text(`No ${guide_type} subject named "${reference}". Check the spelling, or pass a knowledge-base ID such as "bk.%Sabbath" as reference.`);
      }
      if (resolution.status === "ambiguous") {
        return text(`"${reference}" matches ${resolution.matches.length} entries, so nothing was opened. Call open_guide again with reference set to the ID you mean:\n\n${formatKnowledgeChoices(resolution.matches)}`);
      }

      const target: GuideTarget =
        resolution.status === "bible"
          ? { kind: "bible", reference: resolution.reference }
          : { kind: "kb", id: resolution.entry.id };
      const subject =
        resolution.status === "bible" ? resolution.reference : `${resolution.entry.label} (\`${resolution.entry.id}\`)`;
      const historyTarget: HistoryTarget = { kind: "guide", guideTitle: guide_type, subject: target };
      const opened = await openAndConfirm(historyTarget, () => buildGuideUrl(guide_type, target));
      if (!opened.success) return err(`Failed to open guide: ${opened.error}`);
      return text(openConfirmationText(opened.confirmation, `${guide_type} for ${subject}`, "guide"));
    }
  );

  // ── 17. search_all ────────────────────────────────────────────────────────
  server.tool(
    "search_all",
    "SIDE EFFECT ONLY — opens the Logos UI on screen; returns no data. Run a search in Logos's Search panel: across everything (default), in Bible text only, or in library books only. Use for broad research. Waits several seconds for Logos to confirm the search opened and reports what it opened.",
    {
      query: z.string().describe("Search query (e.g., 'justification by faith', 'baptism')"),
      kind: z.enum(["all", "bible", "books"]).optional()
        .describe("Search scope: 'all' = everything (default), 'bible' = Bible text, 'books' = library resources."),
    },
    async ({ query, kind }) => {
      if (!(await isLogosRunning())) return text(LOGOS_NOT_RUNNING);
      const searchKind: SearchKind = kind ?? "all";
      const target: HistoryTarget = { kind: "search", query, searchKind: SEARCH_HISTORY_KIND[searchKind] };
      const opened = await openAndConfirm(target, () => buildSearchUrl(query, searchKind));
      if (!opened.success) return err(`Failed to open search: ${opened.error}`);
      const scope =
        searchKind === "all" ? "across all resources" : searchKind === "bible" ? "in Bible text" : "in library books";
      // Bible and Books searches reuse the resource scope last chosen in that tab.
      const scopeNote =
        searchKind === "all"
          ? ""
          : " Logos reuses the resource scope last chosen in that search tab, so results may be limited to it.";
      return text(openConfirmationText(opened.confirmation, `search for "${query}" ${scope}`, "searchall") + scopeNote);
    }
  );

  // ── 25. read_panel_text ───────────────────────────────────────────────────
  server.tool(
    "read_panel_text",
    "Read the TEXT of a book panel open in Logos (commentary, lexicon, book, Bible). Returns real text, not an image — prefer this over capture_panel_screenshot when you need to quote or analyze content. Typical flow: open_resource (or navigate_passage) → read_panel_text. Use `pages` to scroll and read several screens in one call. Guides and searches have no text to read. On Windows it reads the panel through the accessibility interface, with no mouse or clipboard, even while Logos is behind other windows or minimized; the reply names the book from the panel's tab and lists the other panels showing; reading more than one screen brings Logos forward for a moment to page, then hands focus back. On macOS it drag-selects the visible text, copies it and returns the clipboard plus the citation Logos attaches (title, editor, publisher, year, pages); it moves the mouse and takes focus for a few seconds, and the Logos window must not be covered by other windows.",
    {
      pages: z.number().int().min(1).max(20).optional().describe("How many screens to read, pressing Page Down between them (default: 1)"),
      wait_ms: z.number().int().min(0).max(15000).optional().describe("Milliseconds to wait before reading, e.g. after open_resource (default: 0)"),
      panel: z.union([z.enum(["left", "right", "largest"]), z.number().int().min(1)]).optional().describe("Which panel to read when several are open side by side: 'left', 'right', 'largest' or a 1-based index from the left (default: 'largest' on macOS; the first panel on Windows)"),
    },
    async ({ pages, wait_ms, panel }) => {
      if (!(await isLogosRunning())) return err("Logos is not running. Launch Logos first.");
      try {
        if (wait_ms) await new Promise((r) => setTimeout(r, wait_ms));
        if (process.platform === "win32") {
          const read = await withUiLock(async () => {
            const panes = await listWindowsPanes();
            const pane = chooseWindowsPane(panes, panel as PanelSelector | undefined);
            if (!pane) throw new Error(NO_BOOK_PANEL);
            return readWindowsPane(panes, pane, pages ?? 1);
          });
          // When the panel's navigation box gave no location, say where its book
          // was last opened, from Logos's history.
          const title = read.pane.tab.split(" | ")[0];
          const line = read.startLocation ? null : lastOpenedLine(lastVisitOfResources(getResourceIdsByTitle(title)));
          return text(windowsReadHeader(read, "Read", line ? [line] : []) + read.text);
        }
        const result = await readPanelText(pages ?? 1, panel ?? "largest");
        const cite = Object.entries(result.citation).map(([k, v]) => `${k}: ${v}`).join(" · ");
        const short = result.pages < result.requestedPages ? ` (requested ${result.requestedPages}; the rest came back empty)` : "";
        const header = `Read ${result.pages} screen(s)${short} from Logos window "${result.window}"${cite ? `\nCitation — ${cite}` : ""}\n\n`;
        return text(header + result.text);
      } catch (e) {
        return err(e instanceof Error ? e.message : String(e));
      }
    }
  );

  // ── 26. get_sermons ───────────────────────────────────────────────────────
  server.tool(
    "get_sermons",
    "List the user's own sermons from the Logos Sermon Builder (title, series, preaching occasions with date/venue, tags, audience). Optional full-text search across titles and sermon bodies. Use to find what the user has already preached on a passage or theme, then get_sermon for the full text.",
    {
      query: z.string().optional().describe("Text to find in title, series, description or sermon body (e.g. 'Samuel', 'gracia')"),
      series: z.string().optional().describe("Filter by series name (partial match)"),
      limit: z.number().optional().describe("Max sermons to return (default: 30)"),
    },
    async ({ query, series, limit }) => {
      try {
        const sermons = getSermons({ query, series, limit: sanitizeLimit(limit, 30) });
        if (sermons.length === 0) return text(query || series ? "No sermons matched the filters." : "No sermons found in the Logos Sermon Builder database.");
        const lines = sermons.map((s) => {
          const occ = s.occasions.map((o) => [o.date, o.venue, o.service].filter(Boolean).join(" · ")).filter(Boolean);
          const meta = [
            s.series ? `Series: ${s.series}${s.seriesNumber ? ` #${s.seriesNumber}` : ""}` : null,
            occ.length ? `Preached: ${occ.join(" | ")}` : null,
            s.tags.length ? `Tags: ${s.tags.join(", ")}` : null,
            s.audience.length ? `Audience: ${s.audience.join(", ")}` : null,
            `Blocks: ${s.blockCount} · Modified: ${s.modifiedDate.slice(0, 10)}`,
          ].filter(Boolean);
          return `- **${s.title}** (id ${s.id})\n  ${meta.join("\n  ")}`;
        });
        return text(`Found ${sermons.length} sermons:\n\n${lines.join("\n\n")}`);
      } catch (e) {
        return err(`Sermon database error: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
  );

  // ── 27. get_sermon ────────────────────────────────────────────────────────
  server.tool(
    "get_sermon",
    "Read one of the user's sermons from the Logos Sermon Builder as Markdown, preserving the outline (headings, bullets, quoted passages with references, illustrations). Select by id (from get_sermons) or by title.",
    {
      id: z.number().int().optional().describe("Sermon id from get_sermons"),
      title: z.string().optional().describe("Sermon title (exact, or partial match as fallback)"),
    },
    async ({ id, title }) => {
      if (id === undefined && !title) return err("Provide either id or title.");
      try {
        const sermon = getSermon({ id, title });
        if (!sermon) return text(`No sermon found for ${id !== undefined ? `id ${id}` : `title "${title}"`}.`);
        const occ = sermon.occasions.map((o) => [o.date, o.venue, o.service].filter(Boolean).join(" · ")).filter(Boolean);
        const header = [
          `# ${sermon.title}`,
          sermon.series ? `Series: ${sermon.series}` : null,
          occ.length ? `Preached: ${occ.join(" | ")}` : null,
          sermon.description ? `Description: ${sermon.description}` : null,
          `Modified: ${sermon.modifiedDate.slice(0, 10)} · ${sermon.blocks.length} blocks`,
        ].filter(Boolean).join("\n");
        const body = sermon.markdown.trim() !== "" ? sermon.markdown : emptySermonNote(sermon.blocks.length);
        return text(`${header}\n\n---\n\n${body}`);
      } catch (e) {
        return err(`Sermon database error: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
  );

  // ── 30. read_resource_at ──────────────────────────────────────────────────
  server.tool(
    "read_resource_at",
    "ONE-STEP READ: open a Logos resource (commentary, lexicon, book) at a Bible passage and return its TEXT. Combines open_resource + read_panel_text, reading screen by screen with overlaps removed. Get resource_id from get_library_catalog. Spanish or English references accepted ('1 Corintios 1:4', 'Romans 8'). On Windows it waits until a panel's tab shows the requested book and reads that panel through the accessibility interface (no mouse or clipboard; Logos comes forward for a moment while paging); if no panel shows the book it says so instead of returning another book's text. On macOS it waits, then drag-selects and copies the panels, largest first, and reads the one whose copied citation names the requested book, with that citation; if none does it says so instead of returning another book's text; it takes over mouse/keyboard for a few seconds and the Logos window must be visible.",
    {
      resource_id: z.string().describe("Logos resource ID (e.g. 'LLS:CMNTRBBLCDVNTST6')"),
      reference: z.string().optional().describe("Bible reference to open at, e.g. '1 Corintios 1:4-9'"),
      pages: z.number().int().min(1).max(20).optional().describe("Screens to read (default: 3)"),
      panel: z.union([z.enum(["left", "right", "largest"]), z.number().int().min(1)]).optional().describe("Panel to read if several are open. macOS: by default the panels are tried largest first and the one whose copied citation names the book is read; pass a panel to read that one regardless (a different book in its citation gives a caution). Windows: chooses among the panels showing the resource (default: the first)."),
      wait_ms: z.number().int().min(500).max(15000).optional().describe("macOS: wait after opening before reading (default: 2500). Windows: the longest to wait for a panel to show the resource (default: 8000)."),
    },
    async ({ resource_id, reference, pages, panel, wait_ms }) => {
      const problem = resourceIdProblem(resource_id);
      if (problem) return err(problem);
      if (!(await isLogosRunning())) return err("Logos is not running. Launch Logos first.");
      if (process.platform === "win32") {
        const resource = getResourceTitleInfo(resource_id);
        if (!resource) return err(`${resource_id} is not in the library catalog, so its panel cannot be recognised.`);
        try {
          const read = await withUiLock(async () => {
            const target: HistoryTarget = { kind: "resource", resourceId: resource_id, reference };
            const before = snapshotHistory(target);
            // The panels as they were, to tell which one the link opens or moves.
            const panesBefore = (await listWindowsPanels()).panes;
            const opened = await launchLogosUrl(() => buildResourceUrl(resource_id, reference));
            if (!opened.success) throw new Error(`Failed to open resource: ${opened.error ?? "unknown error"}`);
            // Wait for Logos to record the visit (or to say it was already there),
            // then for a panel showing the book that the link opened or moved.
            const confirmation = await waitForHistoryVisit(target, before);
            const deadline = Date.now() + (wait_ms ?? 8000);
            let panes: WindowsPane[] = [];
            let tabs: string[] = [];
            let showing: WindowsPane[] = [];
            let changed: WindowsPane[] = [];
            for (;;) {
              ({ panes, tabs } = await listWindowsPanels());
              showing = panes.filter((p) => tabShowsResource(p.tab, resource));
              changed = openedPanes(panesBefore, showing);
              if (changed.length > 0) break;
              // Already at that place: Logos changes nothing, so stop waiting.
              if (showing.length > 0 && confirmation.status === "already_open") break;
              if (Date.now() >= deadline) break;
              await new Promise((r) => setTimeout(r, 500));
            }
            if (showing.length === 0) {
              const open = panes.length ? ` Panels showing: ${panes.map((p) => `"${p.tab}"`).join("; ")}.` : "";
              throw new Error(`Logos did not show "${resource.title}" in a book panel, so nothing was read.${open}`);
            }
            const candidates = changed.length > 0 ? changed : frontmostPanes(showing);
            const pane = chooseWindowsPane(candidates, panel as PanelSelector | undefined) as WindowsPane;
            const result = await readWindowsPane(panes, pane, pages ?? 3);
            const cautions = readCautions(confirmation.status, tabs, resource, changed.length > 0);
            const replaced = replacedNote(panesBefore, pane);
            if (replaced) cautions.unshift(replaced);
            if (changed.length === 0 && showing.length > 1) {
              cautions.push(`Caution: ${showing.length} panels show this book and the link changed none of them, so this is the one in the frontmost Logos window and may not be at the requested place.`);
            }
            return { result, cautions };
          });
          const lead = `${resource.title} (${resource_id})${reference ? ` @ ${reference}` : ""}`;
          const cautions = read.cautions.length ? `${read.cautions.join("\n")}\n` : "";
          return text(windowsReadHeader(read.result, lead) + cautions + read.result.text);
        } catch (e) {
          return err(e instanceof Error ? e.message : String(e));
        }
      }
      const wanted = getResourceTitleInfo(resource_id);
      if (!wanted) return err(`${resource_id} is not in the library catalog, so its panel cannot be recognised.`);
      try {
        // One lock for the whole open → wait → read sequence so no other UI
        // tool can change the panel in between.
        const read = await withUiLock(async () => {
          const opened = await launchLogosUrl(() => buildResourceUrl(resource_id, reference));
          if (!opened.success) throw new Error(`Failed to open resource: ${opened.error ?? "unknown error"}`);
          await new Promise((r) => setTimeout(r, wait_ms ?? 2500));
          return readResourcePanelUnlocked(pages ?? 3, wanted, panel as PanelSelector | undefined);
        });
        const { result } = read;
        const cite = Object.entries(result.citation).map(([k, v]) => `${k}: ${v}`).join(" · ");
        const short = result.pages < result.requestedPages ? ` (requested ${result.requestedPages}; the rest came back empty — end of the article or the panel lost focus)` : "";
        const cautions = read.cautions.length ? `\n${read.cautions.join("\n")}` : "";
        const header = `${wanted.title} (${resource_id})${reference ? ` @ ${reference}` : ""} — ${result.pages} screen(s)${short}\nPanel: ${read.panel}${cite ? `\nCitation — ${cite}` : ""}${cautions}\n\n`;
        return text(header + result.text);
      } catch (e) {
        return err(e instanceof Error ? e.message : String(e));
      }
    }
  );

  // ── 18. get_logos_state ───────────────────────────────────────────────────
  server.tool(
    "get_logos_state",
    "Check what Logos Bible Software is currently showing: whether the app is running and the titles of its open windows (macOS and Windows). Returns text. Use after navigate/open tools to confirm navigation happened, or before them to check Logos is ready. Cheap and fast — prefer this over capture_panel_screenshot when window titles are enough.",
    {},
    async () => {
      const running = await isLogosRunning();
      if (!running) return text("Logos is not running.");
      // Window titles need the macOS or Windows helper; don't try elsewhere.
      const titles = windowTitlesAvailable() ? await getLogosWindowTitles() : [];
      return text(logosStateText(titles));
    }
  );

  // ── 19. scan_references ───────────────────────────────────────────────────
  server.tool(
    "scan_references",
    "Find Bible references in arbitrary text (e.g., extract all references from a paragraph). Returns the list of references found. Useful for turning free-form text into structured Bible references.",
    {
      text: z.string().describe("Text to scan for Bible references"),
      tag_chapters: z.boolean().optional().describe("Tag chapter-level references too (default: true)"),
    },
    async ({ text: inputText, tag_chapters }) => {
      try {
        const results = await scanReferences(inputText, tag_chapters ?? true);
        if (results.length === 0) return text("No Bible references found in the text.");
        const lines = results.map((r) => `- **${r.passage}**`);
        return text(`Found ${results.length} Bible references:\n\n${lines.join("\n")}`);
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        const note = msg.includes("BIBLIA_API_KEY")
          ? "\n\nNote: only the Biblia-backed Bible-text tools need this key — the Logos library, notes, highlights, navigation, and screenshot tools all still work."
          : "";
        return err(`${msg}${note}`);
      }
    }
  );

  // ── 20. compare_passages ──────────────────────────────────────────────────
  server.tool(
    "compare_passages",
    "Compare two Bible references for overlap, subset, ordering. Returns the relationships detected (equal, intersects, subset, superset, before, after). Useful for checking whether one passage contains another.",
    {
      first: z.string().describe("First Bible reference (e.g., 'Romans 8:28-30')"),
      second: z.string().describe("Second Bible reference (e.g., 'Romans 8:29')"),
    },
    async ({ first, second }) => {
      try {
        const result = await comparePassages(first, second);
        const relations: string[] = [];
        if (result.equal) relations.push("equal");
        if (result.intersects) relations.push("intersects");
        if (result.subset) relations.push("first is subset of second");
        if (result.superset) relations.push("first is superset of second");
        if (result.before) relations.push("first comes before second");
        if (result.after) relations.push("first comes after second");
        return text(`**${first}** vs **${second}**:\n${relations.join(", ") || "no relationship detected"}`);
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        const note = msg.includes("BIBLIA_API_KEY")
          ? "\n\nNote: only the Biblia-backed Bible-text tools need this key — the Logos library, notes, highlights, navigation, and screenshot tools all still work."
          : "";
        return err(`${msg}${note}`);
      }
    }
  );

  // ── 21. get_available_bibles ──────────────────────────────────────────────
  server.tool(
    "get_available_bibles",
    "List all Bible versions available for text retrieval via the Biblia API. Returns each version's code, title, and languages. Useful for picking a bible value for get_bible_text.",
    {
      query: z.string().optional().describe("Optional search query to filter Bible versions"),
    },
    async ({ query }) => {
      try {
        const bibles = await getAvailableBibles(query);
        if (bibles.length === 0) return text("No Bible versions found.");
        const lines = bibles.map((b) => {
          const langs = b.languages?.length ? ` [${b.languages.join(", ")}]` : "";
          return `- **${b.title}** (\`${b.bible}\`)${langs}`;
        });
        return text(`Found ${bibles.length} Bible versions:\n\n${lines.join("\n")}`);
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        const note = msg.includes("BIBLIA_API_KEY")
          ? "\n\nNote: only the Biblia-backed Bible-text tools need this key — the Logos library, notes, highlights, navigation, and screenshot tools all still work."
          : "";
        return err(`${msg}${note}`);
      }
    }
  );

  // ── 22. get_resource_types ────────────────────────────────────────────────
  server.tool(
    "get_resource_types",
    "Get a summary of resource types and counts in the user's Logos library (licensed resources only by default). Returns each type's label and count. Useful for choosing a type filter for get_library_catalog.",
    {
      language: z.string().optional().describe("Restrict counts to one ISO language code, e.g. 'es'"),
      licensed_only: z.boolean().optional().describe("Count only owned resources (default: true)"),
      format: formatParam,
    },
    async ({ language, licensed_only, format }) => {
      try {
        const summary = getResourceTypeSummary({ language, licensedOnly: licensed_only ?? true });
        if (format === "json") return json(summary);
        if (summary.length === 0) return text("No resources found in library catalog.");
        const total = summary.reduce((sum, s) => sum + s.count, 0);
        const lines = summary.map((s) => `- **${s.label}**: ${s.count}`);
        return text(`Library contains ${total} resources across ${summary.length} types:\n\n${lines.join("\n")}`);
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        return err(`Library catalog error: ${msg}`);
      }
    }
  );

  // ── 23. capture_panel_screenshot ──────────────────────────────────────────
  server.tool(
    "capture_panel_screenshot",
    "macOS and Windows. Navigate Logos to a passage/resource and capture a screenshot of the window. Returns the screenshot as an image for the LLM to read with vision. Useful for reading Bible text, commentaries, and other content that is only available in the Logos UI.",
    {
      panel_type: z.enum(["bible", "factbook", "wordstudy", "guide", "search", "searchall", "resource"])
        .describe("Type of Logos panel to capture"),
      reference: z.string().optional()
        .describe("Bible reference, topic, word, or search query depending on panel_type (for a guide: a Bible reference, or a topic name for Topic Guide)"),
      guide_type: z.string().optional()
        .describe("Guide template name (required when panel_type is 'guide', e.g., 'Exegetical Guide')"),
      resource_id: z.string().optional()
        .describe("Resource ID from the library catalog (required when panel_type is 'resource')"),
      wait_ms: z.number().optional()
        .describe("Milliseconds to wait for content to render (default: 4000, max: 15000)"),
      max_width: z.number().int().optional()
        .describe("Max image width in px before base64 encoding (default 1400). Lower = fewer tokens."),
    },
    async ({ panel_type, reference, guide_type, resource_id, wait_ms, max_width }) => {
      if (panel_type === "resource" && resource_id) {
        const problem = resourceIdProblem(resource_id);
        if (problem) return err(problem);
      }
      const result = await captureLogosPanel(panel_type as CaptureToolType, {
        reference,
        guideType: guide_type,
        resourceId: resource_id,
        waitMs: wait_ms,
        maxWidth: max_width,
      });

      if (!result.success || !result.imageBase64) {
        return err(result.error ?? "Screenshot capture failed");
      }

      const desc = result.description ?? `Logos ${panel_type} screenshot`;
      const boundsInfo = result.bounds
        ? ` (${result.bounds.width}x${result.bounds.height})`
        : "";
      return image(result.imageBase64, `${desc}${boundsInfo}`);
    }
  );

  // ── 24. diagnose ──────────────────────────────────────────────────────────
  server.tool(
    "diagnose",
    "Check the server's own environment: Logos data paths, database availability, and Biblia API configuration. Returns a diagnostic report. Use when other tools fail with missing-database or missing-key errors to pinpoint the setup problem.",
    {},
    async () => {
      const lines: string[] = [];
      lines.push("## Logos MCP Environment Diagnostics\n");

      lines.push(`**Server version**: ${SERVER_VERSION}\n`);

      lines.push(`**LOGOS_DATA_DIR**: \`${LOGOS_DATA_DIR}\``);
      lines.push(`  ${existsSync(LOGOS_DATA_DIR) ? "OK" : "MISSING"}\n`);

      lines.push(`**LOGOS_CATALOG_DIR**: \`${LOGOS_CATALOG_DIR}\``);
      lines.push(`  ${existsSync(LOGOS_CATALOG_DIR) ? "OK" : "MISSING"}\n`);

      lines.push("### Databases\n");
      for (const [name, path] of Object.entries(DB_PATHS)) {
        const found = existsSync(path);
        const icon = found ? "OK" : OPTIONAL_DB_NAMES.has(name) ? "not present (optional: not on every Logos version)" : "MISSING";
        lines.push(`- **${name}**: ${icon}  \`${path}\``);
      }

      // existsSync alone can't catch an unloadable SQLite engine: actually
      // open a database, and say which engine and Node runtime did it.
      lines.push("");
      lines.push("### SQLite engine\n");
      const openable = Object.values(DB_PATHS).find((p) => existsSync(p));
      if (openable) {
        try {
          const db = openDb(openable);
          db.prepare("SELECT 1").get();
          db.close();
          lines.push(`Opened a database successfully: OK (engine: ${sqliteEngine()}, Node ${process.version})`);
        } catch (e) {
          const msg = e instanceof Error ? e.message.split("\n")[0] : String(e);
          lines.push(`Cannot open databases: ${msg}`);
          lines.push(`(Node ${process.version}. Node 22.13 or later has SQLite built in; on older versions run: npm rebuild better-sqlite3)`);
        }
      } else {
        lines.push("Skipped (no database files found).");
      }

      lines.push("");
      lines.push(`### API Configuration\n`);
      lines.push(`**BIBLIA_API_KEY**: ${BIBLIA_API_KEY ? "set" : "NOT SET"}`);

      if (process.platform === "win32") {
        lines.push("");
        lines.push(`### Behavior\n`);
        lines.push(
          `**LOGOS_RESTORE_FOCUS**: ${RESTORE_FOCUS ? "enabled" : "disabled"} — ${
            RESTORE_FOCUS
              ? "focus returns to the user's window after each dispatch"
              : "Logos stays in the foreground after each dispatch"
          }`
        );
      }

      return text(lines.join("\n"));
    }
  );

  // ── 25. get_resource_reading_progress ─────────────────────────────────────
  server.tool(
    "get_resource_reading_progress",
    "List how far the user has read in each Logos book — percent read and when they last read in it — from Logos's own reading tracker. Use to see which books the user is working through or has nearly finished. Filter by resource type; sort by most recent or by percent read.",
    {
      sort: z.enum(["recent", "percent"]).optional()
        .describe("Order: 'recent' (most recently read first) or 'percent' (most read first) (default: recent)"),
      type: z.string().optional()
        .describe("Filter by resource type — a human label (e.g., 'commentary') or a raw dotted type, as in get_library_catalog"),
      limit: z.number().optional().describe("Max books to return (default: 20; up to 1000 with format 'json')"),
      format: formatParam,
    },
    async ({ sort, type, limit, format }) => {
      const entries = getResourceReadingProgress({ sort, type, limit: resolveLimit(limit, 20, format) });
      if (format === "json") return json(entries);
      if (entries === null) {
        return text("Per-book reading progress is not available on this Logos version (readingprogressmanager.db not found).");
      }
      if (entries.length === 0) {
        return text(type
          ? `No reading progress for resources of type '${type}'. Remove the type filter to see all books.`
          : "No reading progress recorded yet.");
      }
      const lines = entries.map((e) => {
        const last = e.lastReadDate ? ` (last read ${e.lastReadDate.slice(0, 10)})` : "";
        return `- **${e.title ?? e.resourceId}** — ${e.percentRead}% read${last}`;
      });
      return text(`Found ${entries.length} books with reading progress:\n\n${lines.join("\n")}`);
    }
  );

  // ── 26. get_reading_history ───────────────────────────────────────────────
  server.tool(
    "get_reading_history",
    "Read the user's Logos browsing history — the books, Bible passages, guides and searches they opened, newest first, with when and where. This is the user's own usage history; use it to see what they have been studying recently or to pick up where they left off.",
    {
      since: z.string().regex(/^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2}(\.\d+)?)?Z?)?$/, "Use an ISO date such as 2026-10-01 or a UTC time such as 2026-10-01T09:00:00Z").optional()
        .describe("Only visits on or after this ISO date/time, UTC (e.g., '2026-10-01')"),
      resource_id: z.string().optional().describe("Only visits to this resource (e.g., 'LLS:LEB')"),
      limit: z.number().optional().describe("Max visits to return (default: 20; up to 1000 with format 'json')"),
      format: formatParam,
    },
    async ({ since, resource_id, limit, format }) => {
      const visits = getReadingHistory({ since, resourceId: resource_id, limit: resolveLimit(limit, 20, format) });
      if (format === "json") return json(visits);
      if (visits === null) {
        return text("Reading history is not available on this Logos version (history.db not found).");
      }
      if (visits.length === 0) {
        return text(since || resource_id
          ? "No history matched those filters. Try removing since or resource_id."
          : "No history recorded yet.");
      }
      const lines = visits.map((v) => {
        const when = v.lastVisited.replace("T", " ").slice(0, 16);
        const where = v.subtitle ? ` — ${v.subtitle}` : "";
        return `- ${when} — **${v.title}**${where}`;
      });
      return text(`Found ${visits.length} visits (newest first, times UTC):\n\n${lines.join("\n")}`);
    }
  );

  // ── 27. get_passage_lists ─────────────────────────────────────────────────
  server.tool(
    "get_passage_lists",
    "List the user's saved passage lists from Logos — named lists of Bible references (e.g. key passages on a topic). Without title, returns an index: each list's title, date and number of passages, with its first few passages. With title, returns the matching lists in full. Use to reuse passages the user has already collected.",
    {
      title: z.string().optional().describe("Title of a list, or part of one, to get that list with all its passages (case-insensitive)"),
      format: formatParam,
    },
    async ({ title, format }) => {
      const lists = getPassageLists();
      if (format === "json") return json(lists === null ? null : viewPassageLists(lists, title));
      if (lists === null) {
        return text("Passage lists are not available on this Logos version (PassageList.db not found).");
      }
      if (lists.length === 0) return text("No passage lists found.");
      return text(passageListsText(lists, title));
    }
  );

  // ── 28. find_passage_resources ────────────────────────────────────────────
  server.tool(
    "find_passage_resources",
    "Find which resources in the user's Logos library cover a Bible passage — commentaries, study Bibles, cross-reference works, Bibles, harmonies — from the library catalog's coverage data. Returns each resource's title, author, series, kind, commentary purpose and resource ID; commentaries first, then the ones the user opens most. Use with open_resource to open the chosen books at the passage.",
    {
      passage: z.string().describe("Bible reference (e.g., 'John 5:14', 'Romans 8')"),
      kind: z.enum(["commentary", "study bible", "cross-references", "bible", "harmony"]).optional()
        .describe("Only resources of this kind (default: all kinds)"),
      purpose: z.enum(["exegetical", "expositional", "application", "devotional", "concise"]).optional()
        .describe("Only commentaries written for this purpose (default: any)"),
      limit: z.number().optional().describe("Max resources to return (default: 25; up to 1000 with format 'json')"),
      format: formatParam,
    },
    async ({ passage, kind, purpose, limit, format }) => {
      let resources: PassageResource[];
      try {
        resources = findPassageResources({ passage, kind, purpose, limit: resolveLimit(limit, 25, format) });
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        return err(msg.startsWith("Database not found") ? `Library catalog error: ${msg}` : msg);
      }
      if (format === "json") return json(resources);
      if (resources.length === 0) {
        const filters = [kind, purpose].filter(Boolean).join(", ");
        return text(filters
          ? `No ${filters} resources in the user's library cover ${passage}. Try removing the kind/purpose filter.`
          : `No resources in the user's library cover ${passage}.`);
      }
      const lines = resources.map((r) => {
        const name = r.abbreviatedTitle ? `**${r.abbreviatedTitle}** — ${r.title}` : `**${r.title}**`;
        const by = r.authors ? ` — ${r.authors}` : "";
        const series = r.series ? ` (${r.series})` : "";
        const details = [r.kind, r.purpose, r.era, r.communityRating !== null ? `rated ${r.communityRating}` : null]
          .filter(Boolean)
          .join(" · ");
        return `- ${name}${by}${series}\n  ${details} | ID: \`${r.resourceId}\``;
      });
      return text(`Found ${resources.length} resources covering ${passage}:\n\n${lines.join("\n\n")}\n\nOpen one at the passage with open_resource (resource_id, reference).`);
    }
  );

  // ── 33. start_socratic_bible_study ────────────────────────────────────────
  const studyPassage = z.string().optional()
    .describe("Passage or topic the user wants to study, if they named one (e.g., 'Psalm 23', 'grace')");
  server.tool(
    SOCRATIC_TOOL_NAME,
    "Get the method for leading a Socratic Bible study: a guided study in which you help the user work through a passage or topic by asking questions (observation, interpretation, correlation, application) rather than lecturing. Call this first when the user asks to be led or guided through a passage, asks for a Socratic or question-led Bible study, or wants to study a passage together; then follow the returned method for the rest of the conversation. Returns instructions as text; no side effects.",
    { passage: studyPassage },
    async ({ passage }) => text(socraticStudyText(passage))
  );

  // The same method as a prompt, for clients that list prompts. It takes no
  // arguments: with an optional one, the SDK rejects a request that leaves
  // `arguments` out altogether ("Invalid arguments ... Required"), and the
  // study opens by asking what to study anyway.
  server.registerPrompt(
    SOCRATIC_PROMPT_NAME,
    {
      title: "Socratic Bible Study",
      description: "Be led through a passage or topic with questions: observation, interpretation, correlation, application.",
    },
    () => ({
      messages: [{ role: "user" as const, content: { type: "text" as const, text: socraticStudyText() } }],
    })
  );

  // ── Start server ─────────────────────────────────────────────────────────
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

main().catch((err) => {
  console.error("Fatal error:", err);
  process.exit(1);
});
