import { describe, it, expect } from "vitest";
import {
  buildPassageUrl,
  buildResourceUrl,
  buildGuideUrl,
  buildFactbookUrl,
  buildWordStudyUrl,
  buildSearchUrl,
  lemmaLanguage,
  SEARCH_HISTORY_KIND,
} from "../src/services/logos-urls.js";

// Every expected string is a link form verified against a running app: on
// Logos 54 (design doc F1, F5, F6) and on Verbum 55, where each was confirmed
// by the row Logos wrote to history.db.

describe("buildPassageUrl", () => {
  it("opens the user's preferred Bible when no Bible is named", () => {
    expect(buildPassageUrl("John 5:1")).toBe("logosref:Bible.Jn5.1");
    expect(buildPassageUrl("Genesis 1:1-2:3")).toBe("logosref:Bible.Ge1.1-2.3");
    expect(buildPassageUrl("Psalms 23")).toBe("logosref:Bible.Ps23");
  });

  it("opens the passage in a named Bible resource", () => {
    expect(buildPassageUrl("John 5:1", "LLS:LEB")).toBe("logosres:LLS%3ALEB;ref=bible.Jn5.1");
    expect(buildPassageUrl("Romans 8:28-30", "LLS:CSB")).toBe("logosres:LLS%3ACSB;ref=bible.Ro8.28-8.30");
  });

  it("throws for an unparseable reference", () => {
    expect(() => buildPassageUrl("not a ref")).toThrow("Cannot parse reference");
    expect(() => buildPassageUrl("not a ref", "LLS:LEB")).toThrow("Cannot parse reference");
  });
});

describe("buildResourceUrl", () => {
  it("opens a resource, optionally at a reference", () => {
    expect(buildResourceUrl("LLS:29.48.20", "John 5:14")).toBe("logosres:LLS%3A29.48.20;ref=bible.Jn5.14");
    expect(buildResourceUrl("LLS:29.48.20")).toBe("logosres:LLS%3A29.48.20");
  });
});

describe("buildGuideUrl", () => {
  it("uses semicolon links with the display title", () => {
    expect(buildGuideUrl("Passage Guide", { kind: "bible", reference: "John 5:1" })).toBe(
      "logos4:Guide;t=Passage%20Guide;ref=bible.Jn5.1"
    );
    expect(buildGuideUrl("Exegetical Guide", { kind: "bible", reference: "John 5:14" })).toBe(
      "logos4:Guide;t=Exegetical%20Guide;ref=bible.Jn5.14"
    );
  });

  it("encodes spaces in the title as %20, never as +", () => {
    // Logos does not read "+" as a space: t=Passage+Guide fails to load.
    expect(buildGuideUrl("Passage Guide", { kind: "bible", reference: "Romans 12:1-2" })).not.toContain("+");
  });

  it("passes a knowledge-base subject as an encoded ref", () => {
    expect(buildGuideUrl("Topic Guide", { kind: "kb", id: "bk.%Sabbath" })).toBe(
      "logos4:Guide;t=Topic%20Guide;ref=bk.%25Sabbath"
    );
    expect(buildGuideUrl("Sermon Starter Guide", { kind: "kb", id: "bk.to:DBT-5333" })).toBe(
      "logos4:Guide;t=Sermon%20Starter%20Guide;ref=bk.to%3ADBT-5333"
    );
  });
});

describe("buildFactbookUrl", () => {
  it("opens a knowledge-base ID", () => {
    expect(buildFactbookUrl("bk.#Moses")).toBe("logos4:Factbook;ref=bk.%23Moses");
    expect(buildFactbookUrl("bk.%Sabbath")).toBe("logos4:Factbook;ref=bk.%25Sabbath");
    expect(buildFactbookUrl("bk.@BethlehemOfJudah")).toBe("logos4:Factbook;ref=bk.%40BethlehemOfJudah");
  });
});

describe("lemmaLanguage", () => {
  it("detects the language from the script of the word", () => {
    expect(lemmaLanguage("πίστις")).toBe("el");
    expect(lemmaLanguage("ἄγγελος")).toBe("el");
    expect(lemmaLanguage("חֶסֶד")).toBe("he");
    expect(lemmaLanguage("mercy")).toBe("en");
    // A transliteration is Latin script, so it is studied as an English word.
    expect(lemmaLanguage("agape")).toBe("en");
  });
});

describe("buildWordStudyUrl", () => {
  it("runs the study on an English word", () => {
    expect(buildWordStudyUrl("mercy")).toBe("logos4:Guide;t=Bible%20Word%20Study;lemma=lbs%2Fen%2Fmercy");
  });

  it("runs the study on a Greek or Hebrew lemma", () => {
    expect(buildWordStudyUrl("πίστις")).toBe(
      "logos4:Guide;t=Bible%20Word%20Study;lemma=lbs%2Fel%2F%CF%80%CE%AF%CF%83%CF%84%CE%B9%CF%82"
    );
    expect(buildWordStudyUrl("חֶסֶד")).toBe(
      "logos4:Guide;t=Bible%20Word%20Study;lemma=lbs%2Fhe%2F%D7%97%D6%B6%D7%A1%D6%B6%D7%93"
    );
  });

  it("escapes the slashes in the lemma, which Logos requires", () => {
    // With literal slashes Logos opens the guide without running the study.
    expect(buildWordStudyUrl(" mercy ")).not.toMatch(/lemma=lbs\//);
  });
});

describe("buildSearchUrl", () => {
  it("opens an All search by default", () => {
    expect(buildSearchUrl("justification by faith")).toBe(
      "logos4:Search;kind=AllSearch;q=justification%20by%20faith;syntax=v2"
    );
    expect(buildSearchUrl("sabbath", "all")).toBe("logos4:Search;kind=AllSearch;q=sabbath;syntax=v2");
  });

  it("opens a Bible or Books search", () => {
    expect(buildSearchUrl("steadfast love", "bible")).toBe("logos4:Search;kind=Bible;q=steadfast%20love");
    expect(buildSearchUrl("theosis", "books")).toBe("logos4:Search;kind=Books;q=theosis");
  });

  it("names each kind as Logos records it in history", () => {
    expect(SEARCH_HISTORY_KIND).toEqual({ all: "AllSearch", bible: "BibleSearch", books: "BooksSearch" });
  });
});
