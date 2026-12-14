# Logos Bible Software MCP Server + Socratic Bible Study Agent

A [Model Context Protocol (MCP)](https://modelcontextprotocol.io/) server that connects the Claude desktop app and [Claude Code](https://docs.anthropic.com/en/docs/claude-code) to [Logos Bible Software](https://www.logos.com/), plus a custom Socratic Bible study agent that uses these tools for guided theological dialogue.

## What This Does

- **33 MCP tools** that let Claude read Bible text, search Scripture, navigate Logos, access your notes/highlights/favorites/clippings, check reading plans and per-book progress, browse your reading history and passage lists, read your Sermon Builder sermons, explore word studies and factbook entries, search your library catalog, find which of your books cover a passage, open commentaries and lexicons, run cross-resource searches, capture Logos panels for vision reading, read the text of open books (macOS and Windows), check what Logos is showing, and diagnose environment issues
- **A Socratic Bible Study agent** that guides you through Scripture using questions (not lectures), welcoming any denominational background, with four questioning layers: Observation, Interpretation, Correlation, and Application
- **A QA Tool Tester agent** that systematically exercises all tools and produces a pass/fail/skip report

## Installation

There are two ways to install the server. Pick one:

- **[Option 1: the Claude desktop extension](#option-1-claude-desktop-extension-easiest)**, if you use the Claude desktop app. One file to install; no Node.js, terminal or configuration files.
- **[Option 2: from source](#option-2-from-source-claude-code-and-developers)**, for Claude Code run from a terminal, for other MCP clients, or to work on the code.

### Option 1: Claude desktop extension (easiest)

The extension works in both of the Claude app's tabs, Claude and Code. Claude Code run from a terminal does not load desktop extensions; for that, use Option 2.

1. Download `logos-bible-<version>.mcpb` from the [latest release](https://github.com/robrawks/LogosBibleSoftwareMCP/releases/latest).
2. In Claude, open Settings, then Desktop app, then Extensions, and open Advanced settings. Drag the file onto that page, or choose "Install Extension…" and pick it.
3. Claude shows a strongly worded warning (see below). Confirm to install the extension.
4. Optionally paste a free Biblia API key from [bibliaapi.com](https://bibliaapi.com/) into the extension's settings. Only the tools that read and search Bible text need it; your library, notes and highlights work without it. Leave the two folder settings empty.
5. Ask Claude something like "use the Logos tools to list my notes on Romans 8".

**About the warning.** Before installing, Claude says: "Installing will grant this extension access to everything on your computer. Any developer information shown has not been verified by Anthropic. Ensure you trust the source of this extension before installation." Claude shows this for every extension installed from a file. An extension is a program that runs on your computer with your own permissions, the same as any program you install, and the extension format has no way to ask for less. Anthropic has not reviewed this one. What it does with that access:

- reads Logos's own data files, and never changes them;
- opens passages, guides and searches in Logos, and takes a picture of the Logos window when asked for a screenshot;
- sends Bible text lookups and searches to the Biblia web service, with your API key. Nothing from your notes, highlights or library is sent anywhere;
- keeps a few small helper scripts in its own cache folder.

The source code is in this repository, and the extension is built from it with `npm run extension`.

Each tool starts out set to ask for permission before it runs. Allowing a tool when Claude asks lasts only for that conversation; to stop the questions for good, change the tool's permission in Settings, then Plugins, under this extension. All of them only read your Logos data or open things in Logos; none changes or deletes anything.

Logos or Verbum must be installed on the same computer (macOS or Windows). The extension brings all the tools, and the Socratic Bible Study with them: ask Claude to lead you through a passage (see [Using the Socratic Bible Study](#using-the-socratic-bible-study-agent)). To update, download the newer file and install it the same way.

Tested in the Claude desktop app on Windows 11 with Verbum 55. Installing a newer file over an older one kept the settings, including the API key. The extension runs on the Node.js built into the Claude app and reads Logos's databases with Node's built-in SQLite, so it contains no compiled code.

### Option 2: From source (Claude Code and developers)

This is the recommended path for Claude Code run from a terminal, which does not load desktop extensions. Inside the Claude desktop app you do not need it: the extension from Option 1 works in both of the app's tabs, Claude and Code. This path is also for other MCP clients and for working on the code. It builds the server from this repository and connects it to your client.

#### Prerequisites

| Requirement | Details |
|-------------|---------|
| **macOS or Windows** | macOS uses the `open` command and AppleScript; Windows uses the registered `logos4:` protocol handler and `tasklist` |
| **Logos Bible Software** | macOS: `/Applications/Logos.app` (tested with v48); Windows: standard install under `%LOCALAPPDATA%Logos` (tested with v54). Verbum (the Catholic edition) is also supported (tested with v55 on Windows): it registers the same URL protocols and uses the same data layout under its own directory |
| **Node.js** | v20+ (better-sqlite3 12 no longer supports Node 18). On v22.13 or later the server can also read Logos's databases with Node's built-in SQLite, so it keeps working when the `better-sqlite3` add-on cannot be installed or built |
| **Claude Code** | Anthropic's CLI tool ([install guide](https://docs.anthropic.com/en/docs/claude-code)) |
| **Biblia API Key** | Free key from [bibliaapi.com](https://bibliaapi.com/) |
| **Xcode Command Line Tools** | macOS only: `clang` is required to compile the window-capture helper used by `capture_panel_screenshot` (install: `xcode-select --install`) |
| **macOS permissions** | Screen Recording permission for your terminal app (System Settings → Privacy & Security → Screen Recording) is required for screenshots; Automation/Accessibility permission is prompted on first AppleScript use (detecting whether Logos is running) |

#### Setup

**1. Clone the repo**

```bash
git clone https://github.com/robrawks/LogosBibleSoftwareMCP.git
cd LogosBibleSoftwareMCP
```

**2. Install dependencies and build**

```bash
cd logos-mcp-server
npm install
npm run build
cd ..
```

**3. Get a Biblia API key**

1. Go to [bibliaapi.com](https://bibliaapi.com/)
2. Sign up for a free account
3. Copy your API key

**4. Create `.mcp.json` in the project root**

```json
{
  "mcpServers": {
    "logos": {
      "command": "node",
      "args": ["logos-mcp-server/dist/index.js"],
      "env": {
        "BIBLIA_API_KEY": "your_api_key_here"
      }
    }
  }
}
```

**5. Create `.env` in the project root (optional, for development)**

```
BIBLIA_API_KEY=your_api_key_here
```

**6. Verify it works**

```bash
claude
```

Once Claude Code starts, type `/mcp` to check that the "logos" server appears with 33 tools.

#### Using the source build with the Claude desktop app or other MCP clients

For the Claude desktop app, the extension (Option 1) is easier. To run your own build there instead, or in another MCP client, add the server to the client's configuration. In the Claude app that is `claude_desktop_config.json` (macOS: `~/Library/Application Support/Claude/claude_desktop_config.json`):

```json
{
  "mcpServers": {
    "logos": {
      "command": "node",
      "args": ["/Users/you/LogosBibleSoftwareMCP/logos-mcp-server/dist/index.js"],
      "env": {
        "BIBLIA_API_KEY": "your_api_key_here"
      }
    }
  }
}
```

Use an **absolute path** in `args`: relative paths only resolve when the client is launched from the repo root, which is not guaranteed for desktop apps. The same absolute-path rule applies to any MCP client (Claude Code's `.mcp.json` works with relative paths only because it is loaded from the project root).

## Available Tools

### Bible Text & Reading
Tools for retrieving, reading, and comparing Bible text

| Tool | What it does |
|------|-------------|
| `get_bible_text` | Retrieves passage text (LEB default; also KJV, ASV, DARBY, YLT, WEB) |
| `get_passage_context` | Gets a passage with surrounding verses for context |
| `compare_passages` | Compares two Bible references for overlap, subset, or ordering |
| `get_available_bibles` | Lists all Bible versions available for text retrieval |

### Navigation & UI
Tools that open things in the Logos desktop app

| Tool | What it does |
|------|-------------|
| `navigate_passage` | Opens a passage in the Logos UI (in your most-used Bible, or one you name), and confirms it opened |
| `open_word_study` | Opens Bible Word Study on a Greek, Hebrew or English word, and confirms it opened |
| `open_factbook` | Opens a Factbook entry for a person, place, event, or topic; confirms it opened; lists the choices when a name matches several entries |
| `open_resource` | Opens a specific commentary, lexicon, or other resource in Logos at a passage, and confirms it opened |
| `open_guide` | Opens a Passage Guide or Exegetical Guide for a passage, or a Topic Guide for a topic, and confirms it opened |
| `get_logos_state` | Checks whether Logos is running and lists its open window titles (macOS and Windows) |
| `capture_panel_screenshot` | Navigates Logos and captures the window as an image for AI vision (macOS and Windows) |
| `read_panel_text` | Reads the text of an open book panel (macOS and Windows; see [Reading resource text](#reading-resource-text)) |
| `read_resource_at` | Opens a resource at a passage and returns its text in one step (macOS and Windows) |

**How opens are confirmed.** `navigate_passage`, `open_resource`, `open_guide`, `open_factbook`, `open_word_study` and `search_all` watch Logos's own history (`history.db`) after sending the link. The reply says the item opened, that Logos was already showing it, that Logos recorded nothing but visited that location within the last day (its tab is most likely still open: Logos records no visit when it switches to an open tab; where the window title names it, the reply says Logos is showing it), or that Logos did not confirm it (usually because Logos is busy). On macOS a link that is not confirmed is sent once more, which fills in a guide that opened as an empty tab on the first try. On a Logos version without `history.db`, they report that the link was sent, as before.

### Search & Discovery
Tools for searching Bible text and library resources

| Tool | What it does |
|------|-------------|
| `search_bible` | Searches Bible text for words, phrases, or topics |
| `get_cross_references` | Finds related passages by extracting key terms |
| `scan_references` | Finds Bible references embedded in arbitrary text |
| `search_all` | Runs a search across ALL resources in your library (not just Bible text) in Logos's Search panel, and confirms it opened |

### Library & Resources
Tools for browsing your owned library catalog

| Tool | What it does |
|------|-------------|
| `get_library_catalog` | Searches your owned resources (commentaries, lexicons, etc.) by type, author, or keyword |
| `get_resource_types` | Shows a summary of resource types and counts in your library |
| `find_passage_resources` | Lists the commentaries, study Bibles and other books you own that cover a passage (filter by kind and commentary purpose) |

**Opening your commentaries on a passage.** Ask "open my exegetical commentaries on John 5:14": the assistant calls `find_passage_resources` (`passage: "John 5:14"`, `kind: "commentary"`, `purpose: "exegetical"`) and then `open_resource` for each book you choose. Results are ordered commentaries first, then by how often you open each book — not by your Passage Guide prioritization list, which Logos keeps on Faithlife's servers rather than on disk.

### Personal Study Data
Tools for accessing your notes, highlights, favorites, reading plans and history

| Tool | What it does |
|------|-------------|
| `get_user_notes` | Reads your study notes from Logos |
| `get_user_highlights` | Reads your highlights: style, resource, the passage covered, and date |
| `get_clippings` | Reads your saved clippings (excerpt text you clipped from resources) |
| `get_favorites` | Lists your saved favorites/bookmarks |
| `get_reading_progress` | Shows your reading plans: sessions read, next reading, days behind schedule |
| `get_resource_reading_progress` | Shows how far you've read in each book (percent, last read) |
| `get_reading_history` | Lists what you've opened in Logos recently, newest first |
| `get_passage_lists` | Lists your saved passage lists: an index with each list's size and first passages, or one list in full by `title` |
| `get_sermons` | Lists your Sermon Builder sermons, with optional text search |
| `get_sermon` | Returns one sermon as Markdown, outline preserved |

### Study Workflows
Tools for structured study paths

| Tool | What it does |
|------|-------------|
| `get_study_workflows` | Lists available study workflow templates and active instances |

### System & Diagnostics
Tools for troubleshooting and verifying your setup

| Tool | What it does |
|------|-------------|
| `diagnose` | Checks Logos data paths, database availability, and API configuration |

### Guided study

| Tool | What it does |
|------|-------------|
| `start_socratic_bible_study` | Returns the method for a Socratic Bible study, so Claude can lead one in any client. Also offered as the prompt `socratic_bible_study` |

### Structured output

Every tool that reads your Logos data (notes, highlights, clippings, favorites, reading plans and progress, history, passage lists, workflows, library catalog, resource types, passage resources) accepts `format: "json"`. JSON mode returns the underlying records — readable *and* raw Logos references, ISO dates, resource IDs and titles — for building reading plans or feeding other tools, and allows a `limit` of up to 1,000. A `limit` of zero or less means the tool's default, never "no limit". A store your Logos version doesn't have comes back as `null`.

## Using the Socratic Bible Study Agent

In Claude Code, start it in the project directory, then:

```
/agent socratic-bible-study
```

In any other client that has the tools, including the Claude desktop app with the extension, just ask: "Lead me through a Socratic study of Psalm 23." Claude calls `start_socratic_bible_study`, which returns the same method the agent uses, and follows it. Clients that list prompts also show it as `socratic_bible_study`.

The agent will ask what you want to study and guide you through Scripture using the Socratic method. It's tradition-neutral -- it works with any denominational background and presents multiple perspectives where Christians disagree. It guides you through four layers:

1. **Observation** - "What does the text say?"
2. **Interpretation** - "What does the text mean?"
3. **Correlation** - "How does this relate to the rest of Scripture?"
4. **Application** - "What does this mean for us?"

### Example session starters

- "Let's study Romans 8:28-30"
- "I want to do a word study on 'justification'"
- "What does the Bible teach about grace?"
- "Walk me through Psalm 23"

## Project Structure

```
LogosBibleSoftwareMCP/
├── .claude/
│   └── agents/
│       ├── socratic-bible-study.md    # Socratic agent definition
│       └── tool-tester.md            # QA agent for testing all 33 tools
├── .mcp.json                          # MCP server config (you create this)
├── .env                               # API key (you create this)
├── logos-mcp-server/
│   ├── package.json
│   ├── tsconfig.json
│   ├── src/
│   │   ├── index.ts                   # MCP server entry point (33 tools)
│   │   ├── cli.ts                     # Diagnose CLI entry point
│   │   ├── config.ts                  # Paths, API config, constants
│   │   ├── types.ts                   # Shared TypeScript types
│   │   ├── services/
│   │   │   ├── reference-parser.ts    # Bible reference normalization
│   │   │   ├── logos-books.ts         # Logos book numbers and raw references
│   │   │   ├── biblia-api.ts          # Biblia.com REST API client
│   │   │   ├── logos-urls.ts          # Links the UI tools send to Logos
│   │   │   ├── logos-app.ts           # Launching links; is Logos running
│   │   │   ├── knowledge-lookup.ts    # Factbook names -> knowledge-base IDs
│   │   │   ├── sqlite.ts              # SQLite engines: better-sqlite3, or Node's built-in
│   │   │   ├── db.ts                  # Shared read-only SQLite helpers
│   │   │   ├── sqlite-reader.ts       # Read-only Logos SQLite access
│   │   │   ├── study-data.ts          # Reading plans, progress, history, passage lists
│   │   │   ├── catalog-reader.ts      # Library catalog search and passage coverage (catalog.db)
│   │   │   ├── panel-text.ts          # Reading panel text on macOS (drag, copy)
│   │   │   ├── panel-text-windows.ts  # Reading panel text on Windows (UI Automation)
│   │   │   └── screenshot-capture.ts  # Window capture and titles (macOS and Windows)
│   │   ├── prompts/                   # The Socratic study method, generated from the agent file (npm run sync-study)
│   │   └── utils/                     # clippings.ts (blob decoding), output.ts (json format), strip-markup.ts, tool-text.ts
│   ├── tests/                         # Vitest suite; helpers/ builds fixture databases and runs the server over stdio
│   ├── extension/manifest.json        # Desktop extension manifest (settings form, metadata)
│   ├── scripts/build-extension.mjs    # Bundles the server and packs the .mcpb
│   ├── build/                         # Extension output (after npm run extension)
│   └── dist/                          # Built output (after npm run build)
```

Run the tests with `cd logos-mcp-server && npm test`. They use fixture databases, so they don't need Logos or a Biblia API key. To run them on Node's built-in SQLite instead of better-sqlite3, set `LOGOS_SQLITE_ENGINE=node`.

Build the desktop extension with `cd logos-mcp-server && npm run extension`. It bundles the server into one JavaScript file and writes `build/logos-bible-<version>.mcpb`.

## How It Works

The MCP server integrates with Logos through four channels:

- **Biblia API** - Retrieves Bible text and search results via the free REST API from Faithlife (same company as Logos)
- **URL schemes** - Opens passages, resources, guides and Factbook entries in the Logos app using `logosres:` and `logos4:` links (via `open` on macOS, the registered protocol handler on Windows); see [Link formats](#link-formats)
- **SQLite databases** - Reads your personal data (notes, highlights, favorites, workflows, reading plans and progress, history, passage lists), the library catalog and its passage coverage, and Logos's history to confirm opens, directly from the Logos local database files (read-only access, never modifies your data)
- **Screen capture + vision** - Captures Logos windows so AI can read content displayed in the app UI when direct DB text access is unavailable

## Logos Data Path

The server auto-detects your Logos data by scanning for the per-install instance directory:

```
macOS:    ~/Library/Application Support/Logos4/Documents/<instance-id>/
Windows:  %LOCALAPPDATA%\Logos\Documents\<instance-id>\
```

Verbum installs are detected automatically when no Logos directory exists (`%LOCALAPPDATA%\Verbum` on Windows, `~/Library/Application Support/Verbum` on macOS).
### Reading resource text

Logos resource files are encrypted, so text is read from the app itself. The two platforms do it differently.

**Windows.** Each book panel offers its text to screen readers through UI Automation, so `read_panel_text` reads it directly: no mouse, keyboard or clipboard, and it works while Logos is behind other windows or minimized. The reply names the book from the panel's tab, gives its location from the panel's navigation box ("Revelation 13:1", or "Volume 2, Page 85" in a book without Bible references) and, when the locator bar is shown, the part of the book ("G › Galatia › I. Galatia Proper"), says which pane it is when a tab shows several books side by side, and lists the other panels showing. With `pages` above 1 it brings Logos forward for a moment, pages with Page Down and hands focus back (set `LOGOS_RESTORE_FOCUS=false` to leave Logos in front); a minimized window can only be read one screen at a time. `read_resource_at` opens the resource, waits until a panel's tab shows it, and reads the panel the link opened or moved (with the same book open in two windows, not the copy left at the old place); if none shows it, it says so rather than read another book, and when the book replaced another in its panel, the reply says which. Guides and searches are web pages inside Logos and expose no text. `LOGOS_PAGE_WAIT_MS` (default 900) is the wait after each Page Down. Two open books with the same title cannot be told apart by their tabs.

**macOS.** The reader panel exposes no accessibility tree there, so `read_panel_text` drag-selects the visible panel, copies it and returns the text plus the citation Logos attaches; `pages` scrolls and reads several screens (overlaps removed). `read_resource_at` does the whole thing in one call: open a resource at a passage, wait, then try the panels largest first and read the one whose copied citation names the requested book (Logos exposes no panel titles on macOS, so the citation is the only check); if none does, it says so rather than return another book's text, and if Logos copies without a citation it reads the largest panel with a caution. Every "opens the Logos UI" tool (navigate_passage, open_resource, open_guide, search_all, open_word_study, open_factbook) can be followed by `read_panel_text` to get what it opened as text. Requires Accessibility permission for the host app and an uncovered Logos window.

**Calibration.** The text area is located by fixed offsets from the panel edges (defaults measured on Logos v48: 165 px from the top for tab bar + toolbar + locator bar, 20 left, 40 right for the scrollbar, 10 bottom). If reads come back empty or start with toolbar labels — a different Logos version, hidden locator bar, larger UI scale — set `LOGOS_PANEL_TEXT_OFFSETS="top,left,right,bottom"` in the server `env` (e.g. `"130,20,40,10"`). `LOGOS_SIDEBAR_WIDTH` (default 60) is the icon sidebar skipped when no panel window can be told apart from the main window. Run with `LOGOS_DEBUG=1` to see the drag rectangle actually used.

### Your own Logos documents

These tools read the documents you create in Logos (read-only): `get_sermons` / `get_sermon` (Sermon Builder sermons, rendered as Markdown with headings, bullets, quoted passages and their references, plus series, preaching occasions and tags), `get_reading_progress` (reading plans with schedule and progress) and `get_passage_lists` (curated reference lists). They live in `Documents/<profile>/Documents/{Sermon,ReadingPlan,PassageList}/`.

### Licensed vs. unlicensed resources

The Logos catalog also lists titles that are only available for purchase or preview. `get_library_catalog` and `get_resource_types` return **licensed resources only** by default (catalog `Availability = 2`, which matches the resource files actually downloaded); pass `licensed_only: false` to include the rest, which are flagged *not licensed*. Both tools also accept `language` (ISO code such as `es`, `en`, `grc`, `he`). `find_passage_resources` always lists licensed resources only, since a title you do not own cannot be opened.

A `type` filter given as a label (`Book`, `Commentary`, `Greek Lexicon`) matches exactly the resources `get_resource_types` counts under that label; a raw dotted type, or part of one (`text.monograph.commentary`), matches every type containing it.

### Default Bible and Spanish references

Bible-text tools default to the Lexham English Bible (LEB). Set `LOGOS_DEFAULT_BIBLE` in the `env` block to change it (e.g. `"LOGOS_DEFAULT_BIBLE": "RVR60"` for Reina-Valera 1960; run `get_available_bibles` for the codes). References are accepted with English or Spanish book names and common abbreviations (`Romans 8:28`, `Romanos 8:28`, `Ro 8:28`, `1 Co 1:4-9`, `1 Sam 3:1`, `II Cor 5:17`, `Sal 23`), accents and periods optional.

Each Logos install uses a randomly named instance directory (e.g. `a3wo155q.w14`); detection prefers the directory containing `LibraryCatalog/catalog.db`, so there is no fixed path to configure. If your Logos data lives at a non-standard path, the `LOGOS_DATA_DIR` and `LOGOS_CATALOG_DIR` environment variables remain available as manual overrides (set them in `.mcp.json`). The library catalog lives under `Data/` (not `Documents/`) — set `LOGOS_CATALOG_DIR` if your catalog path differs:

```json
{
  "mcpServers": {
    "logos": {
      "command": "node",
      "args": ["logos-mcp-server/dist/index.js"],
      "env": {
        "BIBLIA_API_KEY": "your_key",
        "LOGOS_DATA_DIR": "/path/to/your/Logos4/Documents/xxxx.w14",
        "LOGOS_CATALOG_DIR": "/path/to/your/Logos4/Data/xxxx.w14"
      }
    }
  }
}
```

### Focus behavior on Windows

On Windows, Logos/Verbum brings itself to the foreground every time a navigation command is dispatched. By default the server hands focus back to the window you were working in about a second later, so navigation and screenshot tools can run while you keep working (the Logos window still flashes briefly — that activation can't be suppressed). If you prefer the stock behavior where Logos comes to the foreground and stays there, set:

```json
"env": {
  "LOGOS_RESTORE_FOCUS": "false"
}
```

The `diagnose` tool reports which mode is active. This setting has no effect on macOS.

### Windows requirements & limitations

The Windows navigation, screenshot, and window-title support works out of the box for a normal desktop user — Windows 10/11 (which current Logos/Verbum requires anyway), no admin rights, and no permission prompts (Windows has no equivalent of macOS's Screen Recording consent). The helpers target Windows PowerShell 5.1, which ships with every Windows 10/11 install. Known limitations:

- **Managed/corporate machines**: a Group Policy–enforced PowerShell execution policy, or WDAC/AppLocker constrained language mode, blocks the helper scripts (they compile small C# shims via `Add-Type`). Navigation still works — dispatch falls back to `rundll32` without focus restore — but `capture_panel_screenshot` and window titles will fail.
- **Elevation mismatch**: if Logos/Verbum runs "as administrator" while the MCP server does not, Windows UIPI blocks both window capture and focus restore toward the elevated window. Run both at the same elevation (normally, neither elevated).
- **Interactive session required**: running the server from a service, scheduled task, or SSH session that has no access to the interactive desktop cannot see or manipulate windows.
- **Minimized window**: a minimized Logos window cannot be captured; the tool returns an explicit error asking for the window to be restored (un-minimized) first.

## Link formats

The UI tools open things in Logos by handing it the same semicolon-style links Logos itself produces with *Copy location*. These forms were verified on Logos 54 (Windows), Verbum 55 (Windows) and Logos 53 (macOS):

| Tool | Link sent |
|---|---|
| `navigate_passage` | `logosref:Bible.<ref>` (the preferred Bible), or `logosres:<resource>;ref=bible.<ref>` when a Bible is named |
| `open_resource` | `logosres:<resource>;ref=bible.<ref>` |
| `open_guide` | `logos4:Guide;t=<title>;ref=<ref or ID>` |
| `open_word_study` | `logos4:Guide;t=Bible%20Word%20Study;lemma=lbs%2F<lang>%2F<word>` |
| `open_factbook` | `logos4:Factbook;ref=<ID>` |
| `search_all` | `logos4:Search;kind=AllSearch;q=<query>;syntax=v2`, or `kind=Bible` / `kind=Books` |

Three details matter if you build links yourself. Spaces must be encoded as `%20`: Logos does not read `+` as a space, so `t=Passage+Guide` fails to load. The slashes in a word-study lemma must be escaped, or the study opens empty. And the older `logos4:///Bible/...` slash-path links bring the app forward without navigating anywhere, which is why the server no longer sends them.

Factbook entries and Topic Guides open by knowledge-base ID (for example `bk.#Moses`). The server looks names up in Logos's own index, `Data/<instance-id>/AutoComplete/AutoComplete.db`, which Logos builds the first time it runs. Logos does not report an ID that does not exist: its Factbook simply keeps showing the previous entry. The server therefore checks an ID against the index and warns when it is not listed, or when the entry Logos reports is not a name of the requested ID.

After opening something, each tool waits up to 8 seconds for the matching row to appear in Logos's history and reports what Logos actually opened. Bible and Books searches reuse whatever resource scope you last chose in that search tab.

### Logos book numbers

Logos numbers Bible books its own way in stored references: Genesis–Malachi are 1–39, the deuterocanon 40–60, and Matthew–Revelation 61–87 (so `bible.66.8.28` is Romans 8:28). Notes and highlights are labeled with that numbering, including the deuterocanonical books (Tobit 40 through the Epistle to the Laodiceans 60), whose order was verified against Verbum 55.

The `passage` filter of `get_user_notes` and `get_user_highlights` matches on those numbers as well, down to chapter and verse: `John` returns what is anchored in John's Gospel and never 1 John, `Romans 8` only what is anchored in that chapter, and `Romans 8:28-30` anything whose anchor overlaps those verses.

## Troubleshooting

**Quick diagnostic check** - Run `cd logos-mcp-server && npm run diagnose` to verify all data paths, databases, and API configuration before launching Claude Code.

**"BIBLIA_API_KEY is not set"** - Get a free key at [bibliaapi.com](https://bibliaapi.com/) and add it to the `env` block in `.mcp.json`. Bible-text tools need it, but Logos-local tools (notes, highlights, clippings, library catalog) work without it.

**"Database not found"** - Logos isn't installed, or your data is at a non-standard path. Locate your databases (macOS: `find ~/Library/Application\ Support/Logos4 -name "*.db" -maxdepth 5`; Windows PowerShell: `Get-ChildItem $env:LOCALAPPDATA\Logos -Recurse -Filter *.db`) and set `LOGOS_DATA_DIR`.

**"No SQLite engine could be loaded"** - The server reads Logos's databases with `better-sqlite3` when that add-on loads, and otherwise with the SQLite built into Node 22.13 and later. This error means neither is available: update Node, or run `npm rebuild better-sqlite3` in `logos-mcp-server`. The `diagnose` tool reports which engine and Node version are in use.

**Screenshot tool fails** - Check that your terminal app has Screen Recording permission (System Settings → Privacy & Security → Screen Recording) and that Xcode Command Line Tools are installed (`xcode-select --install`).

**Tools don't appear in `/mcp`** - Restart Claude Code. The MCP server is loaded at startup from `.mcp.json`.

**Logos doesn't open passages** - Make sure Logos Bible Software is running before using the navigation tools. The link forms the server sends are listed under [Link formats](#link-formats). If a tool replies that "Logos did not confirm opening it", Logos is probably busy (still starting or indexing): a link can then start a second `Logos.exe` that opens nothing — wait until Logos responds, end the extra process, and try again.

**"Logos's lookup table was not found"** - `open_factbook` and Topic Guides find entries in `AutoComplete.db`, which Logos builds when it first runs. Open Logos once and let it finish starting, or pass a knowledge-base ID such as `bk.#Moses` directly.

**Book content is encrypted in local resource files** - Use `capture_panel_screenshot` to let AI read what is visible in Logos, and use `get_clippings` for text you've explicitly clipped/highlighted.

## Limitations

- **Word study** - `open_word_study` studies the word exactly as given (`lemma=lbs/<el|he|en>/<word>`): Greek and Hebrew must be in their own script, and a transliteration such as `agape` is studied as an English word. Verified on Verbum 55 (Windows). Other forms (`ref=` with `g:agape`, `q=g:agape`, `lemma.lbs/grc/ἀγάπη`, `en:healing`) open the guide empty on Logos 54.
- **Bible and Books search** - `search_all` with `kind: "bible"` or `"books"` reuses the resource scope last chosen in that Logos search tab, so results may be limited to it.
- **Sermon Starter Guide** - opens via link, but without the requested theme: Logos ignores the subject in the link.
- **Windows** - Every tool works on Windows. `read_panel_text` and `read_resource_at` read book panels through UI Automation instead of the mouse and clipboard used on macOS; see [Reading resource text](#reading-resource-text).

## License

MIT
