import type { PassageList, PassageListEntry } from "../types.js";

// A library that has been in use for years holds dozens of passage lists and
// well over a thousand passages; returning all of them answered "which lists
// do I have?" with tens of thousands of characters. Without a title the tool
// gives an index, each list with its size and its first few passages; with a
// title it gives the matching lists whole.

/** How many passages of each list the index shows. */
export const PASSAGE_LIST_PREVIEW = 5;

/** A passage list as returned in JSON: how many passages it has, and whether all are included. */
export interface PassageListView {
  title: string | null;
  modifiedDate: string | null;
  passageCount: number;
  /** All passages, or the first `PASSAGE_LIST_PREVIEW` when `truncated`. */
  passages: PassageListEntry[];
  truncated: boolean;
}

/**
 * The lists a title asks for: those whose title equals it, ignoring case, or
 * failing that those whose title contains it.
 *
 * @param lists - All passage lists.
 * @param title - Title or part of one.
 * @returns The matching lists, in their original order; empty when none match.
 */
export function matchPassageLists(lists: PassageList[], title: string): PassageList[] {
  const wanted = title.trim().toLowerCase();
  if (wanted === "") return [];
  const name = (l: PassageList) => (l.title ?? "").trim().toLowerCase();
  const exact = lists.filter((l) => name(l) === wanted);
  return exact.length > 0 ? exact : lists.filter((l) => name(l).includes(wanted));
}

/**
 * The lists to return for a request: every list as a preview, or the lists
 * matching `title` in full.
 *
 * @param lists - All passage lists.
 * @param title - Optional title or part of one.
 * @returns One view per list returned.
 */
export function viewPassageLists(lists: PassageList[], title?: string): PassageListView[] {
  const whole = title !== undefined && title.trim() !== "";
  const chosen = whole ? matchPassageLists(lists, title as string) : lists;
  return chosen.map((l) => {
    const truncated = !whole && l.passages.length > PASSAGE_LIST_PREVIEW;
    return {
      title: l.title,
      modifiedDate: l.modifiedDate,
      passageCount: l.passages.length,
      passages: truncated ? l.passages.slice(0, PASSAGE_LIST_PREVIEW) : l.passages,
      truncated,
    };
  });
}

const count = (n: number, noun: string) => `${n} ${noun}${n === 1 ? "" : "s"}`;

function viewText(v: PassageListView): string {
  const date = v.modifiedDate ? `, modified ${v.modifiedDate.slice(0, 10)}` : "";
  const lines = v.passages.map((p) => `- ${p.reference}`);
  if (v.passageCount === 0) lines.push("- (no passages)");
  if (v.truncated) lines.push(`- … and ${v.passageCount - v.passages.length} more`);
  return `**${v.title ?? "(untitled list)"}** (${count(v.passageCount, "passage")}${date})\n${lines.join("\n")}`;
}

/**
 * The text reply for `get_passage_lists`.
 *
 * @param lists - All passage lists (at least one).
 * @param title - Optional title or part of one.
 * @returns The index, the matching lists in full, or a note that nothing
 *   matched together with the titles that exist.
 */
export function passageListsText(lists: PassageList[], title?: string): string {
  const views = viewPassageLists(lists, title);
  const whole = title !== undefined && title.trim() !== "";
  if (whole) {
    if (views.length === 0) {
      const titles = lists.map((l) => `- ${l.title ?? "(untitled list)"}`).join("\n");
      return `No passage list has a title matching "${(title as string).trim()}". The lists are:\n${titles}`;
    }
    return `Found ${count(views.length, "passage list")} matching "${(title as string).trim()}":\n\n${views.map(viewText).join("\n\n")}`;
  }
  const total = lists.reduce((sum, l) => sum + l.passages.length, 0);
  const anyCut = views.some((v) => v.truncated);
  const hint = anyCut
    ? ` Longer lists show their first ${PASSAGE_LIST_PREVIEW} passages; pass \`title\` to get a list in full.`
    : "";
  return `Found ${count(lists.length, "passage list")} (${count(total, "passage")} in all).${hint}\n\n${views.map(viewText).join("\n\n")}`;
}
