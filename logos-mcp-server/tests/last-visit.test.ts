import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { join } from "path";
import { makeFixtureDirs, createDb, useFixtureDirs, cleanupFixtureDirs, type FixtureDirs } from "./helpers/fixtures.js";
import { HISTORY_SCHEMA } from "./helpers/schemas.js";
import { lastOpenedLine } from "../src/services/panel-text-windows.js";

type StudyData = typeof import("../src/services/study-data.js");

// Rows inserted in arrival order; Logos bumps LastVisited on the row it
// leaves, so the newest arrival is the highest rowid, not the latest date.
describe("lastVisitOfResources", () => {
  let dirs: FixtureDirs;
  let studyData: StudyData;

  beforeAll(async () => {
    dirs = makeFixtureDirs();
    createDb(
      join(dirs.catalogDir, "HistoryManager", "history.db"),
      `${HISTORY_SCHEMA}
       INSERT INTO History (Id, Title, Subtitle, LastVisited, Bookmark) VALUES
         ('a', 'RSVCE', 'Revelation 12:1', '2026-12-09T20:00:00Z', 'Resource|Id=LLS:1.0.41|Reference=bible+rsvce.87.12.1'),
         ('b', 'RSVCE2', 'John 1:1', '2026-12-09T20:05:00Z', 'Resource|Id=LLS:1.0.412|Reference=bible.64.1.1'),
         ('c', 'Passage Guide', 'Revelation 13:1', '2026-12-09T20:06:00Z', 'Guides|Key=BibleReference%7cref%3dbible.87.13.1|TemplateName=PassageGuide'),
         ('d', 'RSVCE', 'Revelation 13:1', '2026-12-09T19:00:00Z', 'Resource|Id=LLS:1.0.41|Reference=bible+rsvce.87.13.1'),
         ('e', 'RSVCE', 'Revelation 14:1', '2026-12-09T21:00:00Z', 'Resource|Id=LLS:1.0.41|Reference=bible+rsvce.87.14.1');
       UPDATE History SET IsDeleted = 1 WHERE Id = 'e';`
    );
    useFixtureDirs(dirs);
    studyData = await import("../src/services/study-data.js");
  });
  afterAll(() => cleanupFixtureDirs(dirs));

  it("returns the newest arrival in the resource, by insertion order", () => {
    expect(studyData.lastVisitOfResources(["LLS:1.0.41"])?.subtitle).toBe("Revelation 13:1");
  });

  it("matches the ID exactly, not as a prefix", () => {
    expect(studyData.lastVisitOfResources(["LLS:1.0.412"])?.subtitle).toBe("John 1:1");
    expect(studyData.lastVisitOfResources(["LLS:1.0.4"])).toBeNull();
  });

  it("takes the newest across several IDs that share a title", () => {
    expect(studyData.lastVisitOfResources(["LLS:1.0.412", "LLS:1.0.41"])?.subtitle).toBe("Revelation 13:1");
  });

  it("returns null for no IDs", () => {
    expect(studyData.lastVisitOfResources([])).toBeNull();
  });
});

describe("lastOpenedLine", () => {
  it("states the place and that the panel may have moved", () => {
    expect(lastOpenedLine({ subtitle: "Revelation 13:1" })).toBe(
      "Last opened at: Revelation 13:1 (from Logos's history; the panel may have scrolled since)"
    );
  });

  it("falls back to the reference, and says nothing without a place", () => {
    expect(lastOpenedLine({ subtitle: null, reference: "John 1:1" })).toContain("John 1:1");
    expect(lastOpenedLine({ subtitle: null, reference: null })).toBeNull();
    expect(lastOpenedLine(null)).toBeNull();
  });
});
