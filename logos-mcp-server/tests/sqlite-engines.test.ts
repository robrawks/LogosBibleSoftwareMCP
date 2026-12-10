import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { mkdtempSync, rmSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import Database from "better-sqlite3";
import { openReadOnlyWith, sqliteEngineStatus, type SqliteEngine } from "../src/services/sqlite.js";
import { envSetting } from "../src/config.js";

// Both engines must hand the readers the same thing. node:sqlite exists from
// Node 22.5; on an older Node its half of the suite is skipped.
const status = sqliteEngineStatus();
const engines = (Object.keys(status) as SqliteEngine[]).map((engine) => ({ engine, missing: status[engine] }));

let dir: string;
let dbPath: string;
let walPath: string;

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "logos-sqlite-engines-"));
  dbPath = join(dir, "sample.db");
  const db = new Database(dbPath);
  db.exec(`
    CREATE TABLE Items (Id INTEGER PRIMARY KEY, Title TEXT, Score REAL, Big INTEGER, Data BLOB, Missing TEXT);
    INSERT INTO Items VALUES (1, 'Ἀρνίον', 4.5, 9007199254740993, x'00FF10', NULL);
    INSERT INTO Items VALUES (2, 'lamb', 3, 42, NULL, NULL);
    INSERT INTO Items VALUES (3, 'ÉMILE', 0, 0, x'', NULL);
  `);
  db.close();

  // Logos keeps its databases in WAL mode.
  walPath = join(dir, "wal.db");
  const wal = new Database(walPath);
  wal.pragma("journal_mode = WAL");
  wal.exec("CREATE TABLE History (Id TEXT PRIMARY KEY, Title TEXT); INSERT INTO History VALUES ('a', 'ESV');");
  wal.close();
});

afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe.each(engines)("$engine", ({ engine, missing }) => {
  const run = missing === null ? it : it.skip;

  run("returns rows as plain objects with the same value types", () => {
    const db = openReadOnlyWith(engine, dbPath);
    try {
      const rows = db.prepare("SELECT * FROM Items ORDER BY Id").all() as Array<Record<string, unknown>>;
      expect(rows).toHaveLength(3);
      expect(Object.getPrototypeOf(rows[0])).toBe(Object.prototype);
      expect(rows[1]).toEqual({ Id: 2, Title: "lamb", Score: 3, Big: 42, Data: null, Missing: null });
      expect(rows[0].Title).toBe("Ἀρνίον");
      expect(rows[0].Score).toBe(4.5);
      expect(typeof rows[0].Id).toBe("number");
    } finally {
      db.close();
    }
  });

  run("reads an integer above 2^53 as a number instead of failing", () => {
    const db = openReadOnlyWith(engine, dbPath);
    try {
      const row = db.prepare("SELECT Big FROM Items WHERE Id = 1").get() as { Big: unknown };
      expect(typeof row.Big).toBe("number");
      expect(row.Big).toBe(Number(9007199254740993n));
    } finally {
      db.close();
    }
  });

  run("returns a BLOB as a Buffer", () => {
    const db = openReadOnlyWith(engine, dbPath);
    try {
      const row = db.prepare("SELECT Data FROM Items WHERE Id = 1").get() as { Data: unknown };
      expect(Buffer.isBuffer(row.Data)).toBe(true);
      expect([...(row.Data as Buffer)]).toEqual([0x00, 0xff, 0x10]);
    } finally {
      db.close();
    }
  });

  run("binds parameters and returns undefined for no row", () => {
    const db = openReadOnlyWith(engine, dbPath);
    try {
      expect(db.prepare("SELECT Title FROM Items WHERE Id = ? AND Title = ?").get(2, "lamb")).toEqual({ Title: "lamb" });
      expect(db.prepare("SELECT Title FROM Items WHERE Id = ?").get(99)).toBeUndefined();
      expect(db.prepare("SELECT Id FROM Items WHERE Score >= ? ORDER BY Id LIMIT ?").all(3, 5)).toEqual([{ Id: 1 }, { Id: 2 }]);
    } finally {
      db.close();
    }
  });

  run("registers a SQL function for the connection", () => {
    const db = openReadOnlyWith(engine, dbPath);
    try {
      db.function("fold_case", { deterministic: true }, (s: unknown) => (typeof s === "string" ? s.toLowerCase() : null));
      expect(db.prepare("SELECT Id FROM Items WHERE fold_case(Title) = ?").all("émile")).toEqual([{ Id: 3 }]);
    } finally {
      db.close();
    }
  });

  run("opens a WAL-mode database", () => {
    const db = openReadOnlyWith(engine, walPath);
    try {
      expect(db.prepare("SELECT Title FROM History").all()).toEqual([{ Title: "ESV" }]);
    } finally {
      db.close();
    }
  });

  run("cannot write", () => {
    const db = openReadOnlyWith(engine, dbPath);
    try {
      expect(() => db.prepare("DELETE FROM Items RETURNING Id").all()).toThrow(/readonly/i);
      expect(db.prepare("SELECT count(*) AS n FROM Items").get()).toEqual({ n: 3 });
    } finally {
      db.close();
    }
  });

  run("fails on a missing file without creating it", () => {
    const missingPath = join(dir, `absent-${engine.replace(":", "-")}.db`);
    expect(() => openReadOnlyWith(engine, missingPath)).toThrow();
    expect(() => new Database(missingPath, { fileMustExist: true })).toThrow();
  });
});

describe("envSetting", () => {
  it("returns a real value, trimmed", () => {
    expect(envSetting("X", { X: " C:\\Logos\\Data " })).toBe("C:\\Logos\\Data");
  });

  it("treats a missing, blank or unfilled option as not set", () => {
    expect(envSetting("X", {})).toBeUndefined();
    expect(envSetting("X", { X: "" })).toBeUndefined();
    expect(envSetting("X", { X: "   " })).toBeUndefined();
    expect(envSetting("X", { X: "${user_config.logos_data_dir}" })).toBeUndefined();
  });

  it("keeps a value that merely contains a placeholder-like part", () => {
    expect(envSetting("X", { X: "C:\\data\\${profile}" })).toBe("C:\\data\\${profile}");
  });
});
