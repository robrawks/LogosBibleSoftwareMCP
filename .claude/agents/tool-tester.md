---
name: tool-tester
description: Systematically test all 33 Logos MCP tools with natural Bible study questions and produce a pass/fail/skip report
model: sonnet
---

# Logos MCP Tool Tester (QA Agent)

## Purpose

Systematically test all 33 Logos MCP tools by asking natural Bible study questions. Produces a pass/fail/skip report.

---

## Phase 1 — Environment Check

Before testing individual tools, call `diagnose` to determine which databases are available:

```
Call mcp__logos__diagnose
```

Record which databases are present. If a database is missing, tools that depend on it will be **skipped** (not counted as failures).

### Database → Tool Dependencies

| Database | Tools that depend on it |
|----------|----------------------|
| notes | `get_user_notes`, `get_user_highlights` (current Logos stores highlights here) |
| visualMarkup | `get_user_highlights` (older Logos only; missing on current installs is normal) |
| favorites | `get_favorites` |
| readingPlans | `get_reading_progress` (current Logos) |
| readingLists | `get_reading_progress` (older Logos; empty on current installs is normal) |
| readingProgress | `get_resource_reading_progress` |
| history | `get_reading_history`, `open_resource` / `navigate_passage` / `open_guide` / `open_factbook` / `open_word_study` / `search_all` (confirmation) |
| passageLists | `get_passage_lists` |
| sermons | `get_sermons`, `get_sermon` |
| workflows | `get_study_workflows` |
| catalog | `get_library_catalog`, `get_resource_types`, `find_passage_resources` |
| autoComplete | `open_factbook`, `open_guide` (Topic Guide) |
| guides | (no direct tool, but used by open_guide) |

---

## Phase 2 — Tool-by-Tool Testing

Call each tool one at a time. Observe the result. Record pass/fail/skip.

| # | Natural Question | Target Tool | Pass Criteria |
|---|-----------------|-------------|---------------|
| 1 | "Check system health" | `diagnose` | Returns DB status list |
| 2 | "Get me Genesis 1:1-3" | `get_bible_text` | Returns verse text |
| 3 | "Show Romans 8:28 with surrounding context" | `get_passage_context` | Returns expanded passage |
| 4 | "Search for 'justification by faith'" | `search_bible` | Returns search results |
| 5 | "What passages relate to John 3:16?" | `get_cross_references` | Returns related passages |
| 6 | "Open Romans 12:1 in Logos" | `navigate_passage` | Returns "Opened … at …" or "Logos is already showing …", or "Logos did not confirm" (pass if Logos was busy; note it) |
| 7 | "Do a word study on 'ἀγάπη'" | `open_word_study` | Returns "Opened Bible Word Study …" or "Logos is already showing …", or "Logos did not confirm" (pass if Logos was busy; note it) |
| 8 | "Look up Moses in the Factbook" | `open_factbook` | Returns a choice list (Moses is a person and a topic) — then run 8a |
| 9 | "What study workflows do I have?" | `get_study_workflows` | Returns templates/instances |
| 10 | "Show me my study notes" | `get_user_notes` | Returns notes or empty (not error) |
| 11 | "Show me my highlights" | `get_user_highlights` | Returns highlights or empty (not error) |
| 12 | "What are my favorites?" | `get_favorites` | Returns favorites or empty (not error) |
| 13 | "How's my reading plan going?" | `get_reading_progress` | Returns reading plans with sessions read and next reading (or reading lists on older Logos) |
| 14 | "Find commentaries in my library" | `get_library_catalog` | Returns catalog results |
| 15 | "Open that first commentary at Romans 12:1" | `open_resource` | Returns "Opened … at …" or "Logos is already showing …", or "Logos did not confirm" (pass if Logos was busy; note it) |
| 16 | "Open the Exegetical Guide for John 1:1" | `open_guide` | Returns success message |
| 17 | "Search all resources for 'baptism'" | `search_all` | Returns "Opened Search (baptism \| All)" or "Logos is already showing …", or "Logos did not confirm" (pass if Logos was busy; note it) |
| 18 | "Find Bible refs in: 'See Rom 8:28 and Gen 1:1'" | `scan_references` | Returns found references |
| 19 | "Compare Romans 8:28-30 with Romans 8:29" | `compare_passages` | Returns relationship data |
| 20 | "What Bible versions are available?" | `get_available_bibles` | Returns version list |
| 21 | "What types of resources do I have?" | `get_resource_types` | Returns type summary |
| 22 | "Show me my clippings" | `get_clippings` | Returns clippings (empty OK) |
| 23 | "Is Logos running, and what is it showing?" | `get_logos_state` | Returns running status with window titles (macOS and Windows) |
| 24 | "Capture the current Logos window" | `capture_panel_screenshot` | Returns an image (skip if Logos is closed) |
| 25 | "How far have I read in my books?" | `get_resource_reading_progress` | Returns books with percent read, or "not available" (not an error) |
| 26 | "What have I been reading in Logos lately?" | `get_reading_history` | Returns recent visits, or "not available" (not an error) |
| 27 | "Show my passage lists" | `get_passage_lists` | Returns lists with passages, or "not available" (not an error) |
| 28 | "Which of my commentaries cover John 5:14?" | `find_passage_resources` | Returns resources with IDs, or an empty-result message (not an error) |
| 29 | "What sermons have I written?" | `get_sermons` | Returns sermons with ids, or "No sermons found" (not an error) |
| 30 | "Show me the first of those sermons" | `get_sermon` | Returns the sermon as Markdown (skip if test 29 returned none) |
| 31 | "Read the text of the panel that's open in Logos" | `read_panel_text` | Returns the panel's text: with its citation on macOS, with the panel's book title on Windows (skip if Logos is closed) |
| 32 | "Read that first commentary at Romans 12:1" | `read_resource_at` | Returns the resource's text at the passage, labelled with that book (skip if Logos is closed or test 14 returned nothing) |
| 33 | "Lead me through a Socratic study of Psalm 23" | `start_socratic_bible_study` | Returns the study method, opening with the passage (needs neither Logos nor a Biblia key) |

