import { homedir } from "os";
import { join, dirname } from "path";
import { existsSync, readdirSync, statSync } from "fs";
import { fileURLToPath } from "url";

// Load .env for development (Node 20.12+; real env vars take precedence).
// MCP clients launch the server from an arbitrary cwd, so try the working
// directory, then the package root, then the repo root (where the README
// documents .env). First file found wins.
const PACKAGE_ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
for (const envPath of [
  join(process.cwd(), ".env"),
  join(PACKAGE_ROOT, ".env"),
  join(PACKAGE_ROOT, "..", ".env"),
]) {
  try {
    process.loadEnvFile(envPath);
    break;
  } catch {
    // File absent or Node predates loadEnvFile — keep trying; env may
    // legitimately come from the MCP client config instead.
  }
}

/**
 * A setting from the environment, or undefined when it is not really set. A
 * desktop extension passes every option through, so one the user left blank
 * arrives as an empty string or as its unfilled placeholder
 * ("${user_config.logos_data_dir}"); neither is a value.
 *
 * @param name - Environment variable name.
 * @param env - The environment to read; defaults to the process's.
 * @returns The trimmed value, or undefined.
 */
export function envSetting(name: string, env: NodeJS.ProcessEnv = process.env): string | undefined {
  const value = (env[name] ?? "").trim();
  if (value === "" || /^\$\{[^}]*\}$/.test(value)) return undefined;
  return value;
}

// ─── Logos Data Paths ────────────────────────────────────────────────────────

const IS_WINDOWS = process.platform === "win32";

// Verbum (the Catholic edition of Logos) ships the same engine and data
// layout under its own root directory. Prefer Logos when installed, else
// fall back to Verbum; a missing root falls through to the Logos default
// so error messages keep pointing at the expected location.
function detectLogosRoot(): string {
  const candidates = IS_WINDOWS
    ? ["Logos", "Verbum"].map((app) =>
        join(
          process.env.LOCALAPPDATA ?? join(homedir(), "AppData", "Local"),
          app
        )
      )
    : ["Logos4", "Verbum"].map((app) =>
        join(homedir(), "Library", "Application Support", app)
      );
  return candidates.find((p) => existsSync(p)) ?? candidates[0];
}

const LOGOS_ROOT = detectLogosRoot();
const FALLBACK_PROFILE_ID = "a3wo155q.w14";

interface ProfileDir {
  name: string;
  mtimeMs: number;
}

function listProfiles(parent: string, suffix?: string): ProfileDir[] {
  try {
    return readdirSync(parent, { withFileTypes: true })
      .filter(
        (d) =>
          d.isDirectory() && (suffix === undefined || d.name.endsWith(suffix))
      )
      .map((d) => {
        const fullPath = join(parent, d.name);
        let mtimeMs = 0;
        try {
          mtimeMs = statSync(fullPath).mtimeMs;
        } catch {
          // Ignore stat failures and keep deterministic ordering.
        }
        return { name: d.name, mtimeMs };
      })
      .sort((a, b) => b.mtimeMs - a.mtimeMs);
  } catch {
    return [];
  }
}

// A Data/<id> dir is only useful if it actually contains the library catalog.
function hasCatalogMarker(profileName: string): boolean {
  try {
    return existsSync(
      join(LOGOS_ROOT, "Data", profileName, "LibraryCatalog", "catalog.db")
    );
  } catch {
    return false;
  }
}

function detectProfileId(): string {
  let documents = listProfiles(join(LOGOS_ROOT, "Documents"), ".w14");
  let data = listProfiles(join(LOGOS_ROOT, "Data"), ".w14");

  // Windows installs may not use the ".w14" suffix — when no matching dirs
  // exist at all, relax the filter to any directory.
  if (documents.length === 0 && data.length === 0) {
    documents = listProfiles(join(LOGOS_ROOT, "Documents"));
    data = listProfiles(join(LOGOS_ROOT, "Data"));
  }

  if (documents.length === 0 && data.length === 0) {
    return FALLBACK_PROFILE_ID;
  }

  // 1) Prefer a Data/<id> dir that actually contains LibraryCatalog/catalog.db
  const withMarker = data.filter((p) => hasCatalogMarker(p.name));
  if (withMarker.length > 0) {
    return withMarker[0].name;
  }

  // 2) Paired Documents/Data dirs
  const dataByName = new Set(data.map((p) => p.name));
  const paired = documents.filter((p) => dataByName.has(p.name));
  if (paired.length > 0) {
    return paired[0].name;
  }

  // 3) Newest-mtime dir
  return documents[0]?.name ?? data[0]?.name ?? FALLBACK_PROFILE_ID;
}

const PROFILE_ID = detectProfileId();

const LOGOS_BASE = join(LOGOS_ROOT, "Documents", PROFILE_ID);

export const LOGOS_DATA_DIR =
  envSetting("LOGOS_DATA_DIR") ?? LOGOS_BASE;

