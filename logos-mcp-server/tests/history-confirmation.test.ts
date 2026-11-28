import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { join } from "path";
import { readFileSync, writeFileSync } from "fs";
import {
  makeFixtureDirs,
  createDb,
  useFixtureDirs,
  cleanupFixtureDirs,
  type FixtureDirs,
} from "./helpers/fixtures.js";
import { HISTORY_SCHEMA } from "./helpers/schemas.js";
import type { HistoryTarget } from "../src/types.js";

type StudyData = typeof import("../src/services/study-data.js");

const FAST = { timeoutMs: 60, intervalMs: 10 };
// The fixtures' visits are from the morning of 2026-10-15; an earlier visit
// only counts as "seen before" within a day of the current time.
const THAT_MORNING = Date.parse("2026-10-15T08:00:00Z");
const RECENT = { ...FAST, now: THAT_MORNING };

const resource = (resourceId: string, reference?: string): HistoryTarget => ({ kind: "resource", resourceId, reference });
const bibleGuide = (guideTitle: string, reference: string): HistoryTarget => ({
  kind: "guide",
  guideTitle,
  subject: { kind: "bible", reference },
});
const kbGuide = (guideTitle: string, id: string): HistoryTarget => ({ kind: "guide", guideTitle, subject: { kind: "kb", id } });
const factbook = (kbId: string): HistoryTarget => ({ kind: "factbook", kbId });
const search = (query: string, searchKind = "AllSearch"): HistoryTarget => ({ kind: "search", query, searchKind });

// Bookmark, title and subtitle shapes from the Logos 54 test install (design
// doc F12); search bookmarks are trimmed to the fields that matter.
function addRow(path: string, id: string, title: string, subtitle: string, bookmark: string): void {
  createDb(
    path,
    `INSERT INTO History (Id, Title, Subtitle, LastVisited, Bookmark) VALUES
       ('${id}', '${title}', '${subtitle}', '2026-10-15T07:00:00Z', '${bookmark}');`
  );
}

function historyFixture(rows: string): { dirs: FixtureDirs; historyPath: string } {
  const dirs = makeFixtureDirs();
  const historyPath = join(dirs.catalogDir, "HistoryManager", "history.db");
  // WAL, like Logos's own history.db, so test writes and polling reads
  // follow the same locking rules as in real use.
  createDb(historyPath, `PRAGMA journal_mode = WAL; ${HISTORY_SCHEMA} ${rows}`);
  return { dirs, historyPath };
}

// Tests run in order: later ones add and change rows.
describe("history confirmation for resources", () => {
  let dirs: FixtureDirs;
  let studyData: StudyData;
  let historyPath: string;

  beforeAll(async () => {
    ({ dirs, historyPath } = historyFixture(
      `INSERT INTO History (Id, Title, Subtitle, LastVisited, Bookmark) VALUES
         ('h1', 'PNTC Jn', 'John 5:14', '2026-10-15T06:58:20Z', 'Resource|Id=LLS:29.48.20|Reference=bible.64.5.14');`
    ));
    useFixtureDirs(dirs);
    studyData = await import("../src/services/study-data.js");
  });
  afterAll(() => cleanupFixtureDirs(dirs));

  it("snapshots a resource's existing visits and where Logos is now", () => {
    const pntc = studyData.snapshotHistory(resource("LLS:29.48.20", "John 5:14"));
    expect(pntc?.ids).toEqual(new Set(["h1"]));
    expect(pntc?.alreadyShowing?.id).toBe("h1"); // h1 is the newest row and the same location
    expect(studyData.snapshotHistory(resource("LLS:29.48.20", "John 5:20"))?.alreadyShowing).toBeNull();
    expect(studyData.snapshotHistory(resource("LLS:LEB"))).toEqual({ ids: new Set(), alreadyShowing: null });
  });

  it("does not count a visit that was already there, even from the launch second", async () => {
    const target = resource("LLS:29.48.20", "John 5:20");
    const before = studyData.snapshotHistory(target);
    expect(await studyData.waitForHistoryVisit(target, before, FAST)).toEqual({ status: "unconfirmed" });
  });

  it("reports a location Logos was already showing, which adds no row", async () => {
    const target = resource("LLS:29.48.20", "John 5:14");
    const before = studyData.snapshotHistory(target);
    const r = await studyData.waitForHistoryVisit(target, before, FAST);
    expect(r.status === "already_open" && r.visit.id).toBe("h1");
  });

  it("does not count other resources", async () => {
    const before = studyData.snapshotHistory(resource("LLS:LEB"));
    expect(await studyData.waitForHistoryVisit(resource("LLS:LEB"), before, FAST)).toEqual({ status: "unconfirmed" });
  });

  it("keeps polling until Logos writes a new row", async () => {
    const target = resource("LLS:LEB", "John 5:1");
    const before = studyData.snapshotHistory(target);
    setTimeout(() => {
      addRow(historyPath, "h2", "LEB", "John 5:1", "Resource|Id=LLS:LEB|Reference=bible+leb2.64.5.1");
    }, 50);
    const r = await studyData.waitForHistoryVisit(target, before, { timeoutMs: 3000, intervalMs: 20 });
    expect(r.status).toBe("confirmed");
    if (r.status === "confirmed") {
      expect(r.visit).toMatchObject({ id: "h2", title: "LEB", subtitle: "John 5:1" });
    }
  });

  it("ignores an updated row: Logos bumps LastVisited on the row the user leaves", async () => {
    const target = resource("LLS:29.48.20", "John 5:20");
    const before = studyData.snapshotHistory(target);
    createDb(historyPath, "UPDATE History SET LastVisited = '2026-10-15T07:05:00Z' WHERE Id = 'h1';");
    expect(await studyData.waitForHistoryVisit(target, before, FAST)).toEqual({ status: "unconfirmed" });
  });
});

