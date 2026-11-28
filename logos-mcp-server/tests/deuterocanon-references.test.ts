import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { join } from "path";
import {
  makeFixtureDirs,
  createDb,
  useFixtureDirs,
  cleanupFixtureDirs,
  type FixtureDirs,
} from "./helpers/fixtures.js";
import { HISTORY_SCHEMA } from "./helpers/schemas.js";
import { parseReference, toLogosUrlRef, toBibliaRef } from "../src/services/reference-parser.js";
import { buildPassageUrl, buildResourceUrl, buildGuideUrl } from "../src/services/logos-urls.js";
import { logosBookName, logosBookNumber, toGenericPoint } from "../src/services/logos-books.js";
import type { HistoryTarget } from "../src/types.js";

type StudyData = typeof import("../src/services/study-data.js");

describe("deuterocanonical book names", () => {
  it("parses full names", () => {
    expect(parseReference("Sirach 24:1")).toEqual({ book: "Sirach", chapter: 24, verse: 1 });
    expect(parseReference("Tobit 1")).toEqual({ book: "Tobit", chapter: 1 });
    expect(parseReference("Wisdom of Solomon 7:1-6")).toEqual({
      book: "Wisdom of Solomon", chapter: 7, verse: 1, endChapter: 7, endVerse: 6,
    });
    expect(parseReference("1 Maccabees 2:1")).toEqual({ book: "1 Maccabees", chapter: 2, verse: 1 });
    expect(parseReference("Psalms of Solomon 17:21")).toEqual({ book: "Psalms of Solomon", chapter: 17, verse: 21 });
  });

  it.each([
    ["Sir 24:1", "Sirach"],
    ["Ecclesiasticus 24:1", "Sirach"],
    ["Ecclus 24:1", "Sirach"],
    ["Ben Sira 24:1", "Sirach"],
    ["Wis 7:1", "Wisdom of Solomon"],
    ["Wisdom 7:1", "Wisdom of Solomon"],
    ["Tob 1:3", "Tobit"],
    ["Tobias 1:3", "Tobit"],
    ["Jdt 8:1", "Judith"],
    ["Bar 3:9", "Baruch"],
    ["1 Macc 2:1", "1 Maccabees"],
    ["1Macc 2:1", "1 Maccabees"],
    ["1 Mac 2:1", "1 Maccabees"],
    ["2 Mc 7:1", "2 Maccabees"],
    ["3 Macc 1:1", "3 Maccabees"],
    ["4 Macc 1:1", "4 Maccabees"],
    ["1 Esd 3:1", "1 Esdras"],
    ["2 Esdras 7:28", "2 Esdras"],
    ["Add Esth 11:2", "Greek Esther"],
    ["Additions to Esther 11:2", "Greek Esther"],
    ["Pss Sol 17:21", "Psalms of Solomon"],
    ["Odes 1:2", "Odes"],
  ])("resolves %s to %s", (input, book) => {
    expect(parseReference(input).book).toBe(book);
  });

  it.each([
    ["Sabiduría 7:1", "Wisdom of Solomon"],
    ["Sab 7:1", "Wisdom of Solomon"],
    ["Eclesiástico 24:1", "Sirach"],
    ["Eclo 24:1", "Sirach"],
    ["Tobías 1:3", "Tobit"],
    ["Judit 8:1", "Judith"],
    ["Baruc 3:9", "Baruch"],
    ["1 Macabeos 2:1", "1 Maccabees"],
    ["2 M 7:1", "2 Maccabees"],
  ])("resolves the Spanish form %s to %s", (input, book) => {
    expect(parseReference(input).book).toBe(book);
  });

  it("keeps the names that already resolved", () => {
    expect(parseReference("Esdras 3:1").book).toBe("Ezra"); // Spanish for Ezra, not 1 Esdras
    expect(parseReference("Est 4:14").book).toBe("Esther");
    expect(parseReference("Eccl 3:1").book).toBe("Ecclesiastes");
    expect(parseReference("Ec 3:1").book).toBe("Ecclesiastes");
    expect(parseReference("Pr 3:5").book).toBe("Proverbs");
    expect(parseReference("Mc 1:1").book).toBe("Mark");
    expect(parseReference("Jud 3").book).toBe("Jude");
  });

  it("accepts Apocalypse for Revelation", () => {
    expect(parseReference("Apocalypse 14:1")).toEqual({ book: "Revelation", chapter: 14, verse: 1 });
  });

  it("gives every deuterocanonical book but Psalm 151 a name Logos numbers", () => {
    for (let n = 40; n <= 60; n++) {
      const name = logosBookName(n) as string;
      if (name === "Psalm 151") continue; // reached as Psalms 151
      const ref = parseReference(`${name} 1:1`);
      expect(ref.book).toBe(name);
      expect(logosBookNumber(ref.book)).toBe(n);
    }
  });

  it("leaves Psalm 151 to Psalms", () => {
    expect(parseReference("Psalm 151:2")).toEqual({ book: "Psalms", chapter: 151, verse: 2 });
    expect(toLogosUrlRef("Psalm 151:2")).toBe("Ps151.2");
  });
});

