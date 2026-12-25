# Changelog

All notable changes are documented here using Keep a Changelog categories.
Commits use Conventional Commits.

## [Unreleased]

## [1.0.1] - 2026-12-24

### Fixed
- Creating a passkey on a new local install no longer fails with "The operation is insecure". Browsers refuse passkeys on an IP address, so the installers, startup message and guides now give `http://localhost:8083`, and the login page moves from `127.0.0.1` to `localhost` by itself. On any other IP address, DebriPod explains the problem.
- The system folder and file picker opens on macOS. It uses the Mac's own dialog, so Tkinter isn't needed there.
- Creating the first passkey opens the app. The passkey screen could come back after the page reloaded, because the browser reused a saved sign-in status.
- A library folder can be typed as `~/Music`. A path that isn't complete or doesn't exist shows an error instead of being saved and ignored, and Add folder in Settings lets you type a path when the system picker doesn't return one.
- Settings lists show a change right after it is saved, such as a new library folder.
- Text inputs no longer have a blue highlight or a box around them. Only the typing cursor shows on the row.
- First-run setup has one Debrid token row that detects the service, like Settings, instead of a row for each service.
- Finishing first-run setup opens the library instead of starting setup again, and reloading during setup no longer leaves rows that do nothing when selected.
- Skipping to a later point in a video no longer stalls for up to 45 seconds. The request for the part you left kept restarting ffmpeg against the new one.
- The end of a FLAC song plays with ffmpeg 9, which can't seek to the last moments of a FLAC file.
- The app reports its release number instead of `vdev`.
- The Python tests pass from a fresh clone and no longer use the system password store.

## [1.0.0] - 2026-12-23

### Added
- One-click Last.fm sign-in. Connect Last.fm opens the approval page and finishes by itself, and the same row disconnects. Requests are signed by a signing server, so users no longer need an API key.
- Glass quality setting (Auto, Superfluid, Glass, Lite, Frost, Solid). Auto adapts render scale and tier to the device. Frost and Solid draw with CSS only, and a lost WebGL context falls back to Frost.
- Glass performance harness (`tests/perf/glass-perf.cjs`) and deterministic snapshot tool (`tests/perf/glass-snapshot.cjs`).
- Inward top/bottom wheel pulls enter fullscreen or choose a random eligible item, with gesture cancellation and stable directional controls.
- Lyrics over Now Playing artwork, with synchronized LRC highlighting, plain lyrics, instrumental and unavailable states, track-change cancellation, and seek-aware playback tracking.
- Same-origin LRCLIB lookup through the shared HTTP client, with cached exact recording lookup and conservative search matching.
- Shared standard rows, normalized rounded rings, glyph-cutout activation circles, and adaptive metadata panels across browsing and settings.
- Explicit wheel gesture states for contextual panels, lyrics, and reversible hold-and-drag media actions.
- Local Host Grotesk fonts and a unified SF Symbols-style SVG registry, including the specified playback and heart variants.
- Tests for gestures, collection actions, metadata, numeric normalization, and iPhone 15 Pro Max browser dimensions.

