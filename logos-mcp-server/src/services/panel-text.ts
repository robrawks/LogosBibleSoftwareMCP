/**
 * panel-text.ts
 *
 * Reads the text of the resource panel currently shown in Logos by
 * drag-selecting it with synthetic mouse events (CGEvent, via a small
 * compiled Swift helper), copying with Cmd+C and reading the clipboard.
 *
 * Why this approach: Logos resource files (.logos4, LRES01) are encrypted,
 * the reader panel is CEF-based (empty accessibility tree) and it has no
 * "Select All". Drag-selection + copy is the only text path that works, and
 * Logos appends its own citation block (%T/%C/%I/%E/%D/%P) to the copy,
 * which we return as structured metadata.
 *
 * macOS only. Requires Accessibility permission for the host process.
 */

import { execFile } from "child_process";
import { promisify } from "util";
import { existsSync, mkdirSync, writeFileSync } from "fs";
import { join } from "path";
import { HELPER_CACHE_DIR } from "../config.js";
import { getLogosWindows, isMainWindowName } from "./screenshot-capture.js";
import { withUiLock } from "../utils/ui-lock.js";
import type { LogosWindow } from "../types.js";

const execFileAsync = promisify(execFile);

const DRAG_HELPER_BIN = join(HELPER_CACHE_DIR, "logos-drag-helper");
const DRAG_HELPER_SRC = join(HELPER_CACHE_DIR, "logos-drag-helper.swift");

// Region of the panel that holds the reading text, as offsets from the panel
// edges. Defaults were measured on Logos v48 (macOS) with the standard panel
// chrome (tab bar + toolbar + locator bar ≈ 160 px). If Logos changes its
// layout, or the locator bar is hidden, or the UI is scaled, override with
// LOGOS_PANEL_TEXT_OFFSETS="top,left,right,bottom" (pixels), e.g. "130,20,40,10".
// LOGOS_DEBUG=1 prints the drag rectangle actually used, to help calibrate.
export interface TextOffsets { top: number; left: number; right: number; bottom: number }

const DEFAULT_TEXT_OFFSETS: TextOffsets = { top: 165, left: 20, right: 40, bottom: 10 };

/** Parse LOGOS_PANEL_TEXT_OFFSETS; falls back to the defaults on any malformed value. */
export function parseTextOffsets(env: string | undefined, defaults: TextOffsets = DEFAULT_TEXT_OFFSETS): TextOffsets {
  if (!env || !env.trim()) return defaults;
  const parts = env.split(",").map((p) => p.trim());
  if (parts.length !== 4) return defaults;
  const nums = parts.map((p) => Number(p));
  if (nums.some((n) => !Number.isInteger(n) || n < 0 || n > 2000)) return defaults;
  return { top: nums[0], left: nums[1], right: nums[2], bottom: nums[3] };
}

const TEXT_OFFSETS = parseTextOffsets(process.env.LOGOS_PANEL_TEXT_OFFSETS);
// A real screen of text is hundreds of chars; anything shorter means the
// drag selected a stray word (e.g. it became a drag-and-drop) — retry.
const MIN_BODY_CHARS = 40;
// When no panel window can be told apart and we fall back to the whole app
// window, its left edge is Logos' icon sidebar (~46 px): a drag starting there
// clicks a sidebar button instead of selecting text. Skip past it. Override
// with LOGOS_SIDEBAR_WIDTH (pixels).
const MAIN_WINDOW_SIDEBAR_WIDTH = (() => {
  const n = Number(process.env.LOGOS_SIDEBAR_WIDTH);
  return Number.isInteger(n) && n >= 0 && n <= 500 ? n : 60;
})();

const SWIFT_SOURCE = `
import Foundation
import CoreGraphics
let a = CommandLine.arguments.dropFirst().map { Double($0)! }
let p1 = CGPoint(x: a[0], y: a[1]), p2 = CGPoint(x: a[2], y: a[3])
func ev(_ t: CGEventType, _ p: CGPoint) {
  CGEvent(mouseEventSource: nil, mouseType: t, mouseCursorPosition: p, mouseButton: .left)!.post(tap: .cghidEventTap)
}
ev(.mouseMoved, p1); usleep(150000)
ev(.leftMouseDown, p1); usleep(150000)
let steps = 25
for i in 1...steps {
  let t = Double(i)/Double(steps)
  ev(.leftMouseDragged, CGPoint(x: p1.x + (p2.x-p1.x)*t, y: p1.y + (p2.y-p1.y)*t)); usleep(20000)
}
usleep(150000); ev(.leftMouseUp, p2)
`;