const EXEGETICAL_JN_5_14 = "Guides|Key=BibleReference%7cref%3dbible.64.5.14|TemplateName=ExegeticalGuide";
const TOPIC_SABBATH = "Guides|Key=Topic%7cref%3dbk.%2525Sabbath|TemplateName=TopicGuide";
const SERMON_STARTER = "Guides|TemplateName=SermonStarterGuide";
const FACTBOOK_MOSES = "Factbook|ReportId=ref:bk.#Moses";
const SEARCH_BAPTISM = "Search|QueryText=baptism|SearchKindName=AllSearch";

// Tests run in order: each adds the row it then expects to be the newest.
describe("history confirmation for guides, Factbook entries and searches", () => {
  let dirs: FixtureDirs;
  let studyData: StudyData;
  let historyPath: string;

  beforeAll(async () => {
    ({ dirs, historyPath } = historyFixture(
      `INSERT INTO History (Id, Title, Subtitle, LastVisited, Bookmark) VALUES
         ('g1', 'Exegetical Guide', 'John 5:14', '2026-10-15T06:50:00Z', '${EXEGETICAL_JN_5_14}'),
         ('t1', 'Topic Guide', 'Sabbath', '2026-10-15T06:51:00Z', '${TOPIC_SABBATH}'),
         ('f1', 'Factbook | Moses', '', '2026-10-15T06:52:00Z', '${FACTBOOK_MOSES}'),
         ('s1', 'Search', 'baptism | All', '2026-10-15T06:53:00Z', '${SEARCH_BAPTISM}');`
    ));
    useFixtureDirs(dirs);
    studyData = await import("../src/services/study-data.js");
  });
  afterAll(() => cleanupFixtureDirs(dirs));

  it("snapshots the rows of the same kind of target", () => {
    expect(studyData.snapshotHistory(bibleGuide("Exegetical Guide", "Romans 12:1"))?.ids).toEqual(new Set(["g1"]));
    expect(studyData.snapshotHistory(kbGuide("topic guide", "bk.%Rest"))?.ids).toEqual(new Set(["t1"]));
    expect(studyData.snapshotHistory(bibleGuide("Passage Guide", "John 5:14"))?.ids).toEqual(new Set());
    expect(studyData.snapshotHistory(factbook("bk.#David"))?.ids).toEqual(new Set(["f1"]));
    expect(studyData.snapshotHistory(search("grace"))?.ids).toEqual(new Set(["s1"]));
    expect(studyData.snapshotHistory(search("grace", "BooksSearch"))?.ids).toEqual(new Set());
  });

  it("compares a search's query, ignoring case and surrounding spaces", () => {
    expect(studyData.snapshotHistory(search(" Baptism "))?.alreadyShowing?.id).toBe("s1");
    expect(studyData.snapshotHistory(search("faith"))?.alreadyShowing).toBeNull();
    expect(studyData.snapshotHistory(bibleGuide("Exegetical Guide", "John 5:14"))?.alreadyShowing).toBeNull(); // g1 is not the newest row
  });

  it("compares an encoded search query", () => {
    addRow(historyPath, "s2", "Search", "justification by faith | All", "Search|QueryText=justification%20by%20faith|SearchKindName=AllSearch");
    expect(studyData.snapshotHistory(search("justification by faith"))?.alreadyShowing?.id).toBe("s2");
  });

  it("compares a Bible guide's passage and template", () => {
    addRow(historyPath, "g2", "Exegetical Guide", "John 5:14", EXEGETICAL_JN_5_14);
    expect(studyData.snapshotHistory(bibleGuide("Exegetical Guide", "John 5:14"))?.alreadyShowing?.id).toBe("g2");
    expect(studyData.snapshotHistory(bibleGuide("Exegetical Guide", "John 5:15"))?.alreadyShowing).toBeNull();
    expect(studyData.snapshotHistory(bibleGuide("Passage Guide", "John 5:14"))?.alreadyShowing).toBeNull();
  });

  it("compares a topic guide's knowledge-base ID through both encodings", () => {
    addRow(historyPath, "t2", "Topic Guide", "Sabbath", TOPIC_SABBATH);
    expect(studyData.snapshotHistory(kbGuide("Topic Guide", "bk.%Sabbath"))?.alreadyShowing?.id).toBe("t2");
    expect(studyData.snapshotHistory(kbGuide("Topic Guide", "bk.%Rest"))?.alreadyShowing).toBeNull();
  });

  it("treats a Sermon Starter row, which has no subject, as showing any subject", () => {
    addRow(historyPath, "ss1", "Sermon Starter Guide", "", SERMON_STARTER);
    expect(studyData.snapshotHistory(kbGuide("Sermon Starter Guide", "bk.to:DBT-5333"))?.alreadyShowing?.id).toBe("ss1");
  });

  it("compares a Factbook entry's knowledge-base ID", () => {
    addRow(historyPath, "f2", "Factbook | Moses", "", FACTBOOK_MOSES);
    expect(studyData.snapshotHistory(factbook("bk.#Moses"))?.alreadyShowing?.id).toBe("f2");
    expect(studyData.snapshotHistory(factbook("bk.%Moses_Person"))?.alreadyShowing).toBeNull();
  });

  it("compares a Factbook ID whose % Logos stored encoded", () => {
    addRow(historyPath, "f2s", "Factbook | Sabbath", "", "Factbook|ReportId=ref:bk.%25Sabbath");
    expect(studyData.snapshotHistory(factbook("bk.%Sabbath"))?.alreadyShowing?.id).toBe("f2s");
  });

  it("reports an already-showing guide when no row is added", async () => {
    addRow(historyPath, "g3", "Exegetical Guide", "John 5:14", EXEGETICAL_JN_5_14);
    const target = bibleGuide("Exegetical Guide", "John 5:14");
    const before = studyData.snapshotHistory(target);
    const r = await studyData.waitForHistoryVisit(target, before, FAST);
    expect(r.status === "already_open" && r.visit.id).toBe("g3");
  });

  it("confirms a new guide row of the same template", async () => {
    const target = bibleGuide("Exegetical Guide", "Romans 12:1");
    const before = studyData.snapshotHistory(target);
    setTimeout(() => {
      addRow(historyPath, "g4", "Exegetical Guide", "Romans 12:1", "Guides|Key=BibleReference%7cref%3dbible.66.12.1|TemplateName=ExegeticalGuide");
    }, 50);
    const r = await studyData.waitForHistoryVisit(target, before, { timeoutMs: 3000, intervalMs: 20 });
    expect(r.status === "confirmed" && r.visit).toMatchObject({ id: "g4", title: "Exegetical Guide", kind: "Guides" });
  });

  it("does not count a new guide row of another template", async () => {
    const target = bibleGuide("Passage Guide", "John 5:1");
    const before = studyData.snapshotHistory(target);
    addRow(historyPath, "g5", "Exegetical Guide", "John 5:1", "Guides|Key=BibleReference%7cref%3dbible.64.5.1|TemplateName=ExegeticalGuide");
    expect(await studyData.waitForHistoryVisit(target, before, FAST)).toEqual({ status: "unconfirmed" });
  });

  it("confirms a new Factbook row", async () => {
    const target = factbook("bk.#David");
    const before = studyData.snapshotHistory(target);
    addRow(historyPath, "f3", "Factbook | David", "", "Factbook|ReportId=ref:bk.#David");
    const r = await studyData.waitForHistoryVisit(target, before, FAST);
    expect(r.status === "confirmed" && r.visit.id).toBe("f3");
  });

  it("does not take a late row for another Factbook ID as this visit", async () => {
    // Logos records a nonexistent ID under the previous entry's name, and the
    // row can land while the next call is waiting.
    const target = factbook("bk.@BethlehemOfJudah");
    const before = studyData.snapshotHistory(target);
    addRow(historyPath, "f4", "Factbook | Moses", "", "Factbook|ReportId=ref:bk.#Zzyzxq");
    expect(await studyData.waitForHistoryVisit(target, before, FAST)).toEqual({ status: "unconfirmed" });
    addRow(historyPath, "f5", "Factbook | Bethlehem (of Judah)", "", "Factbook|ReportId=ref:bk.@BethlehemOfJudah");
    const r = await studyData.waitForHistoryVisit(target, before, FAST);
    expect(r.status === "confirmed" && r.visit.id).toBe("f5");
  });

  it("confirms a new search row of the same kind, and only that kind", async () => {
    const all = search("grace");
    const books = search("grace", "BooksSearch");
    const beforeAllSearch = studyData.snapshotHistory(all);
    const beforeBooksSearch = studyData.snapshotHistory(books);
    addRow(historyPath, "s3", "Search", "grace | All", "Search|QueryText=grace|SearchKindName=AllSearch");
    const r = await studyData.waitForHistoryVisit(all, beforeAllSearch, FAST);
    expect(r.status === "confirmed" && r.visit.id).toBe("s3");
    expect(await studyData.waitForHistoryVisit(books, beforeBooksSearch, FAST)).toEqual({ status: "unconfirmed" });
  });
});