### Changed
- The MCP server has new tools that match the app: one search over every source, the library by section, downloads, playlists and smart playlists. Results are short and paged. It speaks MCP 2026-07-28 and the three versions before it. The old tools are gone, and so are the MCP protocol, result limit, keepalive and session settings.
- The database, backups, logs and caches moved out of the program folder into a per-user folder: `%APPDATA%\DebriPod` on Windows, `~/Library/Application Support/DebriPod` on macOS, `~/.config/debripod` on Linux. Data from builds before 1.0 is not imported. `DEBRIPOD_DATA_DIR` picks another folder.
- MCP settings moved from Advanced, System to Services.
- Python 3.11 or newer is required. The Python dependencies are updated to current stable versions, and the unused Pillow requirement is gone.
- yt-dlp's YouTube challenge solver and the Deno runtime it needs are installed with the other requirements, so fewer YouTube formats are missing.
- Tasks show each file's and each task's progress in a circle on the left, then a check mark. Every download state and the reason for a failure is shown, and paused files can be resumed with Resume selected.
- Resuming works for YouTube, debrid and Soulseek downloads. Debrid downloads continue from where they stopped when the server allows it.
- A task's progress covers all of its files, not only those whose size is known.
- Soulseek files show their real state instead of always "downloading", and a canceled file no longer keeps its task open.
- Soulseek albums no longer take each other's files when the names match, such as `cover.jpg`.
- Queued search results show their download's progress. Download selected shows when the request is running and when the download has started.
- New pages keep at least four rows visible, and Back restores the page as it was left.
- The visualizer keeps the cover's colors at the brightness limit instead of turning light areas gray, and its colors are stronger.
- On Now Playing the path pill shows only the song, in the larger text size. Long quality lines in the info pill scroll.
- The README is rewritten, and developer notes moved to `docs/architecture.md`.
- YouTube, Soulseek and torrents each have a search limit for the app and a lower one for MCP clients. 0 means no limit. The YouTube limit used to have no effect.
- Smart playlist rules match names with accents, such as "Björk".
- MCP turns on and off right away, without a restart. The setting used to switch itself back off the next time it was read.
- Resetting the MCP token asks Yes or No, then returns to the MCP settings page with the new token on the clipboard. Copying also works over plain http, for login tokens and settings exports too.
- The Last.fm API key, secret, session key and callback URL settings are gone, along with the separate authorize page in setup.
- The glass engine moved to the sfgl repository, with its history, and is vendored in `static/vendor/sfgl`. One surface now draws every lens. The wheel's tilt is projected in the shader instead of on a second canvas. The backdrop is prepared at most once per frame and only when it changes. Idle, still-tilt and playback frames do far less GPU and main-thread work.
- Mouse movement moves the glass light on devices without tilt sensors.
- Native list scrolling owns touch and momentum, hides the selected glass until settling, and selects the row beneath its previous screen position.
- Wheel detents are batched per animation frame; virtual rows stay attached and share a measured height instead of rebuilding library-wide measurements during scrolling.
- Library root rows use a centered single line. Other sparse rows center automatically, and secondary lines omit repeated identities and fields.
- Wheel glyphs are 12% smaller; MENU retains matching optical height at Host Grotesk weight 800.
- Standard rows use one 55 px architecture with meaningful left indicators and primary/secondary text hierarchy.
- Panels reclaim approximately 30% of the screen width with shared safe-zone spacing and fading row text.
- Advanced Settings exposes Text Opacity; foreground emphasis derives from that value.
- Numeric settings share their range state with persistent rings and temporary exact-value feedback, including keyboard entry.
- Album actions resolve collection members; Like preserves existing likes until the whole collection is liked, and queue insertion preserves order.
- Lyrics use a fixed, feathered blur behind the text, smooth native scrolling, and opacity/transform transitions with reduced-motion support.
- Shared settings-row construction replaces duplicate builders, and offline shell caching includes the new fonts, symbols, and styles.

### Removed
- `static/liquidGL.js`, the separate glass-motion, glass-overlays, glass-lighting, frame-scheduler and row-refraction scripts, and about 1,700 lines of unused renderer code paths. All of them are now part of sfgl.
- Full Screen settings and Random list rows; their actions now use the wheel edge gestures.
- Persistent metadata/status pills on standard rows, double-height standard rows, the dedicated View Lyrics action, and the separate center-hold action screen.

### Fixed
- The wheel heart follows the song's like status. It fills or clears as soon as a like is pressed, goes back if saving fails, and is checked again each time seek mode opens. Holding the wheel shows a filled heart for liked songs instead of always an outline.
- Tapping or clicking a list row runs its action once. Rows, search results and the list each had their own handler, so actions ran twice: pages needed two Back presses, Glass quality skipped a level, and selecting a song to remove unselected it again. On touch screens, inline text boxes keep focus when they open.
- Liquid glass diagnostics were written to an undefined global. They now go to `window.DebriPod.liquidDiagnostics`.
- Selection/refraction flicker during rapid wheel and finger scrolling: one scroll owner, coordinated geometry, cleared hidden-lens cutouts, and native text replacement committed after glass drawing.
- Songs Random resolves cached library references for every queue entry, retains its chosen item through async navigation, and prevents overlapping playback starts.
- Lyrics browsing now preserves offscreen reading positions, recenters small scrolls, and supports seeking by click or keyboard. Full-height blur feathers toward the cover's midpoint, leaving right-side artwork taps available to pin playback pills.
- Short inward pulls from the Next Track region open the information panel without conflicting wheel scrolling.
- Selected row labels, secondary text, and indicators move together; default foreground opacity uses 40% normal and 80% emphasis.
- Neighboring row text retains glass refraction with synchronous native cutouts and cached text textures, avoiding repeatedly decoded SVG masks and clipped glyph edges.
- Replaced approximate symbol SVGs with the requested upstream SF Symbol glyphs, restored MENU text, and included imported assets in offline shell caching.
- Pointer capture handoffs, center-origin panel dismissal, action cancellation, and restoration of normal wheel icons.
- Numeric keyboard input and complete album submission through the playlist picker after the row redesign.
- Metadata units, zero-value counts, audio quality normalization, and video watch-progress rings.
- Info navigation no longer waits indefinitely for a service worker that has not been installed.
