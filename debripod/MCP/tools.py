"""The tools MCP clients see. Results are short, paged and sent once, as compact JSON text."""
from __future__ import annotations

import asyncio
import os
import threading
import time
import uuid
from typing import Any

from ..playback.state import media_progress_for, playback_snapshot_public
from ..storage.media_likes import list_media_likes
from .library import LibraryView, compact, duration_label, page, short_id, song_row, text_matches, video_row
from .playlists import FIELDS, PlaylistError, Playlists
from .search import SOURCES, SearchStore, result_row, size_label

SEARCHES = SearchStore()
SECTIONS = ("overview", "artists", "albums", "songs", "genres", "playlists", "movies", "shows", "episodes", "videos", "folders", "liked")
QUALITIES = ("best", "2160p", "1440p", "1080p", "720p", "480p", "360p", "audio")
FINISHED = {"done", "error", "canceled"}
MAX_PAGE = 100
MAX_PLAYLIST_FILES = 200


class ToolError(ValueError):
    """A problem the client can act on; the message says how."""


def _integer(args: dict, key: str, default: int, low: int, high: int) -> int:
    try:
        return max(low, min(high, int(args.get(key, default))))
    except (TypeError, ValueError):
        raise ToolError(f'"{key}" must be a whole number.') from None


def _strings(args: dict, key: str, allowed: Any = None) -> list[str]:
    value = args.get(key) or []
    values = [str(item).strip() for item in (value if isinstance(value, list) else [value]) if str(item).strip()]
    wrong = [item for item in values if allowed and item not in allowed]
    if wrong:
        raise ToolError(f'Unknown {key}: {", ".join(wrong)}. Use: {", ".join(allowed)}.')
    return values


def _text(args: dict, key: str, required: bool = False) -> str:
    value = str(args.get(key) if args.get(key) is not None else "").strip()
    if required and not value:
        raise ToolError(f'"{key}" is required.')
    return value


def _paging(args: dict, default: int) -> tuple[int, int]:
    return _integer(args, "limit", default, 1, MAX_PAGE), _integer(args, "offset", 0, 0, 10 ** 9)


def _percent(done: Any, total: Any) -> int | None:
    return min(100, int(100 * int(done or 0) / int(total))) if int(total or 0) > 0 else None