export interface PanelTextResult {
  text: string;
  citation: Record<string, string>;
  /** Screens actually read */
  pages: number;
  /** Screens requested — fewer were read when a later screen came back empty */
  requestedPages: number;
  window: string;
}

/** Compile the CGEvent drag helper if missing (exported so installers can pre-build it). */
export async function ensureDragHelper(): Promise<void> {
  if (existsSync(DRAG_HELPER_BIN)) return;
  mkdirSync(HELPER_CACHE_DIR, { recursive: true, mode: 0o700 });
  writeFileSync(DRAG_HELPER_SRC, SWIFT_SOURCE);
  await execFileAsync("swiftc", ["-O", "-o", DRAG_HELPER_BIN, DRAG_HELPER_SRC]);
}

async function osascript(script: string): Promise<string> {
  const { stdout } = await execFileAsync("osascript", ["-e", script]);
  return stdout.trim();
}

async function readClipboard(): Promise<string> {
  const { stdout } = await execFileAsync("pbpaste", [], {
    env: { ...process.env, LANG: "en_US.UTF-8", LC_ALL: "en_US.UTF-8" },
    maxBuffer: 16 * 1024 * 1024,
  });
  return stdout;
}

async function clearClipboard(): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const child = execFile("pbcopy", [], (e) => (e ? reject(e) : resolve()));
    child.stdin?.end("");
  });
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

/**
 * Join consecutive screens, dropping the text a Page Down leaves visible from
 * the previous screen. Finds the longest suffix of `acc` (≥ minOverlap chars)
 * that is a prefix of `next`, comparing on whitespace-normalised text.
 */
export function mergeOverlap(acc: string, next: string, minOverlap = 40): string {
  if (!acc) return next;
  if (!next) return acc;
  const norm = (t: string) => t.replace(/\s+/g, " ").trim();
  const a = norm(acc);
  const b = norm(next);
  const max = Math.min(a.length, b.length);
  for (let len = max; len >= minOverlap; len--) {
    if (a.endsWith(b.slice(0, len))) {
      // Map the normalised cut back onto `next`: skip the same number of
      // non-whitespace characters.
      let nonWs = b.slice(0, len).replace(/ /g, "").length;
      let i = 0;
      while (i < next.length && nonWs > 0) {
        if (!/\s/.test(next[i])) nonWs--;
        i++;
      }
      return `${acc.trimEnd()}\n${next.slice(i).trimStart()}`;
    }
  }
  return `${acc}\n\n${next}`;
}

/** Split the Logos copy into body text and its trailing %X citation lines. */
export function splitCitation(raw: string): { body: string; citation: Record<string, string> } {
  const lines = raw.replace(/\r\n?/g, "\n").split("\n");
  const citation: Record<string, string> = {};
  const keyNames: Record<string, string> = {
    T: "title", C: "city", I: "publisher", E: "editor", A: "author", D: "year", P: "pages", V: "volume",
  };
  let end = lines.length;
  for (let i = lines.length - 1; i >= 0; i--) {
    const m = lines[i].match(/^%([A-Z])\s+(.*)$/);
    if (m) {
      citation[keyNames[m[1]] ?? m[1]] = m[2].trim();
      end = i;
    } else if (lines[i].trim() === "") {
      end = i;
    } else {
      break;
    }
  }
  return { body: lines.slice(0, end).join("\n").trim(), citation };
}

export type PanelSelector = "left" | "right" | "largest" | number;

interface Rect { x: number; y: number; width: number; height: number; name: string; app: string }

/**
 * Locate the reading panels. CGWindowList exposes Logos' internal
 * panel windows (layer 0, unnamed) alongside the main app window (named
 * "Logos…"). Panel widths/x are reliable; their reported heights are not
 * (CEF sub-windows), so the bottom edge is taken from the main window.
 *
 * @returns The panels from left to right; one rectangle covering the main
 *   window (minus its sidebar) when no panel can be told apart; null when
 *   there is no Logos window.
 */
