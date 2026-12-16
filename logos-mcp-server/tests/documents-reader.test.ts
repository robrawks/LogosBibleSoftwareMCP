import { describe, it, expect } from "vitest";
import { blockText, blocksToMarkdown, flattenSermonTags } from "../src/services/documents-reader.js";
import { logosRawToHuman } from "../src/services/logos-books.js";

describe("logosRawToHuman: Logos book numbering in sermon passages", () => {
  it("maps the New Testament starting at 61", () => {
    expect(logosRawToHuman("bible+rvr60.61.7.16")).toBe("Matthew 7:16");
    expect(logosRawToHuman("bible.81.2.11")).toBe("1 Peter 2:11");
    expect(logosRawToHuman("bible.87.21.1-87.21.4")).toBe("Revelation 21:1-4");
  });
  it("keeps the Old Testament at 1–39", () => {
    expect(logosRawToHuman("bible+nasb95.9.16.1-9.16.13")).toBe("1 Samuel 16:1-13");
    expect(logosRawToHuman("bible.19.146.1")).toBe("Psalms 146:1");
  });
});

describe("sermon block rendering", () => {
  it("decodes XAML runs and entities", () => {
    expect(blockText('<Run Text="OBJETIVO: Que salgan convencidos&#xA;" />')).toBe("OBJETIVO: Que salgan convencidos");
    expect(blockText('<Run FontItalic="True" Text="&quot;Tú qué vas a saber.&quot;" />')).toBe('"Tú qué vas a saber."');
    expect(blockText('<Run Text="Texto base: " /><Reference IsLink="True" Reference="bible.9.16.1"><Run Text="1 Samuel 16:1-13" /></Reference>')).toBe("Texto base: 1 Samuel 16:1-13");
  });
  it("keeps apostrophes and does not decode entities twice", () => {
    expect(blockText(`<Run Text="God's grace isn't earned" />`)).toBe("God's grace isn't earned");
    // The user typed "&lt;"; one decoding pass gives that back, a second would give "<".
    expect(blockText('<Run Text="write &amp;lt; for less-than" />')).toBe("write &lt; for less-than");
  });
  it("labels unreferenced passages and illustrations in English", () => {
    const md = blocksToMarkdown([
      { kind: "passage", indent: 0, text: "For God so loved", reference: null, source: null },
      { kind: "illustration", indent: 0, text: "A lighthouse", reference: null, source: null },
    ]);
    expect(md).toBe("> **Passage** For God so loved\n\n*Illustration:* A lighthouse");
  });
  it("renders the outline as Markdown", () => {
    const md = blocksToMarkdown([
      { kind: "heading2", indent: 0, text: "I. INTRODUCCIÓN", reference: null, source: null },
      { kind: "bullet", indent: 1, text: "Punto", reference: null, source: null },
      { kind: "number", indent: 0, text: "Uno", reference: null, source: null },
      { kind: "number", indent: 0, text: "Dos", reference: null, source: null },
      { kind: "passage", indent: 0, text: "Amados, yo os ruego", reference: "1 Peter 2:11", source: "RVR95" },
      { kind: "normal", indent: 0, text: "", reference: null, source: null },
    ]);
    expect(md).toBe("## I. INTRODUCCIÓN\n\n  - Punto\n\n1. Uno\n\n2. Dos\n\n> **1 Peter 2:11, RVR95** Amados, yo os ruego");
  });
});

describe("sermon clippings leave out book text", () => {
  it("names the source of a clipping without its text", () => {
    const md = blocksToMarkdown([
      { kind: "clipping", indent: 0, text: "", reference: null, source: "Some Commentary" },
      { kind: "clipping", indent: 0, text: "", reference: null, source: null },
    ]);
    expect(md).toBe("> [Clipping from Some Commentary]\n\n> [Clipping]");
  });
});

describe("sermon tags", () => {
  it("flattens Logos tag groups", () => {
    expect(flattenSermonTags('{"referenceTags":["Ro 8"],"topicTags":[{"title":"Gracia"}],"miscellaneousTags":[]}')).toEqual(["Ro 8", "Gracia"]);
    expect(flattenSermonTags(null)).toEqual([]);
  });
});