describe("history confirmation without history.db", () => {
  let dirs: FixtureDirs;
  let studyData: StudyData;

  beforeAll(async () => {
    dirs = makeFixtureDirs();
    useFixtureDirs(dirs);
    studyData = await import("../src/services/study-data.js");
  });
  afterAll(() => cleanupFixtureDirs(dirs));

  it("cannot snapshot, so confirmation is unavailable", async () => {
    for (const target of [resource("LLS:LEB"), bibleGuide("Passage Guide", "John 5:1"), factbook("bk.#Moses"), search("baptism")]) {
      const before = studyData.snapshotHistory(target);
      expect(before).toBeNull();
      expect(await studyData.waitForHistoryVisit(target, before, FAST)).toEqual({ status: "unavailable" });
    }
  });
});

describe("history confirmation when history.db cannot be read", () => {
  let dirs: FixtureDirs;
  let studyData: StudyData;
  let historyPath: string;

  beforeAll(async () => {
    ({ dirs, historyPath } = historyFixture(
      `INSERT INTO History (Id, Title, Subtitle, LastVisited, Bookmark) VALUES
         ('h1', 'LEB', 'John 5:1', '2026-10-15T06:58:20Z', 'Resource|Id=LLS:LEB|Reference=bible+leb2.64.5.1');`
    ));
    useFixtureDirs(dirs);
    studyData = await import("../src/services/study-data.js");
  });
  afterAll(() => cleanupFixtureDirs(dirs));

  it("snapshots as null, without throwing, when the file is not a database", () => {
    const good = readFileSync(historyPath);
    try {
      writeFileSync(historyPath, "this is not a sqlite database");
      expect(studyData.snapshotHistory(resource("LLS:LEB", "John 5:1"))).toBeNull();
    } finally {
      writeFileSync(historyPath, good);
    }
  });

  it("treats a failed read while polling as 'not yet' and confirms once the file is readable", async () => {
    const target = resource("LLS:LEB", "John 5:2");
    const before = studyData.snapshotHistory(target);
    expect(before).not.toBeNull();
    const good = readFileSync(historyPath);
    writeFileSync(historyPath, "this is not a sqlite database");
    setTimeout(() => {
      writeFileSync(historyPath, good);
      addRow(historyPath, "h2", "LEB", "John 5:2", "Resource|Id=LLS:LEB|Reference=bible+leb2.64.5.2");
    }, 80);
    const r = await studyData.waitForHistoryVisit(target, before, { timeoutMs: 3000, intervalMs: 20 });
    expect(r.status).toBe("confirmed");
  });

  it("reports unconfirmed, not an error, when the file stays unreadable until the deadline", async () => {
    const target = resource("LLS:LEB", "John 5:3");
    const before = studyData.snapshotHistory(target);
    const good = readFileSync(historyPath);
    writeFileSync(historyPath, "this is not a sqlite database");
    try {
      expect(await studyData.waitForHistoryVisit(target, before, FAST)).toEqual({ status: "unconfirmed" });
    } finally {
      writeFileSync(historyPath, good);
    }
  });
});

