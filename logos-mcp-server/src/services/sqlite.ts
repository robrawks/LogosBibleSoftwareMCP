import { createRequire } from "module";

// The server reads Logos's SQLite files through one of two engines:
//
// - better-sqlite3, a compiled add-on. It is what the server has always used,
//   and it is still preferred when it is installed and loads.
// - node:sqlite, built into Node 22.5 and later. It needs nothing installed,
//   so the server can be shipped as a single JavaScript file (the desktop
//   extension) and still open databases. It is also the fallback when the
//   add-on is missing or was built for another Node version.
//
// Everything is opened read-only. Callers see the same small interface and
// the same row shapes whichever engine is in use.

/** A prepared statement: the two calls the readers use. */
export interface SqliteStatement {
  /** All rows, as plain objects keyed by column name. */
  all(...params: unknown[]): unknown[];
  /** The first row, or undefined when there is none. */
  get(...params: unknown[]): unknown;
}

/** An open read-only database. */
export interface SqliteDb {
  prepare(sql: string): SqliteStatement;
  /** Registers a SQL function on this connection only; nothing is written. */
  function(name: string, options: { deterministic?: boolean }, fn: (...args: unknown[]) => unknown): void;
  close(): void;
}

export type SqliteEngine = "better-sqlite3" | "node:sqlite";

type Opener = (path: string) => SqliteDb;

// Named so a bundler does not mistake it for a static require to follow.
const nodeRequire = createRequire(import.meta.url);

const BUSY_TIMEOUT_MS = 5000;

function loadBetterSqlite3(): Opener {
  const Database = nodeRequire("better-sqlite3") as new (path: string, options?: object) => SqliteDb;
  // The compiled binding loads on first use, not on require: open something
  // now so a missing or mismatched binary is found here, not on a real query.
  new Database(":memory:").close();
  return (path) => new Database(path, { readonly: true, fileMustExist: true, timeout: BUSY_TIMEOUT_MS });
}

interface NodeStatement {
  all(...params: unknown[]): Record<string, unknown>[];
  get(...params: unknown[]): Record<string, unknown> | undefined;
  setReadBigInts(enabled: boolean): void;
}
interface NodeDatabase {
  prepare(sql: string): NodeStatement;
  function(name: string, options: object, fn: (...args: unknown[]) => unknown): void;
  close(): void;
}

// node:sqlite hands back rows without a prototype, BLOBs as Uint8Array and,
// read as plain numbers, throws on an integer above 2^53. Rows are rebuilt as
// better-sqlite3 returns them: ordinary objects, Buffers, and every integer a
// JavaScript number (a very large one loses precision, as it always has).
function plainRow(row: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(row)) {
    const value = row[key];
    if (typeof value === "bigint") out[key] = Number(value);
    else if (value instanceof Uint8Array && !Buffer.isBuffer(value)) {
      out[key] = Buffer.from(value.buffer, value.byteOffset, value.byteLength);
    } else out[key] = value;
  }
  return out;
}

function loadNodeSqlite(): Opener {
  // Loading the module prints an "experimental feature" warning on Node 22
  // and 24. It would land in the MCP client's log on every start and read as
  // a fault, so that one warning is dropped; any other passes through.
  const emitWarning = process.emitWarning;
  process.emitWarning = ((warning: string | Error, ...rest: unknown[]) => {
    const text = typeof warning === "string" ? warning : warning.message;
    if (/SQLite is an experimental feature/i.test(text)) return;
    (emitWarning as (...args: unknown[]) => void).call(process, warning, ...rest);
  }) as typeof process.emitWarning;
  let DatabaseSync: new (path: string, options?: object) => NodeDatabase;
  try {
    ({ DatabaseSync } = nodeRequire("node:sqlite"));
  } finally {
    process.emitWarning = emitWarning;
  }
  return (path) => {
    const db = new DatabaseSync(path, { readOnly: true, timeout: BUSY_TIMEOUT_MS });
    return {
      prepare(sql) {
        const stmt = db.prepare(sql);
        stmt.setReadBigInts(true);
        return {
          all: (...params) => stmt.all(...params).map(plainRow),
          get: (...params) => {
            const row = stmt.get(...params);
            return row === undefined ? undefined : plainRow(row);
          },
        };
      },
      function(name, options, fn) {
        db.function(name, options, fn);
      },
      close() {
        db.close();
      },
    };
  };
}

const LOADERS: Record<SqliteEngine, () => Opener> = {
  "better-sqlite3": loadBetterSqlite3,
  "node:sqlite": loadNodeSqlite,
};

const openers = new Map<SqliteEngine, Opener>();

function openerFor(engine: SqliteEngine): Opener {
  let opener = openers.get(engine);
  if (!opener) {
    opener = LOADERS[engine]();
    openers.set(engine, opener);
  }
  return opener;
}

function firstLine(e: unknown): string {
  return (e instanceof Error ? e.message : String(e)).split("\n")[0];
}

// LOGOS_SQLITE_ENGINE=node (or node:sqlite) or =better-sqlite3 forces one
// engine; anything else leaves the default order.
function engineOrder(): SqliteEngine[] {
  const forced = (process.env.LOGOS_SQLITE_ENGINE ?? "").trim().toLowerCase();
  if (forced === "node" || forced === "node:sqlite") return ["node:sqlite"];
  if (forced === "better-sqlite3") return ["better-sqlite3"];
  return ["better-sqlite3", "node:sqlite"];
}

let chosen: SqliteEngine | null = null;

/**
 * The engine the server reads databases with, decided on first use: the
 * first of better-sqlite3 and node:sqlite that loads (or the one named by
 * LOGOS_SQLITE_ENGINE).
 *
 * @returns The engine name.
 * @throws When no engine can be loaded; the message gives each one's reason.
 */
export function sqliteEngine(): SqliteEngine {
  if (chosen) return chosen;
  const failures: string[] = [];
  for (const engine of engineOrder()) {
    try {
      openerFor(engine);
      chosen = engine;
      return engine;
    } catch (e) {
      failures.push(`${engine}: ${firstLine(e)}`);
    }
  }
  throw new Error(
    `No SQLite engine could be loaded (${failures.join("; ")}). ` +
      "Use Node 22.13 or later, which has SQLite built in, or run `npm rebuild better-sqlite3`."
  );
}

/**
 * Opens a database file read-only with a given engine.
 *
 * @param engine - Which engine to use.
 * @param path - Absolute path to the SQLite file.
 * @returns The open database; the caller must close it.
 * @throws When the engine cannot be loaded or the file cannot be opened.
 */
export function openReadOnlyWith(engine: SqliteEngine, path: string): SqliteDb {
  return openerFor(engine)(path);
}

/**
 * Opens a database file read-only with the server's engine.
 *
 * @param path - Absolute path to the SQLite file.
 * @returns The open database; the caller must close it.
 * @throws When no engine is available or the file cannot be opened.
 */
export function openReadOnly(path: string): SqliteDb {
  return openReadOnlyWith(sqliteEngine(), path);
}

/**
 * Which engines load on this machine, for diagnostics and tests.
 *
 * @returns Each engine with `null` when it loads, or the reason it does not.
 */
export function sqliteEngineStatus(): Record<SqliteEngine, string | null> {
  const status = {} as Record<SqliteEngine, string | null>;
  for (const engine of Object.keys(LOADERS) as SqliteEngine[]) {
    try {
      openerFor(engine);
      status[engine] = null;
    } catch (e) {
      status[engine] = firstLine(e);
    }
  }
  return status;
}