describe("single-chapter deuterocanonical books", () => {
  it("reads a lone number as a verse", () => {
    expect(parseReference("Susanna 5")).toEqual({ book: "Susanna", chapter: 1, verse: 5 });
    expect(parseReference("Bel and the Dragon 3-5")).toEqual({
      book: "Bel and the Dragon", chapter: 1, verse: 3, endChapter: 1, endVerse: 5,
    });
    expect(parseReference("Prayer of Manasseh 2")).toEqual({ book: "Prayer of Manasseh", chapter: 1, verse: 2 });
    expect(parseReference("Song of Three Youths 28")).toEqual({ book: "Song of Three Youths", chapter: 1, verse: 28 });
  });

  it("numbers the Letter of Jeremiah's chapter 6, as Logos does", () => {
    expect(parseReference("Letter of Jeremiah 4")).toEqual({ book: "Letter of Jeremiah", chapter: 6, verse: 4 });
    expect(parseReference("Letter of Jeremiah 6:4")).toEqual({ book: "Letter of Jeremiah", chapter: 6, verse: 4 });
    expect(parseReference("Letter of Jeremiah 1:4")).toEqual({ book: "Letter of Jeremiah", chapter: 6, verse: 4 });
    expect(parseReference("Ep Jer 4-7")).toEqual({
      book: "Letter of Jeremiah", chapter: 6, verse: 4, endChapter: 6, endVerse: 7,
    });
  });

  it("leaves the protocanonical single-chapter books as they were", () => {
    expect(parseReference("Jude 4")).toEqual({ book: "Jude", chapter: 1, verse: 4 });
    expect(parseReference("Jude 1:4-6")).toEqual({ book: "Jude", chapter: 1, verse: 4, endChapter: 1, endVerse: 6 });
    expect(parseReference("Philemon 10")).toEqual({ book: "Philemon", chapter: 1, verse: 10 });
  });
});

// Link forms checked on Verbum 55 (Windows) by sending each one and reading
// the row Logos wrote to history.db.
describe("links to deuterocanonical passages", () => {
  it("uses the abbreviations Logos accepts", () => {
    expect(toLogosUrlRef("Sirach 24:1")).toBe("Sir24.1");
    expect(toLogosUrlRef("Tobit 1:3")).toBe("Tob1.3");
    expect(toLogosUrlRef("Judith 8:1")).toBe("Jdt8.1");
    expect(toLogosUrlRef("Wisdom 7:1")).toBe("Wis7.1");
    expect(toLogosUrlRef("Baruch 3:9")).toBe("Bar3.9");
    expect(toLogosUrlRef("1 Macc 2:1-5")).toBe("1Mac2.1-2.5");
    expect(toLogosUrlRef("2 Maccabees 7:1")).toBe("2Mac7.1");
    expect(toLogosUrlRef("Susanna 5")).toBe("Sus1.5");
    expect(toLogosUrlRef("Letter of Jeremiah 4")).toBe("LetJer6.4");
    expect(toLogosUrlRef("Sirach 26-27")).toBe("Sir26-27");
  });

  it("builds passage, resource and guide links", () => {
    expect(buildPassageUrl("Sirach 24:1")).toBe("logosref:Bible.Sir24.1");
    expect(buildResourceUrl("LLS:1.0.41", "1 Macc 2:1")).toBe("logosres:LLS%3A1.0.41;ref=bible.1Mac2.1");
    expect(buildGuideUrl("Passage Guide", { kind: "bible", reference: "Wis 7:1-6" })).toBe(
      "logos4:Guide;t=Passage%20Guide;ref=bible.Wis7.1-7.6"
    );
  });

  it("sends Daniel 13-14 and Baruch 6 as the books Logos links reach", () => {
    expect(toLogosUrlRef("Daniel 13:2")).toBe("Sus1.2");
    expect(toLogosUrlRef("Daniel 13:1-9")).toBe("Sus1.1-1.9");
    expect(toLogosUrlRef("Daniel 14:3")).toBe("Bel1.3");
    expect(toLogosUrlRef("Baruch 6:4")).toBe("LetJer6.4");
    // parseReference still reports what was written
    expect(parseReference("Daniel 13:2")).toEqual({ book: "Daniel", chapter: 13, verse: 2 });
  });

  it("leaves other chapters and ranges that leave the chapter alone", () => {
    expect(toLogosUrlRef("Daniel 12:1")).toBe("Da12.1");
    expect(toLogosUrlRef("Baruch 5:1")).toBe("Bar5.1");
    expect(toLogosUrlRef("Daniel 12:1-13:4")).toBe("Da12.1-13.4");
  });

  it("names the book in a Biblia reference", () => {
    expect(toBibliaRef("Sir 24:1")).toBe("Sirach+24:1");
  });
});