// Issue #19 (macOS): opening something whose tab is still open, but which is
// not where Logos last arrived, adds no history row.
describe("history confirmation when the location is in the history but Logos is elsewhere", () => {
  let dirs: FixtureDirs;
  let studyData: StudyData;
  let historyPath: string;

  beforeAll(async () => {
    ({ dirs, historyPath } = historyFixture(
      `INSERT INTO History (Id, Title, Subtitle, LastVisited, Bookmark) VALUES
         ('g1', 'Exegetical Guide', 'John 5:14', '2026-10-15T06:50:00Z', '${EXEGETICAL_JN_5_14}'),
         ('r1', 'LEB', 'John 5:1', '2026-10-15T06:55:00Z', 'Resource|Id=LLS:LEB|Reference=bible+leb2.64.5.1'),
         ('r2', 'LEB', 'Acts 2:1', '2026-10-15T06:56:00Z', 'Resource|Id=LLS:LEB|Reference=bible+leb2.65.2.1');`
    ));
    useFixtureDirs(dirs);
    studyData = await import("../src/services/study-data.js");
  });
  afterAll(() => cleanupFixtureDirs(dirs));

  it("says the location was seen before rather than plain 'unconfirmed'", async () => {
    const target = bibleGuide("Exegetical Guide", "John 5:14");
    const before = studyData.snapshotHistory(target);
    expect(before?.alreadyShowing).toBeNull(); // r2 is where Logos last arrived
    const r = await studyData.waitForHistoryVisit(target, before, RECENT);
    expect(r.status === "seen_before" && r.visit.id).toBe("g1");
  });

  it("does not count an old visit, whose tab has probably been closed", async () => {
    // Otherwise a busy Logos that ignored the link would be reported as most
    // likely showing something it last showed months ago.
    const target = bibleGuide("Exegetical Guide", "John 5:14");
    const before = studyData.snapshotHistory(target);
    const weeksLater = { ...FAST, now: Date.parse("2026-11-28T08:00:00Z") };
    expect(await studyData.waitForHistoryVisit(target, before, weeksLater)).toEqual({ status: "unconfirmed" });
    const justInside = { ...FAST, now: Date.parse("2026-10-16T06:49:00Z") }; // g1 was left at 06:50 the day before
    expect((await studyData.waitForHistoryVisit(target, before, justInside)).status).toBe("seen_before");
    const justOutside = { ...FAST, now: Date.parse("2026-10-16T06:51:00Z") };
    expect((await studyData.waitForHistoryVisit(target, before, justOutside)).status).toBe("unconfirmed");
  });

  it("picks the latest earlier visit to that location", async () => {
    addRow(historyPath, "r3", "LEB", "John 5:1", "Resource|Id=LLS:LEB|Reference=bible+leb2.64.5.1");
    addRow(historyPath, "r4", "LEB", "Acts 3:1", "Resource|Id=LLS:LEB|Reference=bible+leb2.65.3.1");
    const target = resource("LLS:LEB", "John 5:1");
    const before = studyData.snapshotHistory(target);
    const r = await studyData.waitForHistoryVisit(target, before, RECENT);
    expect(r.status === "seen_before" && r.visit.id).toBe("r3");
  });

  it("stays 'unconfirmed' for a location Logos has never recorded", async () => {
    const target = bibleGuide("Exegetical Guide", "John 6:1");
    const before = studyData.snapshotHistory(target);
    expect(await studyData.waitForHistoryVisit(target, before, FAST)).toEqual({ status: "unconfirmed" });
  });

  it("still confirms when Logos does write a new row", async () => {
    const target = bibleGuide("Exegetical Guide", "John 5:14");
    const before = studyData.snapshotHistory(target);
    setTimeout(() => addRow(historyPath, "g2", "Exegetical Guide", "John 5:14", EXEGETICAL_JN_5_14), 50);
    const r = await studyData.waitForHistoryVisit(target, before, { timeoutMs: 3000, intervalMs: 20 });
    expect(r.status === "confirmed" && r.visit.id).toBe("g2");
  });
});