class Tools:
    """One client call, acting as one user."""

    def __init__(self, runtime: Any, http: Any):
        self.runtime = runtime
        self.http = http
        self.building = False

    async def call(self, name: str, args: dict) -> dict[str, Any]:
        if name not in HANDLERS:
            raise ToolError(f'Unknown tool "{name}". Use: {", ".join(HANDLERS)}.')
        try:
            out = await HANDLERS[name](self, args)
        except PlaylistError as exc:
            raise ToolError(str(exc)) from exc
        if self.building:
            out["indexing"] = "The library is still being indexed, so some items may be missing."
        return out

    # Library

    def _roots(self) -> list[tuple]:
        from . import routes as server
        return list(server.roots(self.runtime.user_id))

    async def _view(self) -> LibraryView:
        from .. import runtime_routes
        user_id = self.runtime.user_id
        data, self.building = await runtime_routes._aggregate_metadata_cached(user_id, runtime_routes._user_library_versions(user_id))
        return LibraryView(data, roots=[(root[0], root[1]) for root in self._roots()],
                           progress=lambda root_id, rel: media_progress_for(root_id, rel, self.runtime.playback))

    async def _playlists(self) -> Playlists:
        view = await self._view()
        lastfm = self.runtime.lastfm
        return await asyncio.to_thread(Playlists, self._roots(), view, lastfm.is_loved if lastfm else None)

    def _liked(self, query: str) -> list[dict[str, Any]]:
        rows = []
        for like in list_media_likes(self.runtime.user_id):
            kind = "song" if like.get("media_type") == "music" else "video"
            row = compact({"id": short_id(kind, like.get("root_id"), like.get("rel")) if like.get("rel") else "", "kind": like.get("media_type"),
                           "title": like.get("title") or os.path.basename(str(like.get("rel") or "")), "artist": like.get("artist"), "album": like.get("album")})
            if text_matches(query, row.get("title"), row.get("artist"), row.get("album")):
                rows.append(row)
        return rows

    async def library(self, args: dict) -> dict[str, Any]:
        section = _text(args, "section") or "overview"
        _strings({"section": section}, "section", SECTIONS)
        limit, offset = _paging(args, 25)
        given = {key: _text(args, key) for key in ("query", "artist", "album", "genre", "show", "path")}
        season = _integer(args, "season", 0, 0, 10 ** 6) if args.get("season") is not None else None
        takes = {"artists": ("query",), "genres": ("query",), "albums": ("query", "artist", "genre"), "songs": ("query", "artist", "album", "genre"),
                 "movies": ("query",), "shows": ("query",), "episodes": ("query", "show"), "videos": ("query",), "folders": ("query", "path"),
                 "liked": ("query",), "playlists": ("query",), "overview": ()}[section]
        extra = [key for key, value in given.items() if value and key not in takes]
        if season is not None and section != "episodes":
            extra.append("season")
        if extra:
            raise ToolError(f'"{section}" does not take: {", ".join(extra)}. It takes: {", ".join(takes) or "nothing"}.')
        filters = {key: given[key] for key in takes}
        lists = await self._playlists() if section in {"playlists", "overview"} else None
        view = lists.view if lists else await self._view()

        def read() -> Any:
            if section == "overview":
                return {"artists": len(view.artists()), "albums": len(view.albums()), "songs": len(view.tracks), "genres": len(view.genres()),
                        "playlists": len(lists.list()), "movies": len(view.movies), "shows": len(view.show_data),
                        "episodes": len(view.episodes()), "videos": len(view.videos), "liked": len(self._liked("")), "folders": len(view.roots)}
            if section == "playlists":
                return [row for row in lists.list() if text_matches(given["query"], row["name"])]
            if section == "liked":
                return self._liked(given["query"])
            if section == "episodes":
                return view.episodes(**filters, season=season)
            return {"artists": view.artists, "genres": view.genres, "albums": view.albums, "songs": view.songs, "movies": view.movie_rows,
                    "shows": view.shows, "videos": view.video_rows, "folders": view.folders}[section](**filters)

        rows = await asyncio.to_thread(read)
        if section == "overview":
            return {"counts": rows}
        if rows is None:
            raise ToolError(f'No folder "{given["path"]}". Read section "folders" without a path to see the library folders.')
        if section == "episodes" and given["show"] and view.find_show(given["show"]) is None:
            raise ToolError(f'No single show matches "{given["show"]}". Read section "shows" for the exact names.')
        return {"section": section, **page(rows, limit, offset)}

    async def details(self, args: dict) -> dict[str, Any]:
        ident = _text(args, "id", True)
        limit, offset = _paging(args, 25)
        found = SEARCHES.find(self.runtime.user_id, ident)
        if found is not None and found.get("source") != "library":
            provider = found.get("provider_data") or {}
            files = [compact({"number": number, "name": item.get("name"), "size": size_label(item.get("size")), "duration": duration_label(item.get("duration"))})
                     for number, item in enumerate(found.get("files") or [], 1)]
            out = {**result_row(found), **compact({"url": found.get("canonical_url"), "about": str(found.get("subtitle") or "")[:300],
                                                   "indexers": provider.get("indexer_labels"), "leechers": provider.get("leechers")})}
            if files:
                out["file_list"] = page(files, limit, offset)
            return out
        view = await self._view()

        def read() -> dict[str, Any] | None:
            if ident.startswith("album:"):
                tracks = view.tracks_for(ident)
                return {"id": ident, "album": tracks[0].get("album"), "artist": tracks[0].get("artist"),
                        "songs": page([song_row(track) for track in tracks], limit, offset)} if tracks else None
            record = view.record_for(ident)
            if record is None:
                return None
            row = song_row(record) if ident.startswith("song:") else video_row(record, view.progress)
            root = dict(view.roots).get(str(record.get("root_id") or ""), "")
            more = {key: record.get(key) for key in ("album_artist", "disc", "genre", "year", "codec", "bit_depth", "sample_rate", "bitrate", "container", "resolution")}
            return compact({**more, **row, "size": size_label(record.get("size") or record.get("file_size")), "file": f"{root}/{record.get('rel')}"})

        out = await asyncio.to_thread(read)
        if out is None:
            raise ToolError(f'Nothing found for id "{ident}". Search ids expire after 30 minutes without use: search again and use a new id.')
        return out

    # Search and downloads

    async def search(self, args: dict) -> dict[str, Any]:
        query = _text(args, "query", True)
        sources = _strings(args, "sources", tuple(SOURCES))
        kinds = _strings(args, "kinds")
        limit, offset = _paging(args, 12)
        session = SEARCHES.open(self.runtime, query, sources)
        await session.wait(_integer(args, "wait_seconds", 12, 0, 50))
        out = {"query": query, **session.results(limit=limit, offset=offset, kinds=kinds)}
        if any(state["status"] == "searching" for state in out["sources"].values()):
            out["note"] = "Some sources are still searching. Repeat the same call to get their results; use offset to continue."
        return out

    async def download(self, args: dict) -> dict[str, Any]:
        ident = _text(args, "id", True)
        quality = (_strings(args, "quality", QUALITIES) or [""])[0]
        numbers = args.get("files") or []
        found = SEARCHES.find(self.runtime.user_id, ident)
        if found is None:
            if ident.partition(":")[0] in {"song", "album", "video"}:
                raise ToolError("That item is already in the library.")
            raise ToolError(f'No search result "{ident}". Ids expire after 30 minutes without use: search again and use a new id.')
        source = found.get("source")
        if source == "library":
            raise ToolError("That item is already in the library.")
        if numbers and source != "soulseek":
            raise ToolError('"files" only works for Soulseek folders.')
        if quality and source != "youtube":
            raise ToolError('"quality" only works for YouTube results.')
        try:
            start = {"torrent": self._torrent, "soulseek": self._soulseek, "youtube": self._youtube}[source]
            out = await start(found, *([numbers] if source == "soulseek" else [quality] if source == "youtube" else []))
        except ToolError:
            raise
        except Exception as exc:
            raise ToolError(f"The download did not start: {str(exc)[:300] or type(exc).__name__}") from exc
        return compact({"started": result_row(found)["title"], "download_id": str(out["task_id"])[:12], "files": out.get("files"), "note": out.get("note")})

    async def _torrent(self, row: dict) -> dict[str, Any]:
        from . import routes as server
        from ..Services.torrent_sources import TorrentHit
        provider = row.get("provider_data") or {}
        magnet = str(provider.get("magnet") or "")
        if not magnet and provider.get("infohash"):
            magnet = "magnet:?xt=urn:btih:" + str(provider["infohash"])
        for source_id in [] if magnet else provider.get("indexer_ids") or []:
            adapter = (self.runtime.search_runtime.torrent_adapters or {}).get(str(source_id))
            if callable(getattr(adapter, "resolve", None)):
                hit = await adapter.resolve(TorrentHit(
                    source_id=str(source_id), source_label=str(getattr(adapter, "source_label", source_id)), title=str(row.get("title") or "Torrent"),
                    infohash="", magnet="", torrent_url=str(provider.get("torrent_url") or ""),
                    source_record_id=str(provider.get("source_record_id") or ""), extra=dict(provider.get("extra") or {})))
                magnet = str(hit.magnet or "") or ("magnet:?xt=urn:btih:" + hit.infohash if hit.infohash else "")
                if magnet:
                    break
        if not magnet:
            raise ToolError("This torrent has no magnet link. Choose another result.")
        out = await server._mcp_start_debrid_download(str(row.get("title") or "Torrent"), magnet, self.http, self.runtime)
        return {**out, "files": out.get("selected_file_count")}

    async def _soulseek(self, row: dict, numbers: Any) -> dict[str, Any]:
        from . import routes as server
        files = list(row.get("files") or [])
        if numbers:
            try:
                wanted = {int(number) for number in numbers}
            except (TypeError, ValueError):
                raise ToolError('"files" must be a list of file numbers from debripod_details.') from None
            if not wanted <= set(range(1, len(files) + 1)):
                raise ToolError(f"This folder has files 1 to {len(files)}.")
            files = [item for number, item in enumerate(files, 1) if number in wanted]
        provider = row.get("provider_data") or {}
        out = await server._mcp_start_slsk_download(str(provider.get("user") or ""), str(provider.get("directory") or ""), files, self.runtime, str(row.get("title") or ""))
        return {**out, "files": out.get("file_count")}

    async def _youtube(self, row: dict, quality: str) -> dict[str, Any]:
        from . import routes as server
        from ..runtime_youtube_downloads import youtube_worker
        from ..Services.safe_outbound import validate_ytdlp_target
        from ..Services.ytdlp_runner import run_flat_entries_async
        kind = str(row.get("kind") or "")
        if kind in {"channel", "artist"}:
            raise ToolError("Channels and artists cannot be downloaded whole. Search for the videos, songs or playlists you want.")
        folder = str(self.runtime.settings.get("YOUTUBE_DOWNLOAD_DIR") or "").strip()
        if not folder:
            raise ToolError("No YouTube folder is set. The person has to pick one in DebriPod's Downloads settings.")
        server._mcp_refuse_disallowed_download(self.runtime, folder)
        url = await validate_ytdlp_target(self.http.session, str(row.get("canonical_url") or ""), timeout=25.0)
        audio = quality == "audio" or (not quality and kind in {"song", "album", "music_playlist", "podcast", "episode"})
        items, note = [(url, str(row.get("title") or "YouTube"))], ""
        if kind in {"album", "music_playlist", "podcast", "playlist"}:
            entries = await run_flat_entries_async(url, limit=MAX_PLAYLIST_FILES)
            items = [("https://www.youtube.com/watch?v=" + str(entry["id"]), str(entry.get("title") or entry["id"])) for entry in entries if entry.get("id")]
            if not items:
                raise ToolError("YouTube returned no videos for this playlist. It may be private or empty.")
            if len(items) >= MAX_PLAYLIST_FILES:
                note = f"Only the first {MAX_PLAYLIST_FILES} videos are downloaded."
        target = "audio" if audio else quality or "best"
        files = [{"file_id": f"quality-{target}-{number}", "name": title, "title": title, "ext": "m4a" if audio else "mp4", "quality_target": target,
                  "audio_extract": audio, "duration": 0, "media": "audio" if audio else "video", "source_url": link, "url": link, "total": 0, "done": 0,
                  "speed": 0.0, "state": "queued", "error": "", "paused": False, "canceled": False, "out_path": ""} for number, (link, title) in enumerate(items)]
        task_id, title = uuid.uuid4().hex, str(row.get("title") or "YouTube")
        task_dir = os.path.join(folder, server.sanitize_folder_name(f"{time.strftime('%Y%m%d_%H%M%S')}_{server.sanitize_folder_name(title)}_{task_id[:6]}"))
        await asyncio.to_thread(os.makedirs, task_dir, exist_ok=True)
        task = server.Task(id=task_id, title=title, magnet=url, task_dir=task_dir, owner_user_id=self.runtime.user_id, source="youtube", source_url=url,
                           state="queued", message="Queued", youtube_files=files)
        with server.TASKS_LOCK:
            server.TASKS[task_id] = task
        await asyncio.to_thread(server.save_task_metadata, task, original_result_title=title, remote_files=files,
                                selected_file_ids=[item["file_id"] for item in files], version=str(server.VERSION))
        threading.Thread(target=youtube_worker, args=(task_id,), daemon=True).start()
        return {"task_id": task_id, "files": len(files), "note": note}

    def _tasks(self) -> list[Any]:
        from ..Tasks.manager import list_tasks_for_user
        return sorted(list_tasks_for_user(self.runtime.user_id), key=lambda task: -float(task.created or 0))

    def _task(self, wanted: str) -> Any:
        found = [task for task in self._tasks() if len(wanted) >= 6 and task.id.startswith(wanted)]
        if len(found) != 1:
            raise ToolError(f'No download "{wanted}". Use an id from debripod_downloads.')
        return found[0]

    @staticmethod
    def _task_row(task: Any) -> dict[str, Any]:
        state = "paused" if getattr(task, "paused", False) and task.state not in FINISHED else task.state
        return compact({"id": task.id[:12], "title": task.title, "source": "torrents" if task.source == "debrid" else task.source, "state": state,
                        "percent": 100 if state == "done" else _percent(task.overall_done, task.overall_total),
                        "size": size_label(task.overall_total), "message": str(task.message or "")[:160]})

    async def downloads(self, args: dict) -> dict[str, Any]:
        limit, offset = _paging(args, 15)
        wanted = _text(args, "id")
        if wanted:
            task = self._task(wanted)
            files = {"soulseek": task.slsk_files, "youtube": getattr(task, "youtube_files", [])}.get(str(task.source), getattr(task, "debrid_files", []))
            rows = [compact({"name": item.get("name"), "state": item.get("state"), "percent": _percent(item.get("done"), item.get("total")),
                             "size": size_label(item.get("total")), "error": str(item.get("error") or "")[:160]}) for item in files or [] if isinstance(item, dict)]
            return {**self._task_row(task), "files": page(rows, limit, offset)}
        state = (_strings(args, "state", ("active", "finished", "failed")) or [""])[0]
        keep = {"": lambda task: True, "active": lambda task: task.state not in FINISHED, "finished": lambda task: task.state == "done",
                "failed": lambda task: task.state == "error"}[state]
        return page([self._task_row(task) for task in self._tasks() if keep(task)], limit, offset)

    async def control_download(self, args: dict) -> dict[str, Any]:
        from ..Tasks import manager
        task = self._task(_text(args, "id", True))
        action = _text(args, "action", True)
        _strings({"action": action}, "action", ("pause", "resume", "cancel"))
        if not {"pause": manager.pause_task, "resume": manager.resume_task, "cancel": manager.cancel_task}[action](task.id):
            raise ToolError(f'Could not {action} this download: its state is "{task.state}".')
        return self._task_row(task)

    async def recent(self, args: dict) -> dict[str, Any]:
        limit, offset = _paging(args, 15)
        media = (_strings(args, "media", ("audio", "video")) or [""])[0]
        snapshot = await asyncio.to_thread(playback_snapshot_public, self.runtime.playback)

        def row(item: dict) -> dict[str, Any]:
            kind = "video" if item.get("media") == "video" else "song"
            at = float(item.get("ts") or 0)
            return compact({"id": short_id(kind, item.get("root_id"), item.get("rel")) if item.get("rel") else "", "media": item.get("media"),
                            "title": item.get("title") or item.get("label"), "artist": item.get("artist"), "album": item.get("album"),
                            "position": duration_label(item.get("position")), "duration": duration_label(item.get("duration")),
                            "played": time.strftime("%Y-%m-%d %H:%M", time.localtime(at)) if at else ""})

        out = page([row(item) for item in snapshot.get("recent") or [] if not media or item.get("media") == media], limit, offset)
        now = snapshot.get("now")
        return {**({"now_playing": row(now)} if now and now.get("playing") else {}), **out}

    # Playlists

    async def playlist(self, args: dict) -> dict[str, Any]:
        wanted, (limit, offset) = _text(args, "playlist", True), _paging(args, 50)
        out = await asyncio.to_thread((await self._playlists()).read, wanted)
        return {**out, "songs": page(out["songs"], limit, offset)}

    async def create_playlist(self, args: dict) -> dict[str, Any]:
        name, items = _text(args, "name", True), _strings(args, "items")
        lists = await self._playlists()
        if items and not (await asyncio.to_thread(lists._resolve, items))[0]:
            raise ToolError("None of these ids are in the library, so no playlist was made. Use song, video or album ids.")
        made = await asyncio.to_thread(lists.create, name, _text(args, "library_folder"))
        return await asyncio.to_thread(lists.change, made["id"], items) if items else {"playlist": made}

    async def edit_playlist(self, args: dict) -> dict[str, Any]:
        wanted, action, items = _text(args, "playlist", True), _text(args, "action", True), _strings(args, "items")
        _strings({"action": action}, "action", ("add", "remove"))
        if not items:
            raise ToolError('"items" needs at least one song, video or album id.')
        return await asyncio.to_thread((await self._playlists()).change, wanted, items, remove=action == "remove")

    async def smart_playlist(self, args: dict) -> dict[str, Any]:
        rules = {"match": args.get("match") or "all", "rules": args.get("rules")}
        return await asyncio.to_thread((await self._playlists()).save_smart, _text(args, "name", True), rules, _text(args, "library_folder"),
                                       replace=args.get("replace") is True)