async function findPanels(): Promise<Rect[] | null> {
  const windows = await getLogosWindows();
  const main = windows
    .filter((w) => w.layer === 0 && isMainWindowName(w.name))
    .reduce<LogosWindow | null>((b, w) => (!b || w.width * w.height > b.width * b.height ? w : b), null);
  if (!main) return null;
  const mainBottom = main.y + main.height;
  // Verbum is the same app under another name; keystrokes and activation
  // must address whichever one owns the window.
  const app = main.owner.includes("Verbum") ? "Verbum" : "Logos";

  const candidates = windows
    .filter((w) => w.layer === 0 && !w.name && w.width >= 300 && w.height >= 200)
    .filter((w) => w.x >= main.x && w.x + w.width <= main.x + main.width + 2 && w.width < main.width - 40);
  // Logos also keeps phantom CEF windows (e.g. a 500×500 one at the corner)
  // that overlap the real panels; real panels tile without overlapping, so
  // drop any candidate that overlaps a larger candidate.
  const overlaps = (a: LogosWindow, b: LogosWindow) =>
    a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
  const panels = candidates
    .filter((w) => !candidates.some((o) => o !== w && o.width * o.height > w.width * w.height && overlaps(w, o)))
    .sort((a, b) => a.x - b.x);

  if (panels.length === 0) {
    // Single-panel layout: fall back to the whole window.
    if (process.env.LOGOS_DEBUG) console.error("[read_panel_text] no panel windows found; falling back to the main window minus the sidebar");
    return [{ x: main.x + MAIN_WINDOW_SIDEBAR_WIDTH, y: main.y, width: main.width - MAIN_WINDOW_SIDEBAR_WIDTH, height: main.height, name: main.name, app }];
  }
  return panels.map((w) => ({ x: w.x, y: w.y, width: w.width, height: mainBottom - w.y, name: main.name, app }));
}

/** Pick one panel (left to right) by selector; "largest" by area. */
export function selectPanel<T extends { width: number; height: number }>(panels: T[], selector: PanelSelector): T {
  if (selector === "left") return panels[0];
  if (selector === "right") return panels[panels.length - 1];
  if (typeof selector === "number") return panels[Math.min(Math.max(selector, 1), panels.length) - 1];
  return panels.reduce((b, w) => (w.width * w.height > b.width * b.height ? w : b));
}

/**
 * The order to look for a resource's panel in: the largest first (the old
 * default, and usually where Logos opens a book), then the rest left to right.
 */
export function searchOrder<T extends { width: number; height: number }>(panels: T[]): T[] {
  if (panels.length === 0) return [];
  const largest = selectPanel(panels, "largest");
  return [largest, ...panels.filter((p) => p !== largest)];
}

/** A panel's position for messages: "left", "right" or "panel 2 of 3". */
export function panelLabel(index: number, count: number): string {
  if (count === 1) return "the only panel";
  if (index === 0) return "the left panel";
  if (index === count - 1) return "the right panel";
  return `panel ${index + 1} of ${count}`;
}

