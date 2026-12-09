import { describe, it, expect } from "vitest";
import { emptySermonNote } from "../src/utils/tool-text.js";

describe("emptySermonNote", () => {
  it("says a sermon with one empty block has no text", () => {
    expect(emptySermonNote(1)).toBe("(This sermon has no text in Logos: its one block is empty.)");
  });

  it("covers no blocks and several", () => {
    expect(emptySermonNote(0)).toBe("(This sermon has no text in Logos: it has no blocks.)");
    expect(emptySermonNote(3)).toBe("(This sermon has no text in Logos: its 3 blocks are empty.)");
  });
});