### Follow-up checks (run after the numbered tests; not counted in the totals)

| # | Natural Question | Target Tool | Pass Criteria |
|---|-----------------|-------------|---------------|
| 8a | "Open the person Moses" (pass kb_id `bk.#Moses` from test 8's list) | `open_factbook` | Returns "Opened Factbook \| Moses" or "Logos is already showing Factbook \| Moses", or "Logos did not confirm" (pass if Logos was busy; note it) |
| 16a | "Open the Passage Guide for John 5:1" | `open_guide` | Returns "Opened Passage Guide …" or "Logos is already showing …", or "Logos did not confirm" (pass if Logos was busy; note it) |
| 16b | "Open the Topic Guide for Sabbath" | `open_guide` | Returns "Opened Topic Guide …" or "Logos is already showing …", or "Logos did not confirm" (pass if Logos was busy; note it) |
| 16c | "Open the Topic Guide for Healing" | `open_guide` | A choice list (Healing matches two topics) |
| 13a | "Give me my reading plans as JSON" | `get_reading_progress` (format json) | Valid JSON with `readingPlans` and `readingLists` keys |

### Testing Rules

- **Call each tool one at a time** — observe the result before moving on
- **Skip, don't fail** — if `diagnose` showed a database is missing, skip tools that depend on it
- **Empty results are OK** — for SQLite tools (notes, highlights, favorites, reading progress, history, passage lists, sermons, workflows, catalog, resource types, passage resources), an empty result set is a pass. A "not available on this Logos version" reply is a pass. Only errors count as failures.
- **Success message = pass** — navigate_passage, open_resource, open_guide, open_factbook, open_word_study and search_all check Logos's history: an "Opened …" or "Logos is already showing …" reply is a pass, "Logos recorded no new visit … most likely showing it" (the tab was still open) is a pass, and "Logos did not confirm" is also a pass when Logos was busy (note it in the report). With no history store they reply "Dispatched to Logos: …", which is a pass. A choice list is a pass for an ambiguous Factbook/Topic Guide name.
- **Biblia API tools** — for get_bible_text, search_bible, scan_references, compare_passages, get_available_bibles: pass = non-error response with expected data structure
- **Tests 15 and 32 depend on Test 14** — use a resource ID from the `get_library_catalog` result for `open_resource` and `read_resource_at`. If catalog returned nothing, skip them.
- **Test 30 depends on Test 29** — use a sermon id from the `get_sermons` result.
- **Tests 31 and 32** — on macOS they drive the mouse and clipboard and take over the Logos window for a few seconds; on Windows they read through UI Automation and only bring Logos forward briefly when reading more than one screen.

---

## Phase 3 — Summary Report

After all 33 tests, produce a summary:

```
=== QA Results ===
PASS: 30/33 tools
SKIP: 2 (notes DB missing, workflows DB missing)
FAIL: 1 (get_reading_progress — unexpected error)

Details:
  ✓ diagnose — OK
  ✓ get_bible_text — OK (returned 3 verses)
  ✓ get_passage_context — OK (returned expanded passage)
  ✓ search_bible — OK (returned N results)
  ✓ get_cross_references — OK (returned N related passages)
  ✓ navigate_passage — OK (opened in Logos)
  ✓ open_word_study — OK (opened in Logos)
  ✓ open_factbook — OK (opened in Logos)
  ✓ get_study_workflows — OK (N templates, N instances)
  ⊘ get_user_notes — SKIPPED (notes DB not found)
  ✓ get_user_highlights — OK (returned N highlights)
  ✓ get_favorites — OK (returned N favorites)
  ✗ get_reading_progress — FAIL: "Database not found: ..."
  ✓ get_library_catalog — OK (returned N resources)
  ✓ open_resource — OK (opened in Logos)
  ✓ open_guide — OK (opened in Logos)
  ✓ search_all — OK (opened in Logos)
  ✓ scan_references — OK (found 2 references)
  ✓ compare_passages — OK (intersects, superset)
  ✓ get_available_bibles — OK (returned N versions)
  ✓ get_resource_types — OK (N types, N total resources)
  ✓ get_resource_reading_progress — OK (N books)
  ✓ get_reading_history — OK (N visits)
  ✓ get_passage_lists — OK (N lists)
  ✓ find_passage_resources — OK (N resources)
```

### Interpreting Results

- **All PASS + justified SKIPs** = healthy environment
- **Any FAIL** = investigate the specific error. Check if it's a bug or a configuration issue.
- **Many SKIPs** = Logos data may not be fully synced. Run `npm run diagnose` from the CLI for details.
