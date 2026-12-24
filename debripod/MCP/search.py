"""One search over every source for MCP clients: small pages, short ids, slow sources in the background."""
from __future__ import annotations

import asyncio
import html
import re
import time
import uuid
from collections import Counter
from typing import Any, Iterable

from ..Library.search_ranker import infer_query_intent, normalize_search_text, rank_combined_results
from ..Services.search.pipeline import SearchPipeline
from ..Services.search.providers import SearchContext
from .library import album_id, compact, duration_label, page, short_id

# Also the order in which sources take turns on a page.
SOURCES = {"library": "library_provider", "youtube": "ytdlp_provider", "soulseek": "soulseek_provider", "torrents": "torrent_provider"}
# Most results per source; 0 means no limit.
LIMIT_KEYS = {"youtube": "MCP_YOUTUBE_SEARCH_LIMIT", "soulseek": "MCP_SOULSEEK_SEARCH_LIMIT", "torrents": "MCP_TORRENT_SEARCH_LIMIT"}
SESSION_TTL_SECONDS = 1800
MAX_SESSIONS = 20
RETRY_FAILED_SECONDS = 10

_DISC_FOLDER = re.compile(r"^(cd|dis[ck]|vol(ume)?|side)?[\s._-]*\d{1,2}$", re.I)


def size_label(size: Any) -> str:
    value = float(size or 0)
    if value <= 0:
        return ""
    for unit in ("B", "KB", "MB", "GB"):
        if value < 1000:
            return f"{value:.0f} {unit}" if unit in {"B", "KB"} else f"{value:.1f} {unit}"
        value /= 1000
    return f"{value:.1f} TB"


def _text(value: Any) -> str:
    return " ".join(html.unescape(str(value or "")).split())


def public_id(row: dict[str, Any]) -> str:
    """Library songs, albums and videos get the ids the library tools use."""
    provider = row.get("provider_data") or {}
    if row.get("source") == "library":
        if row["kind"] == "song":
            return short_id("song", provider.get("root_id"), provider.get("rel"))
        if row["kind"] in {"movie", "episode", "video"}:
            return short_id("video", provider.get("root_id"), provider.get("rel"))
        if row["kind"] == "album":
            return album_id(row.get("artist"), row.get("album"))
        return short_id("library", row.get("result_id"))
    return short_id(str(row.get("source") or "result"), row.get("result_id"))


def _folder_title(directory: str) -> str:
    parts = [part for part in directory.replace("/", "\\").split("\\") if part]
    if len(parts) > 1 and _DISC_FOLDER.match(parts[-1]):
        return f"{parts[-2]} / {parts[-1]}"
    return parts[-1] if parts else ""


def _file_type(files: Iterable[dict[str, Any]]) -> str:
    kinds = Counter(str(item.get("name") or "").rpartition(".")[2].lower() for item in files if "." in str(item.get("name") or ""))
    for extra in ("jpg", "jpeg", "png", "txt", "log", "cue", "nfo", "m3u", "m3u8", "pdf"):
        kinds.pop(extra, None)
    return kinds.most_common(1)[0][0] if kinds else ""


def result_row(row: dict[str, Any]) -> dict[str, Any]:
    provider = row.get("provider_data") or {}
    source = str(row.get("source") or "")
    out: dict[str, Any] = {"id": public_id(row), "source": "torrents" if source == "torrent" else source, "kind": row.get("kind"), "title": _text(row.get("title"))}
    if source == "torrent":
        out.update(size=size_label(row.get("size")) or "unknown", seeders=int(provider.get("seeders") or 0))
        return out
    if source == "soulseek":
        files = row.get("files") or []
        out.update(kind="folder", title=_text(_folder_title(str(provider.get("directory") or ""))) or out["title"], user=provider.get("user"),
                   files=len(files), type=_file_type(files), size=size_label(row.get("size")))
        return compact(out)
    out.update(artist=_text(row.get("artist")), album=_text(row.get("album")), year=str(row.get("year") or ""), duration=duration_label(row.get("duration")))
    if source == "library":
        if not out["artist"]:
            out["about"] = _text(row.get("subtitle"))
    elif not out["artist"] and row.get("kind") in {"song", "music_video"}:
        out["artist"] = "unknown"
    return compact(out)


# YouTube kinds in the order they take turns; kinds not listed go just before channels.
YOUTUBE_KIND_TURNS = ("song", "album", "music_video", "video", "episode", "playlist")


