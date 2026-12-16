# Changelog

## 1.4.0

Logos asked that this server stop reading the text of licensed Logos books and stop taking screenshots of the Logos app, under its terms of service. This release removes those features on macOS and Windows.

### Removed

- `read_panel_text`, which read the text of an open book panel (drag-select and copy on macOS, UI Automation on Windows).
- `read_resource_at`, which opened a resource at a passage and returned its text.
- `capture_panel_screenshot`, which captured the Logos window as an image.
- The helper code behind them: clipboard copying, mouse drags and Page Down paging, the screen-reader text paths, and window capture.
- The settings only those tools used: `LOGOS_PANEL_TEXT_OFFSETS`, `LOGOS_SIDEBAR_WIDTH` and `LOGOS_PAGE_WAIT_MS`.

### Changed

- `get_clippings` no longer returns the clipped excerpt, which is publisher text. It returns each clipping's title, source resource, collection, tags and your own notes. In JSON output the `content` field is gone.
- `get_sermon` no longer returns the text of clippings inserted into a sermon. It shows where each came from, as "[Clipping from Some Commentary]".
- `get_logos_state` still lists Logos's window titles; that code now lives in `services/logos-windows.ts`.
- The server now has 30 tools.