/** Lower case, accents and punctuation removed, spaces collapsed. */
export function normalizeTitle(title: string): string {
  return title
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

/**
 * Whether the title in a copied citation names the wanted resource. Logos's
 * citation title can drop a subtitle or a volume range that the catalog
 * title has ("…, Volumes I–XV"), or the reverse, so one may contain the
 * other; a short title must match exactly, so "Revelation" does not match
 * "Revelation: A New Translation…".
 *
 * @returns true or false, or null when the copy carried no title.
 */
export function citationMatches(
  citationTitle: string | undefined,
  wanted: { title: string; abbreviatedTitle?: string | null }
): boolean | null {
  if (!citationTitle || !citationTitle.trim()) return null;
  const cited = normalizeTitle(citationTitle);
  const names = [wanted.title, wanted.abbreviatedTitle].filter((t): t is string => !!t).map(normalizeTitle).filter(Boolean);
  return names.some((name) => {
    if (cited === name) return true;
    const [shorter, longer] = cited.length <= name.length ? [cited, name] : [name, cited];
    return shorter.length >= 12 && (longer.startsWith(shorter + " ") || longer.endsWith(" " + shorter) || longer.includes(" " + shorter + " "));
  });
}

async function pickPanel(selector: PanelSelector): Promise<Rect | null> {
  const panels = await findPanels();
  return panels ? selectPanel(panels, selector) : null;
}

/**
 * Bring Logos to the front and confirm it is the frontmost process before
 * sending keystrokes. Cmd+C / Page Down go to whatever app is frontmost, so
 * this runs before every page, not just once — the user may switch windows
 * while a multi-screen read is in progress.
 */
async function ensureLogosFrontmost(app: string): Promise<void> {
  for (let i = 0; i < 3; i++) {
    const front = await osascript(
      'tell application "System Events" to get name of first application process whose frontmost is true'
    ).catch(() => "");
    if (front === app) return;
    await osascript(`tell application "${app}" to activate`).catch(() => {});
    await sleep(600);
  }
  throw new Error(`Could not bring ${app} to the front (another app keeps focus). Click on the ${app} window and retry.`);
}

/**
 * Drag-select the visible text of the Logos panel and copy it. With
 * `pages > 1`, presses Page Down between copies and concatenates the
 * results (overlaps at page boundaries are not deduplicated).
 */
export function readPanelText(pages = 1, panel: PanelSelector = "largest"): Promise<PanelTextResult> {
  return withUiLock(() => readPanelTextUnlocked(pages, panel));
}

/** Internal variant without the UI lock — for composites that already hold it. */
export async function readPanelTextUnlocked(pages = 1, panel: PanelSelector = "largest"): Promise<PanelTextResult> {
  if (process.platform !== "darwin") {
    throw new Error("read_panel_text is macOS-only (uses CGEvent + pbpaste).");
  }
  await ensureDragHelper();

  const win = await pickPanel(panel);
  if (!win) throw new Error("No Logos window found. Is Logos running and visible?");
  return readRect(win, pages);
}

/**
 * Drag-select, copy and page through one panel.
 *
 * @param accept - Checked against the first screen's citation; when it
 *   returns false, reading stops after that screen and `rejected` is set.
 */
async function readRect(
  win: Rect,
  pages: number,
  accept?: (citation: Record<string, string>) => boolean
): Promise<PanelTextResult & { rejected?: boolean }> {
  let rejected = false;
  const previousClipboard = await readClipboard().catch(() => "");
  await ensureLogosFrontmost(win.app);
  await sleep(300);

  const x1 = win.x + TEXT_OFFSETS.left;
  const y1 = win.y + TEXT_OFFSETS.top;
  const x2 = win.x + win.width - TEXT_OFFSETS.right;
  const y2 = win.y + win.height - TEXT_OFFSETS.bottom;
  if (x2 - x1 < 100 || y2 - y1 < 60) {
    throw new Error(
      `Text region too small (${x2 - x1}×${y2 - y1} px) for panel at ${win.x},${win.y} ${win.width}×${win.height}. Check LOGOS_PANEL_TEXT_OFFSETS (current: ${TEXT_OFFSETS.top},${TEXT_OFFSETS.left},${TEXT_OFFSETS.right},${TEXT_OFFSETS.bottom}) or enlarge the Logos window.`
    );
  }
  if (process.env.LOGOS_DEBUG) console.error(`[read_panel_text] panel=(${win.x},${win.y} ${win.width}×${win.height}) offsets=${JSON.stringify(TEXT_OFFSETS)} drag=(${x1},${y1})→(${x2},${y2})`);

  const chunks: string[] = [];
  let citation: Record<string, string> = {};

  for (let p = 0; p < pages; p++) {
    if (p > 0) {
      // The previous drag left keyboard focus on this panel; scroll one screen.
      await ensureLogosFrontmost(win.app);
      await osascript('tell application "System Events" to key code 121'); // Page Down
      await sleep(1500);
    }
    // Logos keeps the selection after Cmd+C, and neither a click nor Escape
    // clears it. A drag that starts on selected text becomes a drag-and-drop:
    // it copies nothing but does clear the selection, so the next drag works.
    // Hence: drag, copy, and retry when the result is empty or a stray word.
    let raw = "";
    let body = "";
    let pageCitation: Record<string, string> = {};
    for (let attempt = 0; attempt < 3 && body.length < MIN_BODY_CHARS; attempt++) {
      await clearClipboard();
      await ensureLogosFrontmost(win.app);
      await execFileAsync(DRAG_HELPER_BIN, [String(x1), String(y1), String(x2), String(y2)]);
      await sleep(500);
      await osascript('tell application "System Events" to keystroke "c" using command down');
      await sleep(1200);
      raw = await readClipboard();
      ({ body, citation: pageCitation } = splitCitation(raw));
      if (process.env.LOGOS_DEBUG) console.error(`[read_panel_text] page ${p + 1} attempt ${attempt + 1}: raw=${raw.length} body=${body.length} drag=(${x1},${y1})→(${x2},${y2})`);
    }
    if (body.length < MIN_BODY_CHARS) {
      if (p === 0) {
        throw new Error(
          "Clipboard came back empty after drag-select + Cmd+C (3 attempts). Check that (1) the Logos window is not covered by another window, (2) the host app has Accessibility permission (System Settings → Privacy & Security → Accessibility), and (3) a resource panel with text is open."
        );
      }
      break;
    }
    if (Object.keys(pageCitation).length > 0) citation = pageCitation;
    chunks.push(body);
    if (p === 0 && accept && !accept(citation)) {
      rejected = true;
      break;
    }
  }

  // Clear the selection (a short drag-and-drop on the selected text) so a
  // later call — or the user — starts from a clean panel; then restore the
  // user's clipboard.
  // (A short drag is taken as a click and leaves the selection in place, so
  // drag across a good stretch of the selected area.)
  const cx = Math.round((x1 + x2) / 2);
  const cy = Math.round((y1 + y2) / 2);
  await execFileAsync(DRAG_HELPER_BIN, [String(cx), String(cy), String(x2 - 20), String(y2 - 20)]).catch(() => {});
  if (previousClipboard) {
    await new Promise<void>((resolve) => {
      const child = execFile("pbcopy", [], { env: { ...process.env, LANG: "en_US.UTF-8" } }, () => resolve());
      child.stdin?.end(previousClipboard);
    });
  }

  const text = chunks.reduce((acc, c) => mergeOverlap(acc, c), "");
  return { text, citation, pages: chunks.length, requestedPages: pages, window: win.name, ...(rejected ? { rejected } : {}) };
}

/** What read_resource_at read on macOS, and anything the reader should doubt. */
export interface ResourcePanelRead {
  result: PanelTextResult;
  /** Which panel was read, e.g. "the left panel". */
  panel: string;
  cautions: string[];
}

/**
 * Read the panel showing a resource that was just opened. Without
 * `selector`, panels are tried largest first and the first whose copied
 * citation names the resource is read in full; if the largest panel's copy
 * carries no citation at all (Logos can be set to copy without one), the
 * book cannot be checked and that panel is read with a caution. With
 * `selector`, that panel is read and a mismatch is reported as a caution.
 *
 * @throws When no panel's citation names the resource, listing what each
 *   panel's citation gave instead.
 */
export async function readResourcePanelUnlocked(
  pages: number,
  wanted: { title: string; abbreviatedTitle?: string | null },
  selector?: PanelSelector
): Promise<ResourcePanelRead> {
  if (process.platform !== "darwin") {
    throw new Error("read_resource_at's panel search is macOS-only (uses CGEvent + pbpaste).");
  }
  await ensureDragHelper();
  const panels = await findPanels();
  if (!panels) throw new Error("No Logos window found. Is Logos running and visible?");
  const label = (p: Rect) => panelLabel(panels.indexOf(p), panels.length);

  if (selector !== undefined) {
    const win = selectPanel(panels, selector);
    const result = await readRect(win, pages);
    const match = citationMatches(result.citation.title, wanted);
    const cautions =
      match === false
        ? [`Caution: the copied citation names "${result.citation.title}", not "${wanted.title}", so ${label(win)} may show another book.`]
        : match === null
          ? [`Caution: Logos copied no citation, so it could not be checked that ${label(win)} shows "${wanted.title}".`]
          : [];
    return { result, panel: label(win), cautions };
  }

  const seen: string[] = [];
  for (const win of searchOrder(panels)) {
    let match: boolean | null = null;
    const result = await readRect(win, pages, (citation) => {
      match = citationMatches(citation.title, wanted);
      return match !== false;
    });
    if (match === true) return { result, panel: label(win), cautions: [] };
    if (match === null && seen.length === 0) {
      // The first panel tried copied no citation: Logos is probably set to copy
      // without one, so no panel can be checked. Read this one, as before.
      return {
        result,
        panel: label(win),
        cautions: [`Caution: Logos copied no citation, so it could not be checked that ${label(win)} shows "${wanted.title}".`],
      };
    }
    seen.push(`${label(win)}: ${result.citation.title ? `"${result.citation.title}"` : "no citation"}`);
  }
  throw new Error(
    `No panel's copied citation names "${wanted.title}", so nothing was returned rather than another book's text. Citations found: ${seen.join("; ")}. Pass \`panel\` to read one panel regardless.`
  );
}
