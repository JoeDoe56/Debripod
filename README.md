<p align="center">
  <img src="icons/debripod-app-icon.svg" width="128" height="128" alt="DebriPod app icon">
</p>

<h1 align="center">DebriPod</h1>

<p align="center">
  Your music, movies and shows in one player with a click wheel.<br>
  It runs on your own computer and opens in any browser, including your phone's.
</p>

DebriPod plays the media you already have, and finds and downloads more from torrents through a debrid service, Soulseek, and YouTube. Everything ends up in one library that you browse with a wheel, a keyboard, or touch.

## What it does

- **Library:** browse by artist, album, song, genre, movie, show, or folder.
- **Search:** one search covers your library, torrent sources, Soulseek, and YouTube. You can also paste a magnet link or any URL that yt-dlp supports.
- **Downloads:** follow every file's progress, and pause, resume, cancel, or restart it.
- **Playback:** resume where you left off, edit the queue, see synchronized lyrics, and stream formats your browser can't play by itself.
- **Playlists:** normal playlists, and smart playlists that fill themselves from rules.
- **Accounts:** each person has their own settings, history, and services, with password or passkey sign-in.
- **Extras:** Last.fm scrobbling, task notifications, a visualizer, and an optional MCP server for AI clients.

## Install

Run the command in the folder where you want the `debripod` folder to be created. The script installs what is missing (Git, Python 3, ffmpeg), sets up DebriPod, and starts it.

**Windows** (PowerShell)

```powershell
irm https://raw.githubusercontent.com/JoeDoe56/Debripod/main/install/debripod.ps1 | iex
```

**macOS and Linux** (Terminal)

```sh
curl -fsSL https://raw.githubusercontent.com/JoeDoe56/Debripod/main/install/debripod.sh | sh
```

Then open <http://localhost:8083>.

On Windows the script uses winget. If winget is missing, install App Installer from the Microsoft Store and run the command again in a new PowerShell window. To set everything up yourself, follow the [manual install guide](install/manual_install.MD).

### Start again or update

Run the same command from the same folder. It starts DebriPod, and asks first if an update is available. Your library, accounts, settings, and downloads are kept. If you changed DebriPod's own code, the script skips the update so your edits aren't overwritten.

## First run

1. Create the first account. It becomes the owner of this DebriPod.
2. Add at least one library folder. This is the only required step.
3. Set up optional services, or skip them and add them later under **Services**: Soulseek, Last.fm, and one debrid provider (Real Debrid, AllDebrid, Premiumize, or TorBox).

### Use it from your phone

DebriPod only listens on the computer it runs on. To reach it from other devices, use a private network such as Tailscale: see the [remote access guide](install/remote_access.md). Don't expose it directly to the internet.