def _string(description: str, choices: Any = None) -> dict[str, Any]:
    return {"type": "string", "description": description, **({"enum": list(choices)} if choices else {})}


def _list(description: str, choices: Any = None) -> dict[str, Any]:
    return {"type": "array", "items": {"type": "string", **({"enum": list(choices)} if choices else {})}, "description": description}


def _paged(default: int) -> dict[str, Any]:
    return {"limit": {"type": "integer", "minimum": 1, "maximum": MAX_PAGE, "default": default, "description": "Rows per page."},
            "offset": {"type": "integer", "minimum": 0, "default": 0, "description": "Where to continue: next_offset of the previous page."}}


def _tool(name: str, title: str, description: str, properties: dict, required: tuple = (), *, reads: bool = False, destructive: bool = False, outside: bool = False) -> dict:
    return {"name": "debripod_" + name, "title": title, "description": description,
            "inputSchema": {"type": "object", "properties": properties, "required": list(required), "additionalProperties": False},
            "annotations": {"title": title, "readOnlyHint": reads, "destructiveHint": destructive, "idempotentHint": reads, "openWorldHint": outside}}


_ITEMS = "Song, video or album ids from debripod_library or debripod_search. An album id stands for all its songs."
_SPECS = [
    (Tools.search, _tool("search", "Search", "Search the library, YouTube, Soulseek and torrents at once. Rows from the sources take turns. Library rows are already owned; pass other ids to debripod_download.", {
        "query": _string("What to look for, for example an artist and album."),
        "sources": _list("Only these sources. Default: all.", SOURCES),
        "kinds": _list("Only these kinds, for example song, album, folder, torrent, video, playlist."),
        "wait_seconds": {"type": "integer", "minimum": 0, "maximum": 50, "default": 12, "description": "How long to wait for slow sources."}, **_paged(12)},
        ("query",), reads=True, outside=True)),
    (Tools.library, _tool("library", "Library", "Browse what the person owns, by section. Start with overview for counts.", {
        "section": _string("Which part of the library.", SECTIONS), "query": _string("Only rows containing these words."),
        "artist": _string("Exact artist name, for albums and songs."), "album": _string("Exact album name, for songs."),
        "genre": _string("Exact genre name, for albums and songs."), "show": _string("Show name, for episodes."),
        "season": {"type": "integer", "minimum": 0, "description": "Season number, for episodes. 0 is specials."},
        "path": _string("Folder to open, as given by section folders."), **_paged(25)}, ("section",), reads=True)),
    (Tools.details, _tool("details", "Details", "Everything about one id: an album's songs, a file's format, or the file list of a Soulseek folder.", {
        "id": _string("An id from debripod_library or debripod_search."), **_paged(25)}, ("id",), reads=True)),
    (Tools.download, _tool("download", "Download", "Download one search result into the library.", {
        "id": _string("An id from debripod_search."),
        "quality": _string("YouTube only. Default: audio for music, otherwise best.", QUALITIES),
        "files": {"type": "array", "items": {"type": "integer", "minimum": 1}, "description": "Soulseek only: file numbers from debripod_details. Default: the whole folder."}},
        ("id",), outside=True)),
    (Tools.downloads, _tool("downloads", "Downloads", "List downloads, newest first, or one download with its files.", {
        "id": _string("A download id, to see its files."), "state": _string("Only these downloads.", ("active", "finished", "failed")), **_paged(15)}, reads=True)),
    (Tools.control_download, _tool("control_download", "Control download", "Pause, resume or cancel a download.", {
        "id": _string("A download id."), "action": _string("What to do.", ("pause", "resume", "cancel"))}, ("id", "action"), destructive=True)),
    (Tools.recent, _tool("recent", "Recently played", "What the person is playing and has recently listened to or watched.", {
        "media": _string("Only this kind.", ("audio", "video")), **_paged(15)}, reads=True)),
    (Tools.playlist, _tool("playlist", "Read playlist", "The songs in one playlist, and the rules if it is a smart playlist.", {
        "playlist": _string("Playlist name or id."), **_paged(50)}, ("playlist",), reads=True)),
    (Tools.create_playlist, _tool("create_playlist", "Create playlist", "Make a playlist, optionally with songs and whole albums in it.", {
        "name": _string("Name of the new playlist."), "items": _list(_ITEMS),
        "library_folder": _string("Library folder to keep it in. Default: the one with the most songs. A playlist only holds files from its own folder.")}, ("name",))),
    (Tools.edit_playlist, _tool("edit_playlist", "Edit playlist", "Add songs or whole albums to a playlist, or remove them. Files are never deleted.", {
        "playlist": _string("Playlist name or id."), "action": _string("What to do.", ("add", "remove")), "items": _list(_ITEMS)},
        ("playlist", "action", "items"), destructive=True)),
    (Tools.smart_playlist, _tool("smart_playlist", "Save smart playlist", "Make a playlist that fills itself from rules, or replace an existing one's rules. Returns how many songs match.", {
        "name": _string("Name of the smart playlist."), "match": _string("Whether songs must match all rules or any. Default: all.", ("all", "any")),
        "rules": {"type": "array", "minItems": 1, "description": 'Rules like {"field":"genre","op":"is","values":["Metal","Rock"]}; several values mean any of them. Names must be exact. A rule can also be a group: {"match":"any","rules":[...]}.',
                  "items": {"type": "object", "properties": {
                      "field": _string("What to compare. liked takes true or false.", FIELDS), "op": _string("Default: is.", ("is", "not")),
                      "values": _list("Exact values."), "match": _string("For a group.", ("all", "any")),
                      "rules": {"type": "array", "items": {"type": "object"}, "description": "For a group."}}}},
        "library_folder": _string("Library folder to keep it in. Default: the one with the most songs."),
        "replace": {"type": "boolean", "default": False, "description": "Replace the rules of the existing smart playlist with this name."}},
        ("name", "rules"), destructive=True)),
]
HANDLERS = {spec["name"]: handler for handler, spec in _SPECS}
TOOLS = [spec for _handler, spec in _SPECS]
