# QuickSwitcher

[简体中文](README.md) | **English**

A lightweight, dependency-free Chrome Manifest V3 extension for switching tabs. Built around keyboard navigation with mouse support, it displays recently used tabs as cards with live page thumbnails. Press `Alt+Q` to open the panel, hold `Alt` and press `Q` to cycle, then release `Alt` to switch. You can also click a card to switch directly. Hovering does not change the keyboard selection, and right-clicking a card closes its tab.

This project is based on the Alt+Q tab switcher in [Lumno](https://github.com/kubai087/lumno-extension). The MRU (most recently used) tracker (`background/recent-tab-switcher.js`) was copied in full. The keyup observer, thumbnail capture pipeline, panel styling, and page theme detection were also extracted from or based on Lumno's source, then adapted for keyboard-first interaction and a smaller scope. Thanks to [kubai087](https://github.com/kubai087) for the original open-source work.

## Installation

Requires Chrome 111 or later.

1. Open `chrome://extensions` and enable **Developer mode** in the top-right corner.
2. Click **Load unpacked** and select this directory.
3. Optionally, open `chrome://extensions/shortcuts` and confirm that `Alt+Q` is assigned.

## Controls

| Action | Behavior |
|---|---|
| `Alt+Q` | Open the panel with the second most recently used tab selected |
| Hold `Alt` and press `Q`, or press `→` / `Tab` | Select the next card, wrapping around |
| `←` / `Shift+Tab` | Select the previous card, wrapping around |
| `↑` / `↓` | Move up / down a row in multi-row grids (aligning to the closest centered card, stopping at the first/last row) |
| Release `Alt`, or press `Enter` | Switch to the selected tab |
| Click a card | Switch directly to that tab; hovering does not change the keyboard selection |
| Right-click a card | Close its tab and keep the panel open for further cleanup |
| `Delete` / `Backspace` | Close the selected tab and keep the panel open |
| `Escape` | Close the panel without switching tabs |

Use the browser's built-in `Ctrl+Shift+T` shortcut to reopen a tab closed by mistake. Closing the last remaining card also closes the panel. Closing the currently active host tab defers physical tab removal until the panel closes so multi-tab cleanup stays uninterrupted.

On regular web pages, the panel appears inside the page. On this extension's own pages, it uses a port bridge. With the default settings, a page with a native modal dialog or fullscreen video uses the popup panel. For pages that block injection—such as `chrome://` pages, the Chrome Web Store, the browser's default new tab page, PDFs, and pages still loading—two modes are available in the extension settings:

- **Popup panel** (default): keep the original tab selected and open the panel in a small popup window. Press `Escape` to cancel and return to the original page.
- **Use a nearby tab**: switch to a recently used tab that can host the panel, matching Lumno's behavior.

If the popup is unavailable, QuickSwitcher falls back to a nearby tab. If no recently used tab can host the panel, it switches directly by one step without showing a panel. During fullscreen video playback, it also uses the popup because the fullscreen element would cover the in-page panel. The video keeps playing, and canceling returns you to it.

## Notes and settings

- Keyboard shortcuts are read at runtime through `chrome.commands.getAll`, so changes made on the browser's shortcuts page are picked up automatically. If Lumno is also installed, assigning `Alt+Q` to both extensions causes a conflict; change one of the shortcuts.
- QuickSwitcher uses inline favicons or the extension's local `_favicon` cache. Incognito tabs use only inline icons or a placeholder. Replace `assets/placeholder.svg` to customize the placeholder.
- Click the extension icon to configure the enable switch, restricted-page mode (popup panel or nearby tab), card count (5 / 7 / 10, with centered wrapping above 5), theme (follow the page / light / dark), accent color (5 presets for selection highlighting), thumbnail cache size (12–36), and retention time (2–12 hours). Preferences use `chrome.storage.sync`; MRU stack and per-tab thumbnails are stored separately in `chrome.storage.session` with automatic LRU eviction under quota pressure (incognito tabs are isolated in memory only) and survive service worker suspension.
- Card close buttons (❌) can be enabled in settings. When enabled, they appear on hover and close the corresponding tab when clicked.
- Runtime logs can be copied or cleared in settings. Up to 100 entries are kept in `chrome.storage.local`. Logs contain only hostnames, necessary IDs, and status information, without full URLs or page titles. Older entries are also sanitized when read.

## Development

```bash
node --check background/main.js             # Check this file's syntax; check other JS files individually
node --test test/*.test.js                  # Unit tests using the built-in node:test runner
node scripts/benchmark.js                   # Comparative performance benchmark (defaults to 886fe13 vs HEAD)
node scripts/benchmark.js --base <ref1> --head <ref2> [--json] [--browser]
# Covers: panel-open latency, thumbnail write amplification, host discovery, getRecentTabs,
# switchToTab IPC, thumbnail queue coalescing/removal batching, pre-open DOM scan,
# frame-targeted panel messaging, and favicon batch IPC
```

Directory layout: `shared/` (shared settings schema and shortcut parser), `background/` (command orchestration, session coordinator, split state storage, MRU tracker, capture pipeline), `content/` (keyup observer, capture guard, and panel), `pages/` (settings, popup panel host, port bridge, onboarding), `assets/` (icons and placeholder), `scripts/` (comparative performance benchmark runner), and `test/` (unit tests).

## License

This project is licensed under the [GNU General Public License v3.0](LICENSE) (SPDX: `GPL-3.0-only`). Use, modification, and commercial use are permitted. Distribution of this project or modified versions must comply with GPL v3, including preserving copyright and license notices, documenting changes, and providing the corresponding source as required by the license.

Copyright (c) 2026 POLARIS0824 (original QuickSwitcher code and modifications).

This project includes code copied or adapted from [Lumno](https://github.com/kubai087/lumno-extension), originally authored by [kubai087](https://github.com/kubai087) and licensed under [GPL-3.0](https://github.com/kubai087/lumno-extension/blob/main/LICENSE). The original author's rights in that code are retained. See the attribution at the beginning of this document for the scope of reuse.