On an iPhone, the [Send to DebriPod shortcut](https://www.icloud.com/shortcuts/9b20434f0f454145be37f680275f1a44) sends shared links straight to DebriPod. After installing it, edit its **Text** action and enter the exact address you use for DebriPod.

## Controls

The same picture is in the app under **About → Binds**.

| Action | Wheel or touch | Keyboard |
| --- | --- | --- |
| Scroll | Turn the wheel | Q / E |
| Select | Tap the center | S |
| Back | Tap MENU | W |
| Jump to the playing item | Hold MENU | Hold Shift+W |
| Previous / next | Tap ◀◀ / ▶▶ | A / D |
| History / queue | Hold ◀◀ / ▶▶ | Hold Shift+A / Shift+D |
| Play or pause | Tap ▶II | Space |
| Now Playing | Hold ▶II | Hold Shift+Space |
| Item actions | Hold the center, then slide | Hold Shift+S |
| Lyrics | Pull from the left | Shift+A, then S |
| Info panel | Pull from the right | Shift+D, then S |
| Fullscreen | Swipe down on MENU | Shift+W, then S |
| Random item | Swipe up on ▶II | Shift+Space, then S |
| Show or hide the pills | Double-tap the cover | C |

On Now Playing, turning the wheel changes the volume. Tap the center to seek instead.

For item actions, slide up to like, down to add to a playlist, right to play next, or left to play after.

## Search and downloads

Type in the search row to search every source at once. Results can be narrowed with filters such as `source:`, `type:`, `indexer:`, and `media:`. Put quotes around values that contain spaces.

Open a result, select files, and choose **Download selected**. Each queued file shows its progress in a circle on the left, then a check mark when it's done. The Tasks page shows the same for every download.

| Source | What you need |
| --- | --- |
| Torrents | An account with Real Debrid, AllDebrid, Premiumize, or TorBox |
| Soulseek | A Soulseek username and password |
| YouTube and other sites | yt-dlp, which is installed with DebriPod |

## Smart playlists

A smart playlist fills itself from rules. Create one in the app, remove the `#` in front of each rule you want to use, and save it.

```text
[name]
[any|all]{
#liked=("true"|"false")
#artist(is|not)=("artist 1", "artist 2")
#albumartist(is|not)=("artist 1", "artist 2")
#album(is|not)=("album 1", "album 2")
#genre(is|not)=("genre 1", "genre 2")
#folder(is|not)=("/dir1", "/dir2")
}
```

Playlists are saved in your library folder, under `DebriPod-Playlists` and `DebriPod-SmartPlaylists`.

## Connect other services

**Last.fm:** choose **Services → Connect Last.fm** and approve DebriPod. You don't need an API key.

**AI clients (MCP):** turn on the server under **Services → MCP**, then choose **Reset MCP token** there to copy a new token. Connect your client to `/mcp` on DebriPod's address with that token. The client can search, browse your library, start and follow downloads, and edit playlists.

## Your data and security

- Accounts, settings, the library index, logs, and caches are stored in your user folder, not in the program folder: `%APPDATA%\DebriPod` on Windows, `~/Library/Application Support/DebriPod` on macOS, and `~/.config/debripod` on Linux. The database there is `debripod.sqlite3`. Set `DEBRIPOD_DATA_DIR` to use another folder.
- Passwords and tokens for connected services are stored in your operating system's keyring, not in the database. DebriPod won't save them without a secure keyring.
- To back up, stop DebriPod and copy the database. Back up the keyring entries separately with your system's own tools.
- Use a strong password for the owner account. If a token ever ends up in a screenshot, chat, or issue, replace it.

## Troubleshooting

**The page doesn't open.** Check that the terminal still says DebriPod is running. If you chose another port with `--port` or `DEBRIPOD_PORT`, use that one.

**The installer says a command is missing.** Close the terminal, open a new one, and run the install command again.

**ffmpeg or ffprobe is missing.** Run `ffmpeg -version` in a new terminal. If that fails, run the installer again or enter the full paths in the app's settings.

**A Python package is missing.** Reinstall the dependencies from the `debripod` folder.

```powershell
# Windows
.\.debripod-venv\Scripts\Activate.ps1
python -m pip install -r requirements.txt
```

```sh
# macOS and Linux
. .debripod-venv/bin/activate
python -m pip install -r requirements.txt
```

**Soulseek doesn't connect.** Check the username and password. If the listening port is blocked or already in use, choose another one.

**Debrid downloads don't start.** Check that the provider's token is set and the account is active. Then try another torrent, because not every release is available from every provider.

**YouTube fails.** Sites change often. Update DebriPod first. If that doesn't help, activate the environment as shown above, run `python -m pip install --upgrade "yt-dlp[default]"`, and restart DebriPod.

**Remote access fails.** Make sure DebriPod opens on its own computer first, then go through the [remote access guide](install/remote_access.md).

## Development

DebriPod is a Python (aiohttp) server with a plain JavaScript interface. The glass effects come from [sfgl](https://github.com/JoeDoe56/sfgl). See the [architecture notes](docs/architecture.md) for the code layout, data storage, and tests, and the [changelog](CHANGELOG.md) for what's new.

## License

DebriPod is licensed under `GPL-3.0-or-later`. See [LICENSE](LICENSE). The Soulseek library it uses is also GPL, so distributed copies must stay under GPL terms, which allow commercial use.

| Component | Used for | License |
| --- | --- | --- |
| aiohttp | Web server and HTTP client | Apache 2.0 |
| aioslsk | Soulseek | GPL 3.0 or later |
| yt-dlp | YouTube and other sites | Unlicense |
| yt-dlp-ejs | YouTube challenge solver | Unlicense, MIT and ISC |
| Deno | JavaScript runtime for the solver | MIT |
| webauthn | Passkeys | BSD 3-Clause |
| keyring | Secret storage | MIT |
| pywebpush | Notifications | MIT |
| ffmpeg and ffprobe | Media conversion and metadata | Depends on the installed build |

You are responsible for following the terms of the services you connect, and for only downloading or streaming media you are allowed to access.