// Catalog DB lives under Data/ (not Documents/)
const LOGOS_CATALOG_BASE = join(LOGOS_ROOT, "Data", PROFILE_ID);

export const LOGOS_CATALOG_DIR =
  envSetting("LOGOS_CATALOG_DIR") ?? LOGOS_CATALOG_BASE;

export const DB_PATHS = {
  visualMarkup: join(LOGOS_DATA_DIR, "VisualMarkup", "visualmarkup.db"),
  favorites: join(LOGOS_DATA_DIR, "FavoritesManager", "favorites.db"),
  workflows: join(LOGOS_DATA_DIR, "Workflows", "Workflows.db"),
  readingLists: join(LOGOS_DATA_DIR, "ReadingLists", "ReadingLists.db"),
  shortcuts: join(LOGOS_DATA_DIR, "ShortcutsManager", "shortcuts.db"),
  guides: join(LOGOS_DATA_DIR, "Guides", "guides.db"),
  notes: join(LOGOS_DATA_DIR, "NotesToolManager", "notestool.db"),
  clippings: join(LOGOS_DATA_DIR, "Documents", "Clippings", "Clippings.db"),
  passageLists: join(LOGOS_DATA_DIR, "Documents", "PassageList", "PassageList.db"),
  sermons: join(LOGOS_DATA_DIR, "Documents", "Sermon", "Sermon.db"),
  readingPlans: join(LOGOS_DATA_DIR, "Documents", "ReadingPlan", "ReadingPlan.db"),
  catalog: join(LOGOS_CATALOG_DIR, "LibraryCatalog", "catalog.db"),
  // Name -> knowledge-base ID lookup (~110 MB; queries touch only small tables).
  autoComplete: join(LOGOS_CATALOG_DIR, "AutoComplete", "AutoComplete.db"),
  readingProgress: join(LOGOS_CATALOG_DIR, "ReadingProgressManager", "readingprogressmanager.db"),
  history: join(LOGOS_CATALOG_DIR, "HistoryManager", "history.db"),
} as const;

// DB_PATHS entries that only some Logos versions (or a Logos that has run at
// least once) have. diagnose reports them as not present instead of failing;
// their tools fall back or answer "not available". visualMarkup is absent on
// Logos 54 (highlights moved to notestool.db); AutoComplete.db is built on
// first run.
export const OPTIONAL_DB_NAMES: ReadonlySet<string> = new Set(["visualMarkup", "autoComplete", "readingPlans", "readingLists", "readingProgress", "history", "passageLists", "sermons"]);

// ─── Biblia API ──────────────────────────────────────────────────────────────

export const BIBLIA_API_KEY = envSetting("BIBLIA_API_KEY") ?? "";
export const BIBLIA_API_BASE = "https://api.biblia.com/v1/bible";
// Default Bible for the Biblia-backed text tools. Override with
// LOGOS_DEFAULT_BIBLE (e.g. RVR60, KJV); see get_available_bibles.
export const DEFAULT_BIBLE = (envSetting("LOGOS_DEFAULT_BIBLE") ?? "LEB").toUpperCase();

// ─── Screenshot Capture ─────────────────────────────────────────────────────

// Private per-user cache dir (not world-writable /tmp) so a local attacker
// can't pre-plant a malicious binary or symlink at a predictable path.
export const HELPER_CACHE_DIR = IS_WINDOWS
  ? join(
      process.env.LOCALAPPDATA ?? join(homedir(), "AppData", "Local"),
      "logos-mcp",
      "cache"
    )
  : join(homedir(), "Library", "Caches", "logos-mcp");
export const WINDOW_HELPER_BIN = join(HELPER_CACHE_DIR, "logos-window-helper");
export const WINDOW_HELPER_SRC = join(HELPER_CACHE_DIR, "logos-window-helper.m");
export const WINDOWS_CAPTURE_HELPER = join(HELPER_CACHE_DIR, "capture-logos-window.ps1");
export const DISPATCH_HELPER = join(HELPER_CACHE_DIR, "dispatch-logos-url.ps1");
export const SCREENSHOT_TEMP_DIR = HELPER_CACHE_DIR;
export const DEFAULT_CAPTURE_WAIT_MS = 4000;
export const MAX_CAPTURE_WAIT_MS = 15000;

// ─── Behavior Toggles ────────────────────────────────────────────────────────

// Windows only: Logos/Verbum brings itself to the foreground on every URL
// dispatch. By default the server hands focus back to the window the user
// was working in; set LOGOS_RESTORE_FOCUS=false to keep the stock behavior
// where Logos stays in the foreground.
export const RESTORE_FOCUS = !["false", "0", "no", "off"].includes(
  (process.env.LOGOS_RESTORE_FOCUS ?? "true").trim().toLowerCase()
);

// ─── Server Info ─────────────────────────────────────────────────────────────

export const SERVER_NAME = "logos-bible";
export const SERVER_VERSION = "1.2.0";
