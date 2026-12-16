import { describe, it, expect } from "vitest";
import { splitCitation, mergeOverlap } from "../src/services/panel-text.js";
import { parseTextOffsets, normalizeTitle, citationMatches, searchOrder, selectPanel, panelLabel } from "../src/services/panel-text.js";

describe("splitCitation", () => {
  it("separates body from the %X citation block", () => {
    const raw = "Texto del comentario.\n\n%T The First Epistle\n%E Lias, J. J.\n%D 1905\n%P 31–32\n";
    const { body, citation } = splitCitation(raw);
    expect(body).toBe("Texto del comentario.");
    expect(citation).toEqual({ title: "The First Epistle", editor: "Lias, J. J.", year: "1905", pages: "31–32" });
  });
  it("returns the whole text when there is no citation", () => {
    expect(splitCitation("solo texto")).toEqual({ body: "solo texto", citation: {} });
  });
});

describe("mergeOverlap", () => {
  it("drops the part of the next screen already seen", () => {
    const a = "La gracia de Dios que os fue dada en Cristo Jesús; porque en todas las cosas fuisteis enriquecidos en él";
    const b = "porque en todas las cosas fuisteis enriquecidos en él, en toda palabra y en toda ciencia";
    expect(mergeOverlap(a, b)).toBe(a + "\n, en toda palabra y en toda ciencia");
  });
  it("ignores whitespace differences in the overlap", () => {
    const a = "uno dos tres cuatro cinco seis siete ocho nueve diez once doce";
    const b = "cuatro cinco  seis\nsiete ocho nueve diez once doce trece";
    expect(mergeOverlap(a, b)).toBe(a + "\ntrece");
  });
  it("keeps both when there is no overlap", () => {
    expect(mergeOverlap("aaa", "bbb")).toBe("aaa\n\nbbb");
    expect(mergeOverlap("", "bbb")).toBe("bbb");
  });
});

describe("parseTextOffsets (LOGOS_PANEL_TEXT_OFFSETS)", () => {
  const d = { top: 165, left: 20, right: 40, bottom: 10 };
  it("returns defaults when unset or blank", () => {
    expect(parseTextOffsets(undefined, d)).toEqual(d);
    expect(parseTextOffsets("  ", d)).toEqual(d);
  });
  it("parses top,left,right,bottom", () => {
    expect(parseTextOffsets("130, 20,40 ,10", d)).toEqual({ top: 130, left: 20, right: 40, bottom: 10 });
  });
  it("falls back on malformed values", () => {
    expect(parseTextOffsets("130,20,40", d)).toEqual(d);
    expect(parseTextOffsets("a,b,c,d", d)).toEqual(d);
    expect(parseTextOffsets("-5,20,40,10", d)).toEqual(d);
    expect(parseTextOffsets("1.5,20,40,10", d)).toEqual(d);
  });
});

describe("normalizeTitle", () => {
  it("drops case, accents and punctuation", () => {
    expect(normalizeTitle("A Greek-English Lexicon of the New Testament, 3rd ed.")).toBe("a greek english lexicon of the new testament 3rd ed");
    expect(normalizeTitle("Comentário Bíblico")).toBe("comentario biblico");
    expect(normalizeTitle("Faith & Order")).toBe("faith and order");
  });
});

describe("citationMatches", () => {
  const hastings = {
    title: "A Dictionary of the Bible: Dealing with Its Language, Literature, and Contents Including the Biblical Theology, Volumes I–V",
    abbreviatedTitle: "",
  };
  const koester = { title: "Revelation: A New Translation with Introduction and Commentary", abbreviatedTitle: null };

  it("matches the same title, and a citation that drops the volume range", () => {
    expect(citationMatches(koester.title, koester)).toBe(true);
    expect(citationMatches("A Dictionary of the Bible: Dealing with Its Language, Literature, and Contents Including the Biblical Theology", hastings)).toBe(true);
    expect(citationMatches("Lectionary for Mass", { title: "Lectionary for Mass: For Use in the Dioceses of the United States of America, Second Typical Edition, Volumes I–IV" })).toBe(true);
  });

  it("matches the abbreviated title", () => {
    expect(citationMatches("BDAG", { title: "A Greek-English Lexicon of the New Testament and Other Early Christian Literature, 3rd ed.", abbreviatedTitle: "BDAG" })).toBe(true);
  });

  it("rejects another book, and a short title inside a longer one", () => {
    expect(citationMatches("The Apocalypse of St. John", koester)).toBe(false);
    expect(citationMatches("Revelation", koester)).toBe(false);
    expect(citationMatches("The Holy Bible: English Standard Version", hastings)).toBe(false);
  });

  it("does not match a title that only shares a word boundary inside another word", () => {
    expect(citationMatches("Dictionary of the Bibles", { title: "Dictionary of the Bible" })).toBe(false);
  });

  it("is null when the copy carried no title", () => {
    expect(citationMatches(undefined, koester)).toBeNull();
    expect(citationMatches("  ", koester)).toBeNull();
  });
});

describe("panel order", () => {
  const left = { x: 0, width: 600, height: 900 };
  const middle = { x: 600, width: 900, height: 900 };
  const right = { x: 1500, width: 500, height: 900 };
  const panels = [left, middle, right];

  it("selects by side, number or size", () => {
    expect(selectPanel(panels, "left")).toBe(left);
    expect(selectPanel(panels, "right")).toBe(right);
    expect(selectPanel(panels, 2)).toBe(middle);
    expect(selectPanel(panels, 9)).toBe(right);
    expect(selectPanel(panels, "largest")).toBe(middle);
  });

  it("searches the largest panel first, then the rest left to right", () => {
    expect(searchOrder(panels)).toEqual([middle, left, right]);
    expect(searchOrder([])).toEqual([]);
  });

  it("names a panel by its place", () => {
    expect(panelLabel(0, 1)).toBe("the only panel");
    expect(panelLabel(0, 3)).toBe("the left panel");
    expect(panelLabel(1, 3)).toBe("panel 2 of 3");
    expect(panelLabel(2, 3)).toBe("the right panel");
  });
});
