# Architecture notes

Background for people working on DebriPod. For using the app, see the [README](../README.md).

## Repository layout

```text
debripod/
  __main__.py             package runner for python -m debripod
  app.py                  compatibility entry point
  config.py               runtime configuration helpers
  media_types.py          media extension and playlist constants
  paths.py                cache and art path helpers
  runtime.py              app startup and runtime facade
  runtime_*.py            split runtime state, routes, and workers
  Library/                library index, metadata, and search helpers
  storage/                primary SQLite database, migrations, codecs, and repositories
  MCP/                    optional MCP server: protocol, tools, search, library, playlists
  Routes/                 modular aiohttp route groups
  Services/               unified search, torrent API, Debrid, Soulseek, yt-dlp, and Last.fm helpers
  Tasks/                  task model and task manager helpers
  playback/               streaming, range responses, ffprobe, and command helpers
  static/                 static shell/auth pages, JS modules, vendored sfgl, visualizer, service worker, fonts
install/
  debripod.sh             macOS and Linux installer, updater, and launcher
  debripod.ps1            Windows installer, updater, and launcher
  manual_install.MD       manual setup guide
  remote_access.md        Tailscale remote access guide
requirements.txt          pinned Python dependencies
pyproject.toml            package metadata and console entry point
LICENSE                   project license summary
README.md                 project documentation
```

## Startup and port selection

DebriPod binds to `127.0.0.1`. Choose a port with `--port`, then `DEBRIPOD_PORT`; otherwise it uses `8083`.

```bash
python -m debripod --port 8083
```

Port selection does not create a JSON configuration file. Accounts, opaque server-side sessions, setup state, MCP saved status, and application settings are stored in the primary database. The MCP token is stored in the operating-system keyring. Older startup JSON is read once during migration, renamed with `.migrated.local`, and never recreated.

## Runtime data

DebriPod uses one primary database, `debripod.sqlite3`, in the per-user data folder (`debripod/data_dir.py`, override with `DEBRIPOD_DATA_DIR`) for nonsecret structured state: accounts and passkeys, settings and setup, playback, tasks, Last.fm loved tracks, Library indexes and metadata, search history/cache, packed palettes, and visualizer analysis. Normal operation uses SQLite WAL mode. Real secrets stay in the OS keyring.

Static palettes store exactly three packed RGB bytes per color. Video palette timelines are sampled at 2 Hz, omit adjacent repeats, and store no contrast/UI roles. The browser shares one memoized palette utility for music and video contrast, roles, wheel text, and selected-pill colors, and interpolates neighboring video samples.

Large eligible BLOBs use a self-describing versioned `raw` or `zlib` envelope. Compression begins above 1 KiB and is retained only when it saves at least four percent. This is application-level value compression, not automatic SQLite table/page compression.

After a successful explicit full reindex, DebriPod removes stale media/cache rows, pauses enrichment writes, truncates the WAL, runs `PRAGMA optimize`, and runs `VACUUM` outside a transaction. The reindex status reports database bytes before and after maintenance; a maintenance failure does not discard the completed index.

These files should stay out of Git. Local configs, virtual environments, cache folders, media folders, logs, and runtime output should not be committed.

## Search and yt-dlp

YouTube Music searches Songs, Music Videos, Albums, Artists, Music Playlists, Podcasts, and Episodes. Ordinary YouTube adds Videos, Playlists, and Channels. YouTube Music wins duplicate YouTube identities.

Remote Torrent search uses exactly seven structured-data APIs: Knaben, BitSearch, Magnetz, TorLock, BT4G, TorrentClaw, and TorAPI. Their rows merge into a shared infohash accumulator as each source answers. A duplicate updates the existing row with current swarm, verification, magnet, URL, category, and provenance data instead of creating another result.

For every yt-dlp source, media selection shows available resolution choices and one Audio Only choice. These are quality targets: the server chooses streams, prefers compatible codecs at the selected resolution, and lets ffmpeg combine or extract streams without unnecessary re-encoding. Playback and downloads use the completed output path and validate stream presence, duration, and audio/video timing before accepting a file. Failed selections can retry an alternative within the requested resolution. Sources with incomplete quality metadata show a Best choice.

## Frontend

The frontend is split into smaller modules for API access, client sync, library browsing, list rendering, the sfgl glass adapter, playback, media session handling, now playing UI, path pill behavior, passkeys, search tasks, settings, visualizer behavior, wheel controls, and performance overlay. DebriPod also includes a service worker and cached client mirror so common app state and library views can survive refreshes more cleanly.

## Last.fm signing server

Last.fm requires every request to be signed with a secret that cannot ship in a public repository, so a small signing server holds it. DebriPod sends it the parameters of a request and gets back the API key and signature, then calls Last.fm directly. The built-in address is `DEFAULT_LASTFM_SIGNER_URL` in `debripod/Services/lastfm.py`. The owner can use a different server under Services > Limits and ports > Last.fm signing server; it must accept `POST /sign` with `{"params": {...}}` and return `{"api_key": "...", "api_sig": "..."}` over HTTPS. Loved tracks only sync while the account that owns the API key has Last.fm Pro.

## Tests

```bash
python -m pip install -r requirements.txt -r requirements-dev.txt
node --test tests/js/*.test.mjs
python -m pytest
```

The Python tests use a temporary database and keep secrets in memory, so they don't touch your DebriPod data or the system password store.

The normal tests are offline. To opt into live yt-dlp smoke tests, run with `DEBRIPOD_RUN_NETWORK_TESTS=1`. The loopback media integration test also runs without external network access when ffmpeg, ffprobe, and yt-dlp are installed; set `FFMPEG_PATH` and `FFPROBE_PATH` if the media tools are outside PATH.

More detail: [search](search-architecture.md), [playback](playback-reliability.md), [UI system](ui-system.md), [glass motion](glass-motion.md), [testing glass](testing-glass.md).
