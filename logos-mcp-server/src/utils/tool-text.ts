import type { CaptureToolType, HistoryConfirmation, HistoryVisit, KnowledgeEntry } from "../types.js";

// Window titles and screenshots come from a compiled helper on macOS (design
// doc F15) and from PowerShell helpers on Windows. Elsewhere there is nothing
// to confirm with, so messages must not suggest those tools.

/**
 * Whether window titles (and so confirming or capturing the UI) are available.
 *
 * @param platform - Platform to decide for; defaults to the running one.
 * @returns True on macOS and Windows.
 */
export function windowTitlesAvailable(platform: NodeJS.Platform = process.platform): boolean {
  return platform === "darwin" || platform === "win32";
}

/** Appended to every UI-dispatch result so the assistant knows nothing was returned. */
export const DISPATCHED_NOTE = "This only opens the Logos UI on the user's screen — no data is returned to you.";

/**
 * Follow-up suggestion for a UI-dispatch result.
 *
 * @param panelType - The panel the dispatch opened.
 * @param platform - Platform to decide for; defaults to the running one.
 * @returns A sentence with a leading space on macOS and Windows, otherwise an empty string.
 */
export function uiFollowUpHint(
  panelType: CaptureToolType,
  platform: NodeJS.Platform = process.platform
): string {
  if (!windowTitlesAvailable(platform)) return "";
  return ` Call get_logos_state to confirm what Logos is showing, or capture_panel_screenshot (panel_type: '${panelType}') to see the results.`;
}

/**
 * Text for `get_logos_state` when Logos is running.
 *
 * @param titles - Window titles (only meaningful on macOS and Windows).
 * @param platform - Platform to decide for; defaults to the running one.
 * @returns A status message that does not imply no windows are open where titles cannot be read.
 */
export function logosStateText(
  titles: string[],
  platform: NodeJS.Platform = process.platform
): string {
  if (!windowTitlesAvailable(platform)) {
    return `Logos is running. Window titles are not available on this platform.`;
  }
  const lines = titles.length > 0 ? titles.map((t) => `- ${t}`) : ["- (no named windows found)"];
  return `Logos is running. Window titles:\n${lines.join("\n")}`;
}

/**
 * One line per knowledge-base entry, for asking which of several matches the
 * assistant means.
 *
 * @param matches - Ambiguous knowledge-base entries.
 * @returns A markdown bullet list.
 */
export function formatKnowledgeChoices(matches: KnowledgeEntry[]): string {
  return matches
    .map((m) => {
      const kind = m.kind ? ` (${m.kind})` : "";
      const description = m.description ? `: ${m.description}` : "";
      return `- \`${m.id}\` — ${m.label}${kind}${description}`;
    })
    .join("\n");
}

/**
 * What to show in place of a sermon's text when it has none. Sermon Builder
 * keeps a document for every sermon the user starts, so some hold only an
 * empty heading; saying so tells the reader the sermon is empty, not that
 * the text failed to load.
 *
 * @param blockCount - How many blocks the sermon has, all of them empty.
 * @returns A one-line note.
 */
export function emptySermonNote(blockCount: number): string {
  const blocks =
    blockCount === 0 ? "it has no blocks" : blockCount === 1 ? "its one block is empty" : `its ${blockCount} blocks are empty`;
  return `(This sermon has no text in Logos: ${blocks}.)`;
}

/**
 * Whether a Logos window title names the visit: its title and, when it has
 * one, its subtitle ("PNTC Jn" and "John 5:14"). Used to firm up an open that
 * added no history row: a title naming both is direct evidence of what Logos
 * is showing. Deliberately strict, since a title that only names the guide or
 * book could be showing another passage.
 *
 * @param titles - Window titles from `getLogosWindowTitles`.
 * @param visit - The earlier visit the open is thought to have returned to.
 * @returns True when some title contains every part, ignoring case.
 */
export function windowTitleShows(titles: string[], visit: HistoryVisit): boolean {
  const parts = [visit.title, visit.subtitle ?? ""].map((p) => p.trim().toLowerCase()).filter((p) => p.length > 0);
  if (parts.length === 0) return false;
  return titles.some((t) => {
    const title = t.toLowerCase();
    return parts.every((p) => title.includes(p));
  });
}

// "PNTC Jn at John 5:14" for a resource; "Exegetical Guide (John 5:14)" for a
// guide, Factbook entry or search, whose subtitle is not always a place.
function visitName(visit: HistoryVisit): string {
  if (!visit.subtitle) return visit.title;
  return visit.kind === "Resource" ? `${visit.title} at ${visit.subtitle}` : `${visit.title} (${visit.subtitle})`;
}

/**
 * Reply for a link once Logos's history has been checked. Without a history
 * store the reply is the plain dispatch message used before PR 3.
 *
 * @param confirmation - The outcome from `waitForHistoryVisit`.
 * @param what - Names the target, e.g. "resource `LLS:29.48.20` at John 5:14".
 * @param panelType - The panel kind, for the UI follow-up hint.
 * @param platform - Defaults to the current platform.
 * @returns The reply text for the tool result.
 */
export function openConfirmationText(
  confirmation: HistoryConfirmation,
  what: string,
  panelType: CaptureToolType,
  platform: NodeJS.Platform = process.platform
): string {
  if (confirmation.status === "confirmed") {
    return `Opened ${visitName(confirmation.visit)} in Logos. ${DISPATCHED_NOTE}`;
  }
  if (confirmation.status === "already_open") {
    return `Logos is already showing ${visitName(confirmation.visit)}. ${DISPATCHED_NOTE}`;
  }
  if (confirmation.status === "seen_before") {
    const when = confirmation.visit.lastVisited.replace("T", " ").slice(0, 16);
    return `Sent ${what} to Logos. Logos recorded no new visit, which is what happens when that tab is still open: its history already has ${visitName(confirmation.visit)} (last visited ${when} UTC), so Logos is most likely showing it.${uiFollowUpHint(panelType, platform)} If it is not, Logos may be busy; try again once it responds. ${DISPATCHED_NOTE}`;
  }
  if (confirmation.status === "unconfirmed") {
    return `Sent ${what} to Logos, but Logos did not confirm opening it — Logos may be busy; try again once it responds.`;
  }
  return `Dispatched to Logos: ${what}. ${DISPATCHED_NOTE}${uiFollowUpHint(panelType, platform)}`;
}
