import { describe, it, expect } from "vitest";
import {
  PASSAGE_LIST_PREVIEW,
  matchPassageLists,
  viewPassageLists,
  passageListsText,
} from "../src/utils/passage-lists.js";
import type { PassageList } from "../src/types.js";

const passages = (book: string, n: number) =>
  Array.from({ length: n }, (_, i) => ({ rawReference: `bible.87.${i + 1}.1`, reference: `${book} ${i + 1}:1` }));

const LISTS: PassageList[] = [
  { title: "Lamb in Revelation", modifiedDate: "2026-11-20T10:00:00Z", passages: passages("Revelation", 12) },
  { title: "Sheol", modifiedDate: "2024-07-20T00:11:38-04:00", passages: passages("Job", 3) },
  { title: "Sheol in the Psalms", modifiedDate: null, passages: passages("Psalms", PASSAGE_LIST_PREVIEW) },
  { title: null, modifiedDate: "2023-01-01T00:00:00Z", passages: [] },
];

describe("matchPassageLists", () => {
  it("prefers an exact title, ignoring case", () => {
    expect(matchPassageLists(LISTS, "sheol").map((l) => l.title)).toEqual(["Sheol"]);
  });

  it("falls back to titles that contain the text", () => {
    expect(matchPassageLists(LISTS, "psalms").map((l) => l.title)).toEqual(["Sheol in the Psalms"]);
    expect(matchPassageLists(LISTS, "  REVELATION ").map((l) => l.title)).toEqual(["Lamb in Revelation"]);
  });

  it("returns nothing for no match or a blank title", () => {
    expect(matchPassageLists(LISTS, "Zion")).toEqual([]);
    expect(matchPassageLists(LISTS, "   ")).toEqual([]);
  });
});

describe("viewPassageLists", () => {
  it("previews every list when no title is given", () => {
    const views = viewPassageLists(LISTS);
    expect(views.map((v) => [v.passageCount, v.passages.length, v.truncated])).toEqual([
      [12, PASSAGE_LIST_PREVIEW, true],
      [3, 3, false],
      [PASSAGE_LIST_PREVIEW, PASSAGE_LIST_PREVIEW, false],
      [0, 0, false],
    ]);
    expect(views[0].passages[0].reference).toBe("Revelation 1:1");
  });

  it("returns a named list in full", () => {
    const views = viewPassageLists(LISTS, "lamb");
    expect(views).toHaveLength(1);
    expect(views[0]).toMatchObject({ title: "Lamb in Revelation", passageCount: 12, truncated: false });
    expect(views[0].passages).toHaveLength(12);
  });

  it("treats a blank title as none", () => {
    expect(viewPassageLists(LISTS, "  ")).toHaveLength(LISTS.length);
  });
});

describe("passageListsText", () => {
  it("gives an index with sizes, a preview and how to get the rest", () => {
    const text = passageListsText(LISTS);
    expect(text).toContain("Found 4 passage lists (20 passages in all).");
    expect(text).toContain(`Longer lists show their first ${PASSAGE_LIST_PREVIEW} passages; pass \`title\` to get a list in full.`);
    expect(text).toContain(
      "**Lamb in Revelation** (12 passages, modified 2026-11-20)\n- Revelation 1:1\n- Revelation 2:1\n- Revelation 3:1\n- Revelation 4:1\n- Revelation 5:1\n- … and 7 more"
    );
    expect(text).toContain("**Sheol** (3 passages, modified 2024-07-20)\n- Job 1:1\n- Job 2:1\n- Job 3:1");
    expect(text).not.toContain("Job 3:1\n- …");
    expect(text).toContain("**(untitled list)** (0 passages, modified 2023-01-01)\n- (no passages)");
  });

  it("leaves out the hint when no list is cut short", () => {
    const text = passageListsText(LISTS.slice(1));
    expect(text).toContain("Found 3 passage lists (8 passages in all).\n\n");
    expect(text).not.toContain("pass `title`");
  });

  it("gives a named list in full", () => {
    const text = passageListsText(LISTS, "Lamb in Revelation");
    expect(text).toContain('Found 1 passage list matching "Lamb in Revelation":');
    expect(text).toContain("- Revelation 12:1");
    expect(text).not.toContain("more");
  });

  it("names the lists that exist when nothing matches", () => {
    const text = passageListsText(LISTS, "Zion");
    expect(text).toContain('No passage list has a title matching "Zion". The lists are:');
    expect(text).toContain("- Lamb in Revelation\n- Sheol\n- Sheol in the Psalms\n- (untitled list)");
  });
});