describe("confirmWithResend", () => {
  let dirs: FixtureDirs;
  let studyData: StudyData;
  let historyPath: string;
  const QUICK = { timeoutMs: 60, retryTimeoutMs: 3000, intervalMs: 10, now: THAT_MORNING };

  beforeAll(async () => {
    ({ dirs, historyPath } = historyFixture(
      `INSERT INTO History (Id, Title, Subtitle, LastVisited, Bookmark) VALUES
         ('r1', 'LEB', 'John 5:1', '2026-10-15T06:55:00Z', 'Resource|Id=LLS:LEB|Reference=bible+leb2.64.5.1');`
    ));
    useFixtureDirs(dirs);
    studyData = await import("../src/services/study-data.js");
  });
  afterAll(() => cleanupFixtureDirs(dirs));

  it("sends the link once more when the first wait is not confirmed, and confirms the second", async () => {
    // The first send opens an empty guide tab; the second fills it in.
    const target = bibleGuide("Passage Guide", "John 5:1");
    const before = studyData.snapshotHistory(target);
    let resends = 0;
    const r = await studyData.confirmWithResend(target, before, async () => {
      resends += 1;
      addRow(historyPath, "p1", "Passage Guide", "John 5:1", "Guides|Key=BibleReference%7cref%3dbible.64.5.1|TemplateName=PassageGuide");
      return true;
    }, QUICK);
    expect(resends).toBe(1);
    expect(r.status === "confirmed" && r.visit.id).toBe("p1");
  });

  it("does not resend once Logos has confirmed or was already there", async () => {
    let resends = 0;
    const resend = async () => { resends += 1; return true; };
    const shown = bibleGuide("Passage Guide", "John 5:1"); // p1 is now the newest row
    const r = await studyData.confirmWithResend(shown, studyData.snapshotHistory(shown), resend, QUICK);
    expect(r.status).toBe("already_open");
    expect(resends).toBe(0);
  });

  it("keeps the first outcome when resending is off or fails", async () => {
    const target = resource("LLS:LEB", "John 5:1"); // r1: seen before, not where Logos is
    const before = studyData.snapshotHistory(target);
    const fast = { ...QUICK, retryTimeoutMs: 60 };
    expect((await studyData.confirmWithResend(target, before, null, fast)).status).toBe("seen_before");
    expect((await studyData.confirmWithResend(target, before, async () => false, fast)).status).toBe("seen_before");
    expect((await studyData.confirmWithResend(target, before, async () => { throw new Error("no open"); }, fast)).status).toBe("seen_before");
  });

  it("reports unavailable without resending when there is no history store to check", async () => {
    let resends = 0;
    const r = await studyData.confirmWithResend(resource("LLS:LEB"), null, async () => { resends += 1; return true; }, QUICK);
    expect(r).toEqual({ status: "unavailable" });
    expect(resends).toBe(0);
  });
});

describe("history confirmation and Unicode forms", () => {
  let dirs: FixtureDirs;
  let studyData: StudyData;

  beforeAll(async () => {
    // The stored lemma is decomposed (NFD); the request arrives composed (NFC).
    const stored = "lemma.lbs.el.ἀγάπη".normalize("NFD");
    ({ dirs } = historyFixture(
      `INSERT INTO History (Id, Title, Subtitle, LastVisited, Bookmark) VALUES
         ('w1', 'Bible Word Study', 'ἀγάπη', '2026-10-15T06:55:00Z', 'Guides|Key=${encodeURIComponent(`Word|lemma=${stored}`)}|TemplateName=BibleWordStudy');`
    ));
    useFixtureDirs(dirs);
    studyData = await import("../src/services/study-data.js");
  });
  afterAll(() => cleanupFixtureDirs(dirs));

  it("recognises the word study Logos is already showing whichever form the word is stored in", () => {
    const target: HistoryTarget = { kind: "guide", guideTitle: "Bible Word Study", lemma: "lemma.lbs.el.ἀγάπη".normalize("NFC") };
    expect(studyData.snapshotHistory(target)?.alreadyShowing?.id).toBe("w1");
  });
});
