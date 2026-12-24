"""Compact library views for MCP clients: the same sections the app shows, as short rows with stable ids.

Everything here works on the app's aggregated library data and does no I/O.
"""
from __future__ import annotations

import hashlib
import os
import unicodedata
from typing import Any, Callable, Iterable

Progress = Callable[[str, str], dict]


def short_id(prefix: str, *parts: Any) -> str:
    raw = "\x1f".join(str(part or "") for part in parts)
    return f"{prefix}:{hashlib.sha1(raw.encode('utf-8', 'surrogatepass')).hexdigest()[:12]}"


def fold(value: Any) -> str:
    """Lower case without accents, so "bjork" finds "Björk"."""
    text = unicodedata.normalize("NFKD", str(value or ""))
    return "".join(ch for ch in text if not unicodedata.combining(ch)).casefold().strip()


def text_matches(query: str, *values: Any) -> bool:
    words = fold(query).split()
    if not words:
        return True
    haystack = " ".join(fold(value) for value in values)
    return all(word in haystack for word in words)


def compact(row: dict[str, Any]) -> dict[str, Any]:
    """Drop unknown values instead of sending empty fields."""
    return {key: value for key, value in row.items() if value not in (None, "", [], {})}


def duration_label(seconds: Any) -> str:
    try:
        total = int(round(float(seconds or 0)))
    except (TypeError, ValueError):
        return ""
    if total <= 0:
        return ""
    hours, rest = divmod(total, 3600)
    minutes, secs = divmod(rest, 60)
    return f"{hours}:{minutes:02d}:{secs:02d}" if hours else f"{minutes}:{secs:02d}"


def page(rows: list[dict[str, Any]], limit: int, offset: int = 0) -> dict[str, Any]:
    start = max(0, int(offset))
    items = rows[start:start + max(1, int(limit))]
    out: dict[str, Any] = {"total": len(rows), "offset": start, "items": items}
    if start + len(items) < len(rows):
        out["next_offset"] = start + len(items)
    return out


def _number(value: Any) -> int:
    digits = str(value or "").split("/")[0].strip()
    return int(digits) if digits.isdecimal() else 0


def _clean(value: Any) -> str:
    return str(value or "").strip()


def song_id(track: dict) -> str:
    return short_id("song", track.get("root_id"), track.get("rel"))


def video_id(record: dict) -> str:
    return short_id("video", record.get("root_id"), record.get("rel"))


def album_id(artist: Any, album: Any) -> str:
    return short_id("album", _clean(artist), _clean(album))


def song_title(track: dict) -> str:
    return _clean(track.get("title") or track.get("name")) or os.path.basename(str(track.get("rel") or "")) or "Track"


def song_row(track: dict) -> dict[str, Any]:
    return compact({
        "id": song_id(track),
        "title": song_title(track),
        "artist": _clean(track.get("artist")),
        "album": _clean(track.get("album")),
        "track": _number(track.get("track")),
        "duration": duration_label(track.get("duration")),
    })


def video_row(record: dict, progress: Progress | None = None) -> dict[str, Any]:
    parsed = record.get("parse") if isinstance(record.get("parse"), dict) else {}
    seen = (progress(str(record.get("root_id") or ""), str(record.get("rel") or "")) or {}) if progress else {}
    return compact({
        "id": video_id(record),
        "title": _clean(parsed.get("episode_title") or parsed.get("title") or record.get("title") or record.get("name")) or "Video",
        "show": _clean(parsed.get("show_title")),
        "season": parsed.get("season"),
        "episode": parsed.get("episode"),
        "year": parsed.get("year"),
        "duration": duration_label(record.get("duration")),
        "quality": _clean(record.get("quality") or parsed.get("quality")),
        "watched_percent": int(seen.get("completion_percent") or record.get("completion_percent") or 0),
    })