def mix_kinds(rows: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """One row per kind in turn, best first. By name alone, an artist's fan channels would outrank every song."""
    groups: dict[str, list[dict[str, Any]]] = {}
    for row in rows:
        groups.setdefault(str(row.get("kind") or ""), []).append(row)

    def turn_of(kind: str) -> int:
        if kind in YOUTUBE_KIND_TURNS:
            return YOUTUBE_KIND_TURNS.index(kind)
        return len(YOUTUBE_KIND_TURNS) + (kind == "channel")

    queues = [groups[kind] for kind in sorted(groups, key=turn_of)]
    longest = max((len(queue) for queue in queues), default=0)
    return [queue[turn] for turn in range(longest) for queue in queues if turn < len(queue)]


class SearchSession:
    """One query. Each source runs on its own, so a slow one never holds back the rest."""

    def __init__(self, user_id: str, query: str, providers: dict[str, Any], settings: dict[str, Any]):
        self.user_id = user_id
        self.query = query
        self.providers = providers
        self.limits = {source: max(0, int(settings.get(key) or 0)) for source, key in LIMIT_KEYS.items()}
        # The sources read the app's limits; here they get the MCP ones, so they fetch no more than needed.
        self.settings = {**settings, "YOUTUBE_SEARCH_LIMIT": self.limits["youtube"], "TORRENT_SEARCH_MAX_RESULTS": self.limits["torrents"]}
        self.intent = infer_query_intent(query)
        self.used = time.monotonic()
        self.rows: dict[str, dict[str, Any]] = {}
        self.origin: dict[str, str] = {}
        self.state: dict[str, dict[str, Any]] = {}
        self.tasks: dict[str, asyncio.Task] = {}
        self._served: dict[tuple[str, ...], list[str]] = {}
        for source in providers:
            self._start(source)

    def _start(self, source: str) -> None:
        self.state[source] = {"found": {}, "ranked": None, "error": "", "finished": 0.0}
        self.tasks[source] = asyncio.create_task(self._run(source), name=f"mcp-search:{source}")

    async def _run(self, source: str) -> None:
        state = self.state[source]
        context = SearchContext(username=self.user_id, query=self.query, normalized_query=normalize_search_text(self.query),
                                intent=self.intent, settings=self.settings, search_id="mcp:" + uuid.uuid4().hex)
        try:
            async for event in SearchPipeline([self.providers[source]]).search_stream(self.query, context):
                if event.get("event") == "source":
                    for row in event.get("results") or []:
                        state["found"][row["result_id"]] = row
                    state["ranked"] = None
                    state["error"] = state["error"] or str(event.get("error") or "")
                elif event.get("event") == "done":
                    state["found"] = {row["result_id"]: row for row in event.get("results") or []}
                    state["ranked"] = list(state["found"].values())
        except Exception as exc:
            state["error"] = str(exc) or type(exc).__name__
        finally:
            state["finished"] = time.monotonic()

    def retry_failed(self) -> None:
        for source, state in self.state.items():
            if state["finished"] and state["error"] and not state["found"] and time.monotonic() - state["finished"] > RETRY_FAILED_SECONDS:
                self._start(source)

    async def wait(self, seconds: float) -> None:
        pending = [task for task in self.tasks.values() if not task.done()]
        if pending and seconds > 0:
            await asyncio.wait(pending, timeout=seconds)

    def _ranked(self, source: str) -> list[dict[str, Any]]:
        state = self.state[source]
        if state["ranked"] is None:
            state["ranked"] = rank_combined_results(list(state["found"].values()), self.query, intent=self.intent)
        return state["ranked"]

    def _order(self, kinds: tuple[str, ...]) -> list[str]:
        """Ids already sent keep their place; the rest follow, one per source in turn."""
        order = list(self._served.get(kinds, ()))
        seen = set(order)
        queues = []
        for source in self.providers:
            queue = []
            limit = self.limits.get(source, 0)
            room = limit - sum(self.origin.get(ident) == source for ident in order)
            ranked = self._ranked(source)
            for row in mix_kinds(ranked) if source == "youtube" else ranked:
                ident = public_id(row)
                self.rows[ident] = row
                self.origin.setdefault(ident, source)
                if limit and len(queue) >= room:
                    continue
                if ident not in seen and (not kinds or result_row(row)["kind"] in kinds):
                    seen.add(ident)
                    queue.append(ident)
            queues.append(queue)
        for turn in range(max((len(queue) for queue in queues), default=0)):
            order.extend(queue[turn] for queue in queues if turn < len(queue))
        return order

    def results(self, *, limit: int, offset: int = 0, kinds: Iterable[str] = ()) -> dict[str, Any]:
        key = tuple(sorted(set(kinds)))
        order = self._order(key)
        self._served[key] = order[:max(len(self._served.get(key, ())), offset + limit)]
        out = page([{"id": ident} for ident in order], limit, offset)
        out["items"] = [result_row(self.rows[item["id"]]) for item in out["items"]]
        out["sources"] = {
            source: compact({
                "status": "searching" if not state["finished"] else ("failed" if state["error"] and not state["found"] else "done"),
                "results": min(len(state["found"]), self.limits.get(source) or len(state["found"])),
                "error": _text(state["error"])[:200] if not state["found"] else "",
            })
            for source, state in self.state.items()
        }
        return out

    def close(self) -> None:
        for task in self.tasks.values():
            task.cancel()


class SearchStore:
    """Recent searches, so ids and further pages keep working without the client holding any data."""

    def __init__(self):
        self.sessions: dict[tuple, SearchSession] = {}

    def _prune(self) -> None:
        now = time.monotonic()
        by_age = sorted(self.sessions, key=lambda key: self.sessions[key].used)
        for index, key in enumerate(by_age):
            if now - self.sessions[key].used > SESSION_TTL_SECONDS or len(by_age) - index > MAX_SESSIONS:
                self.sessions.pop(key).close()

    def open(self, runtime: Any, query: str, sources: Iterable[str] = ()) -> SearchSession:
        chosen = [name for name in SOURCES if not sources or name in set(sources)]
        limits = tuple(int(runtime.settings.get(key) or 0) for key in LIMIT_KEYS.values())
        key = (runtime.user_id, normalize_search_text(query), tuple(chosen), limits)
        session = self.sessions.get(key)
        if session is None or time.monotonic() - session.used > SESSION_TTL_SECONDS:
            providers = {name: getattr(runtime.search_runtime, SOURCES[name], None) for name in chosen}
            session = SearchSession(runtime.user_id, query, {name: item for name, item in providers.items() if item is not None}, dict(runtime.settings))
            self.sessions[key] = session
        else:
            session.retry_failed()
        session.used = time.monotonic()
        self._prune()
        return session

    def find(self, user_id: str, ident: str) -> dict[str, Any] | None:
        for session in sorted(self.sessions.values(), key=lambda item: -item.used):
            if session.user_id == user_id and ident in session.rows:
                session.used = time.monotonic()
                return session.rows[ident]
        return None