describe("toGenericPoint", () => {
  it("maps the Catholic-order chapters to their own books", () => {
    expect(toGenericPoint({ book: 27, chapter: 13, verse: 2 })).toEqual({ book: 48, chapter: 1, verse: 2 });
    expect(toGenericPoint({ book: 27, chapter: 14, verse: 3 })).toEqual({ book: 49, chapter: 1, verse: 3 });
    expect(toGenericPoint({ book: 45, chapter: 6, verse: 4 })).toEqual({ book: 46, chapter: 6, verse: 4 });
  });

  it("leaves everything else unchanged", () => {
    expect(toGenericPoint({ book: 27, chapter: 12, verse: 1 })).toEqual({ book: 27, chapter: 12, verse: 1 });
    expect(toGenericPoint({ book: 48, chapter: 1, verse: 2 })).toEqual({ book: 48, chapter: 1, verse: 2 });
    expect(toGenericPoint({ book: 87, chapter: 14, verse: 1 })).toEqual({ book: 87, chapter: 14, verse: 1 });
  });
});

// Rows as Verbum 55 recorded them for these links.
describe("history confirmation across the two numberings", () => {
  const FAST = { timeoutMs: 60, intervalMs: 10 };
  const preferredBible = (reference: string): HistoryTarget => ({ kind: "resource", reference });
  let dirs: FixtureDirs;
  let studyData: StudyData;
  let historyPath: string;

  function addRow(id: string, title: string, subtitle: string, bookmark: string): void {
    createDb(
      historyPath,
      `INSERT INTO History (Id, Title, Subtitle, LastVisited, Bookmark) VALUES
         ('${id}', '${title}', '${subtitle}', '2026-11-28T21:00:00Z', '${bookmark}');`
    );
  }

  beforeAll(async () => {
    dirs = makeFixtureDirs();
    historyPath = join(dirs.catalogDir, "HistoryManager", "history.db");
    createDb(
      historyPath,
      `PRAGMA journal_mode = WAL; ${HISTORY_SCHEMA}
       INSERT INTO History (Id, Title, Subtitle, LastVisited, Bookmark) VALUES
         ('h0', 'ESV', 'John 1:1', '2026-11-28T20:00:00Z', 'Resource|Id=LLS:1.0.710|Reference=bible+esv.64.1.1');`
    );
    useFixtureDirs(dirs);
    studyData = await import("../src/services/study-data.js");
  });
  afterAll(() => cleanupFixtureDirs(dirs));

  it("confirms a deuterocanonical passage by its Logos book number", async () => {
    const target = preferredBible("Sirach 24:1");
    const before = studyData.snapshotHistory(target);
    addRow("h1", "RSVCE", "Sirach 24:1", "Resource|Id=LLS:1.0.41|Reference=bible+rsvce.44.24.1");
    const result = await studyData.waitForHistoryVisit(target, before, FAST);
    expect(result.status).toBe("confirmed");
  });

  it("confirms Susanna when the Bible records it as Daniel 13", async () => {
    const target = preferredBible("Susanna 2");
    const before = studyData.snapshotHistory(target);
    addRow("h2", "RSVCE", "Daniel 13:2", "Resource|Id=LLS:1.0.41|Reference=bible+rsvce.27.13.2");
    expect((await studyData.waitForHistoryVisit(target, before, FAST)).status).toBe("confirmed");
  });

  it("confirms Daniel 14 when the Bible records it as Bel and the Dragon", async () => {
    const target = preferredBible("Daniel 14:3");
    const before = studyData.snapshotHistory(target);
    addRow("h3", "NRSV", "Bel and the Dragon 3", "Resource|Id=LLS:1.0.20|Reference=bible+nrsv.49.1.3");
    expect((await studyData.waitForHistoryVisit(target, before, FAST)).status).toBe("confirmed");
  });

  it("confirms the Letter of Jeremiah when the Bible records it as Baruch 6", async () => {
    const target = preferredBible("Letter of Jeremiah 5");
    const before = studyData.snapshotHistory(target);
    addRow("h4", "RSVCE", "Baruch 6:5", "Resource|Id=LLS:1.0.41|Reference=bible+rsvce.45.6.5");
    expect((await studyData.waitForHistoryVisit(target, before, FAST)).status).toBe("confirmed");
  });

  it("does not take another verse of the chapter as the visit", async () => {
    const target = preferredBible("Susanna 9");
    const before = studyData.snapshotHistory(target);
    addRow("h5", "RSVCE", "Daniel 13:20", "Resource|Id=LLS:1.0.41|Reference=bible+rsvce.27.13.20");
    expect((await studyData.waitForHistoryVisit(target, before, FAST)).status).toBe("unconfirmed");
  });
});