class LibraryView:
    """Read-only sections over the app's aggregated library data."""

    def __init__(self, data: dict[str, Any], *, roots: Iterable[tuple[str, str]] = (), progress: Progress | None = None):
        self.tracks = [item for item in data.get("tracks") or [] if isinstance(item, dict)]
        self.movies = [item for item in data.get("movies") or [] if isinstance(item, dict)]
        self.videos = [item for item in data.get("videos") or [] if isinstance(item, dict)]
        self.show_data = [item for item in data.get("shows") or [] if isinstance(item, dict)]
        self.roots = [(str(root_id), str(name)) for root_id, name in roots]
        self.progress = progress

    # Music

    def find_tracks(self, *, query: str = "", artist: str = "", album: str = "", genre: str = "") -> list[dict]:
        """Songs in album order. The artist filter also matches the album artist."""
        found = [
            track for track in self.tracks
            if (not artist or fold(artist) in {fold(track.get("artist")), fold(track.get("album_artist"))})
            and (not album or fold(album) == fold(track.get("album")))
            and (not genre or fold(genre) == fold(track.get("genre")))
            and text_matches(query, song_title(track), track.get("artist"), track.get("album"))
        ]
        if artist or album:
            found.sort(key=lambda t: (fold(t.get("album")), _number(t.get("disc")), _number(t.get("track")), fold(song_title(t))))
        else:
            found.sort(key=lambda t: (fold(song_title(t)), fold(t.get("artist"))))
        return found

    def songs(self, **filters: str) -> list[dict[str, Any]]:
        return [song_row(track) for track in self.find_tracks(**filters)]

    def albums(self, *, query: str = "", artist: str = "", genre: str = "") -> list[dict[str, Any]]:
        groups: dict[tuple[str, str], list[dict]] = {}
        for track in self.find_tracks(artist=artist, genre=genre):
            if _clean(track.get("album")):
                groups.setdefault((_clean(track.get("artist")), _clean(track.get("album"))), []).append(track)
        rows = [
            compact({
                "id": album_id(*key), "title": key[1], "artist": key[0],
                "year": next((t.get("year") for t in tracks if t.get("year")), None),
                "songs": len(tracks),
                "duration": duration_label(sum(float(t.get("duration") or 0) for t in tracks)),
            })
            for key, tracks in groups.items() if text_matches(query, *key)
        ]
        return sorted(rows, key=lambda row: (fold(row["title"]), fold(row.get("artist"))))

    def _named(self, field: str, query: str) -> list[dict[str, Any]]:
        songs: dict[str, int] = {}
        albums: dict[str, set] = {}
        for track in self.tracks:
            name = _clean(track.get(field))
            if not name or not text_matches(query, name):
                continue
            songs[name] = songs.get(name, 0) + 1
            if _clean(track.get("album")):
                albums.setdefault(name, set()).add((_clean(track.get("artist")), _clean(track.get("album"))))
        return [{"name": name, "albums": len(albums.get(name, ())), "songs": songs[name]} for name in sorted(songs, key=fold)]

    def artists(self, *, query: str = "") -> list[dict[str, Any]]:
        return self._named("artist", query)

    def genres(self, *, query: str = "") -> list[dict[str, Any]]:
        return self._named("genre", query)

    # Video

    def _videos(self, records: list[dict], query: str) -> list[dict[str, Any]]:
        rows = [video_row(record, self.progress) for record in records]
        rows = [row for row in rows if text_matches(query, row["title"], row.get("show"), row.get("year"))]
        return sorted(rows, key=lambda row: fold(row["title"]))

    def movie_rows(self, *, query: str = "") -> list[dict[str, Any]]:
        return self._videos(self.movies, query)

    def video_rows(self, *, query: str = "") -> list[dict[str, Any]]:
        return self._videos(self.videos, query)

    def find_show(self, name: str) -> dict | None:
        wanted = fold(name)
        exact = [show for show in self.show_data if wanted in {fold(show.get("label")), fold(show.get("show_key"))}]
        if exact:
            return exact[0]
        partial = [show for show in self.show_data if text_matches(name, show.get("label"))] if wanted else []
        return partial[0] if len(partial) == 1 else None

    def shows(self, *, query: str = "") -> list[dict[str, Any]]:
        rows = []
        for show in self.show_data:
            if not text_matches(query, show.get("label")):
                continue
            episodes = [video_row(item, self.progress) for item in show.get("episodes") or [] if isinstance(item, dict)]
            seen = [int(item.get("watched_percent") or 0) for item in episodes]
            rows.append(compact({
                "name": _clean(show.get("label")) or "Show",
                "seasons": sorted({int(item.get("season") or 0) for item in episodes}),
                "episodes": len(episodes),
                "watched_percent": sum(seen) // len(seen) if seen else 0,
            }))
        return rows

    def episodes(self, *, query: str = "", show: str = "", season: int | None = None) -> list[dict[str, Any]]:
        if show:
            found = self.find_show(show)
            shows = [found] if found else []
        else:
            shows = self.show_data
        rows = []
        for item in shows:
            for record in item.get("episodes") or []:
                row = {**video_row(record, self.progress), "show": _clean(item.get("label"))}
                if season is not None and int(row.get("season") or 0) != int(season):
                    continue
                if text_matches(query, row["title"], row["show"]):
                    rows.append(row)
        return rows

    # Folders and lookup

    def _records(self) -> Iterable[tuple[str, dict]]:
        seen = set()
        groups = [("song", self.tracks), ("video", self.movies), ("video", self.videos)]
        groups += [("video", show.get("episodes") or []) for show in self.show_data]
        for kind, records in groups:
            for record in records:
                key = (str(record.get("root_id") or ""), str(record.get("rel") or ""))
                if key not in seen:
                    seen.add(key)
                    yield kind, record

    def folders(self, *, path: str = "", query: str = "") -> list[dict[str, Any]] | None:
        """Entries of one folder; path is "Root name/sub/folder". None when there is no such folder."""
        path = str(path or "").replace("\\", "/").strip("/")
        records = list(self._records())
        if not path:
            return [{"folder": name, "files": sum(str(r.get("root_id") or "") == root_id for _kind, r in records)}
                    for root_id, name in self.roots if text_matches(query, name)]
        root = next(((rid, name) for rid, name in self.roots if path == name or path.startswith(name + "/")), None)
        if root is None:
            return None
        inside = path[len(root[1]):].strip("/")
        prefix = inside + "/" if inside else ""
        folders: dict[str, int] = {}
        files = []
        for kind, record in records:
            rel = str(record.get("rel") or "").replace("\\", "/")
            if str(record.get("root_id") or "") != root[0] or not rel.startswith(prefix):
                continue
            head, slash, _rest = rel[len(prefix):].partition("/")
            if slash:
                folders[head] = folders.get(head, 0) + 1
            else:
                files.append({"id": song_id(record) if kind == "song" else video_id(record), "file": head})
        if inside and not folders and not files:
            return None
        rows = [{"folder": f"{root[1]}/{prefix}{name}", "files": folders[name]} for name in sorted(folders, key=fold)]
        rows += sorted(files, key=lambda row: fold(row["file"]))
        return [row for row in rows if text_matches(query, row.get("folder"), row.get("file"))]

    def tracks_for(self, item_id: str) -> list[dict]:
        """The songs behind a song or album id, in album order."""
        kind = str(item_id or "").partition(":")[0]
        if kind == "song":
            return [track for track in self.tracks if song_id(track) == item_id]
        if kind == "album":
            found = [t for t in self.tracks if _clean(t.get("album")) and album_id(t.get("artist"), t.get("album")) == item_id]
            return sorted(found, key=lambda t: (_number(t.get("disc")), _number(t.get("track")), fold(song_title(t))))
        return []

    def record_for(self, item_id: str) -> dict | None:
        """The library record behind a song or video id."""
        for kind, record in self._records():
            if (song_id(record) if kind == "song" else video_id(record)) == item_id:
                return record
        return None
