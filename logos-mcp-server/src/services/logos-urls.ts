import { toLogosUrlRef } from "./reference-parser.js";
import type { GuideTarget } from "../types.js";

// Every link the UI tools hand to Logos. The formats are the semicolon-style
// links Logos itself emits ("Copy location"), verified on Logos 54 (Windows),
// Verbum 55 (Windows) and Logos 53 (macOS). Values are percent-encoded: %20
// for spaces (the desktop parser does not read "+" as a space) and escapes for
// "/", ":" and non-ASCII. The older slash-path forms ("logos4:///Bible/...")
// activate the app but navigate nowhere on current versions, so they are not
// offered. Builders throw only for an unparseable Bible reference; callers
// report the message.

/**
 * Builds a link that opens a passage.
 *
 * @param reference - Bible reference, e.g. "John 5:1".
 * @param bibleResourceId - Bible to open it in. When omitted, the link opens
 *   the user's preferred Bible (`logosref:`), which needs no lookup.
 * @returns The Logos URL.
 * @throws When the reference cannot be parsed.
 */
export function buildPassageUrl(reference: string, bibleResourceId?: string): string {
  if (bibleResourceId) return buildResourceUrl(bibleResourceId, reference);
  return `logosref:Bible.${toLogosUrlRef(reference)}`;
}

/**
 * Builds a link that opens a resource, optionally at a Bible reference.
 *
 * @param resourceId - Resource ID, e.g. "LLS:29.48.20".
 * @param reference - Optional Bible reference to open it at.
 * @returns The Logos URL.
 * @throws When the reference cannot be parsed.
 */
export function buildResourceUrl(resourceId: string, reference?: string): string {
  let url = `logosres:${encodeURIComponent(resourceId)}`;
  if (reference) url += `;ref=bible.${toLogosUrlRef(reference)}`;
  return url;
}

/**
 * Builds a link that opens a guide. Guides open by their display title
 * ("Passage Guide"); internal template names open blank tabs.
 *
 * @param guideTitle - Display title, e.g. "Passage Guide".
 * @param target - Bible reference or knowledge-base ID the guide opens on.
 * @returns The Logos URL.
 * @throws When the reference cannot be parsed.
 */
export function buildGuideUrl(guideTitle: string, target: GuideTarget): string {
  const ref =
    target.kind === "bible"
      ? `bible.${toLogosUrlRef(target.reference)}`
      : encodeURIComponent(target.id);
  return `logos4:Guide;t=${encodeURIComponent(guideTitle)};ref=${ref}`;
}

/**
 * Builds a link that opens a Factbook entry.
 *
 * @param kbId - Knowledge-base ID such as "bk.#Moses". A plain name opens
 *   nothing, and an ID that does not exist leaves the previous entry showing.
 * @returns The Logos URL.
 */
export function buildFactbookUrl(kbId: string): string {
  return `logos4:Factbook;ref=${encodeURIComponent(kbId)}`;
}

/**
 * Language code Bible Word Study expects for a word, from its script.
 *
 * @param word - The word to study.
 * @returns "he" for Hebrew script, "el" for Greek script, otherwise "en".
 */
export function lemmaLanguage(word: string): "he" | "el" | "en" {
  if (/[֐-׿יִ-ﭏ]/.test(word)) return "he";
  if (/[Ͱ-Ͽἀ-῿]/.test(word)) return "el";
  return "en";
}

/**
 * Builds a link that opens Bible Word Study and runs it on a word. The study
 * takes a lemma of the form `lbs/<lang>/<word>`; the slashes must be escaped
 * or Logos opens the guide empty.
 *
 * @param word - Word to study, in its own script (a transliteration such as
 *   "agape" is studied as an English word).
 * @returns The Logos URL.
 */
export function buildWordStudyUrl(word: string): string {
  const lemma = `lbs/${lemmaLanguage(word)}/${word.trim()}`;
  return `logos4:Guide;t=${encodeURIComponent("Bible Word Study")};lemma=${encodeURIComponent(lemma)}`;
}

/** Scope of a search opened in Logos's Search panel. */
export type SearchKind = "all" | "bible" | "books";

/**
 * The name Logos records in history.db (`SearchKindName`) for each search
 * kind, used to confirm that a search link opened.
 */
export const SEARCH_HISTORY_KIND: Record<SearchKind, string> = {
  all: "AllSearch",
  bible: "BibleSearch",
  books: "BooksSearch",
};

/**
 * Builds a link that opens a search with the query run. Bible and Books
 * searches reuse whatever resource scope the user last chose in that tab.
 *
 * @param query - Search text.
 * @param kind - Search scope; defaults to "all".
 * @returns The Logos URL.
 */
export function buildSearchUrl(query: string, kind: SearchKind = "all"): string {
  const q = encodeURIComponent(query);
  if (kind === "bible") return `logos4:Search;kind=Bible;q=${q}`;
  if (kind === "books") return `logos4:Search;kind=Books;q=${q}`;
  return `logos4:Search;kind=AllSearch;q=${q};syntax=v2`;
}
