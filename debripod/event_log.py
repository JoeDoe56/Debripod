"""Shared event hub: categorised ring buffers, listeners and a logging bridge.

Nothing here prints. Output stays where it is today. A later terminal renderer can
subscribe to every event and use STYLE's ANSI codes directly.
"""

from __future__ import annotations

import asyncio
import logging
import math
import re
import threading
import time
from collections import deque
from typing import Any, Callable, Iterable

from .logging_setup import redact_text

CATEGORIES: tuple[str, ...] = ("perf", "backend", "ai", "tasks", "search", "playback", "auth", "errors")
LEVELS: tuple[str, ...] = ("debug", "info", "ok", "warn", "error")
RING_SIZE = 1000
MAX_MESSAGE = 2000
MAX_SOURCE = 120
MAX_FIELDS = 20
MAX_FIELD_KEY = 40
MAX_FIELD_TEXT = 500
MAX_QUERY_LIMIT = 1000

_SECRET_KEY = re.compile(r"(?i)password|passwd|token|secret|cookie|authorization|csrf|bearer|api_?key")

# Single shared style table. The frontend reads it from GET /api/logs/style.
STYLE: dict[str, Any] = {
    "categories": {
        "perf": {"label": "Performance", "key": "perf", "hex": "#bc8cff"},
        "backend": {"label": "Backend", "key": "backend", "hex": "#79c0ff"},
        "ai": {"label": "AI", "key": "ai", "hex": "#f778ba"},
        "tasks": {"label": "Tasks", "key": "tasks", "hex": "#ffa657"},
        "search": {"label": "Search", "key": "search", "hex": "#56d4dd"},
        "playback": {"label": "Playback", "key": "playback", "hex": "#7ee787"},
        "auth": {"label": "Auth", "key": "auth", "hex": "#e3b341"},
        "errors": {"label": "Errors", "key": "errors", "hex": "#f85149"},
    },
    "levels": {
        "debug": {"color": "gray", "hex": "#8b949e", "ansi": "\x1b[90m"},
        "info": {"color": "blue", "hex": "#58a6ff", "ansi": "\x1b[34m"},
        "ok": {"color": "green", "hex": "#3fb950", "ansi": "\x1b[32m"},
        "warn": {"color": "yellow", "hex": "#d29922", "ansi": "\x1b[33m"},
        "error": {"color": "red", "hex": "#f85149", "ansi": "\x1b[31m"},
    },
    "reset": "\x1b[0m",
}

NEUTRAL: dict[str, str] = {"color": "gray", "hex": "#c9d1d9", "ansi": "\x1b[37m"}
MID_MS = 200.0
SLOW_MS = 500.0

# Kind = what happened, inside one category. Kinds colour the label; levels colour the badge.
KINDS: dict[str, dict[str, dict[str, str]]] = {
    "backend": {
        "access": {"color": "bright-blue", "hex": "#79c0ff", "ansi": "\x1b[94m"},
        "startup": {"color": "cyan", "hex": "#56d4dd", "ansi": "\x1b[36m"},
        "internal": {"color": "gray", "hex": "#8b949e", "ansi": "\x1b[90m"},
    },
    "perf": {
        "fps": {"color": "bright-green", "hex": "#7ee787", "ansi": "\x1b[92m"},
        "long-frame": {"color": "orange", "hex": "#ffa657", "ansi": "\x1b[38;5;215m"},
        "api-timing": {"color": "bright-blue", "hex": "#79c0ff", "ansi": "\x1b[94m"},
        "memory": {"color": "magenta", "hex": "#d2a8ff", "ansi": "\x1b[35m"},
    },
    "ai": {
        "mcp-request": {"color": "pink", "hex": "#f778ba", "ansi": "\x1b[95m"},
        "tool-call": {"color": "magenta", "hex": "#d2a8ff", "ansi": "\x1b[35m"},
        "tool-error": {"color": "red", "hex": "#f85149", "ansi": "\x1b[31m"},
    },
    "tasks": {
        "queued": {"color": "gray", "hex": "#8b949e", "ansi": "\x1b[90m"},
        "started": {"color": "blue", "hex": "#58a6ff", "ansi": "\x1b[34m"},
        "progress": {"color": "cyan", "hex": "#56d4dd", "ansi": "\x1b[36m"},
        "finished": {"color": "green", "hex": "#3fb950", "ansi": "\x1b[32m"},
        "failed": {"color": "red", "hex": "#f85149", "ansi": "\x1b[31m"},
        "cancelled": {"color": "amber", "hex": "#e3b341", "ansi": "\x1b[33m"},
        "cleared": {"color": "white", "hex": "#e6edf3", "ansi": "\x1b[97m"},
    },
    "search": {
        "query": {"color": "cyan", "hex": "#56d4dd", "ansi": "\x1b[36m"},
        "source-ok": {"color": "green", "hex": "#3fb950", "ansi": "\x1b[32m"},
        "source-empty": {"color": "gray", "hex": "#8b949e", "ansi": "\x1b[90m"},
        "source-error": {"color": "red", "hex": "#f85149", "ansi": "\x1b[31m"},
        "done": {"color": "bright-green", "hex": "#7ee787", "ansi": "\x1b[92m"},
    },
    "playback": {
        "stream": {"color": "bright-green", "hex": "#7ee787", "ansi": "\x1b[92m"},
        "hls-master": {"color": "cyan", "hex": "#56d4dd", "ansi": "\x1b[36m"},
        "hls-segment": {"color": "bright-blue", "hex": "#a5d6ff", "ansi": "\x1b[94m"},
        "transcode-start": {"color": "orange", "hex": "#ffa657", "ansi": "\x1b[38;5;215m"},
        "transcode-finish": {"color": "green", "hex": "#3fb950", "ansi": "\x1b[32m"},
        "cache-hit": {"color": "amber", "hex": "#e3b341", "ansi": "\x1b[33m"},
        "cache-miss": {"color": "magenta", "hex": "#d2a8ff", "ansi": "\x1b[35m"},
    },
    "auth": {
        "login-ok": {"color": "green", "hex": "#3fb950", "ansi": "\x1b[32m"},
        "login-fail": {"color": "red", "hex": "#f85149", "ansi": "\x1b[31m"},
        "token-issued": {"color": "amber", "hex": "#e3b341", "ansi": "\x1b[33m"},
        "passkey-registered": {"color": "cyan", "hex": "#56d4dd", "ansi": "\x1b[36m"},
        "logout": {"color": "gray", "hex": "#8b949e", "ansi": "\x1b[90m"},
    },
    "errors": {
        "error": {"color": "red", "hex": "#f85149", "ansi": "\x1b[31m"},
    },
}

# Value tones: colours for status, method, duration and path pieces inside spans.
TONES: dict[str, dict[str, str]] = {
    "method.GET": {"hex": "#e6edf3", "ansi": "\x1b[97m"},
    "method.POST": {"hex": "#d2a8ff", "ansi": "\x1b[35m"},
    "method.PUT": {"hex": "#ffa657", "ansi": "\x1b[38;5;215m"},
    "method.DELETE": {"hex": "#f778ba", "ansi": "\x1b[95m"},
    "method.OTHER": {"hex": "#c9d1d9", "ansi": "\x1b[37m"},
    "status.2xx": {"hex": "#3fb950", "ansi": "\x1b[32m"},
    "status.3xx": {"hex": "#a5d6ff", "ansi": "\x1b[94m"},
    "status.4xx": {"hex": "#d29922", "ansi": "\x1b[33m"},
    "status.5xx": {"hex": "#f85149", "ansi": "\x1b[31m"},
    "duration.fast": {"hex": "#8b949e", "ansi": "\x1b[90m"},
    "duration.mid": {"hex": "#56d4dd", "ansi": "\x1b[36m"},
    "duration.slow": {"hex": "#ff7b72", "ansi": "\x1b[1;91m"},
    "path": {"hex": "#c9d1d9", "ansi": "\x1b[37m"},
    "neutral": NEUTRAL,
}


def _kind(value: object) -> str:
    return re.sub(r"[^a-z0-9-]", "", str(value or "").strip().lower())[:40]


def _clean_spans(spans: Any) -> list[dict[str, str]]:
    if not isinstance(spans, (list, tuple)):
        return []
    out: list[dict[str, str]] = []
    for span in list(spans)[:12]:
        if isinstance(span, dict):
            out.append({
                "text": redact_text(span.get("text", ""))[:200],
                "style": str(span.get("style") or "neutral")[:40],
            })
    return out


def kind_style(category: str, kind: str) -> dict[str, str]:
    """Style for a kind: its own category first, then any category, else NEUTRAL."""
    name = _kind(kind)
    own = KINDS.get(_category(category), {})
    if name in own:
        return dict(own[name], kind=name)
    for table in KINDS.values():
        if name in table:
            return dict(table[name], kind=name)
    return dict(NEUTRAL, kind=name)


def status_tone(status: int) -> str:
    if status >= 500:
        return "status.5xx"
    if status >= 400:
        return "status.4xx"
    if status >= 300:
        return "status.3xx"
    if status >= 200:
        return "status.2xx"
    return "neutral"


def duration_tone(ms: float) -> str:
    if ms > SLOW_MS:
        return "duration.slow"
    if ms >= MID_MS:
        return "duration.mid"
    return "duration.fast"


def method_tone(method: object) -> str:
    m = str(method or "").upper()
    if m == "PATCH":
        m = "PUT"
    return f"method.{m}" if m in ("GET", "POST", "PUT", "DELETE") else "method.OTHER"


def access_spans(method: object, path: object, status: int, ms: float) -> list[dict[str, str]]:
    """Coloured pieces for an access-log line: method, path, status and duration apart."""
    return [
        {"text": str(method or "").upper()[:10], "style": method_tone(method)},
        {"text": " " + redact_text(path)[:200], "style": "path"},
        {"text": " -> ", "style": "neutral"},
        {"text": str(int(status)), "style": status_tone(int(status))},
        {"text": " (%.1f ms)" % float(ms), "style": duration_tone(float(ms))},
    ]


def access_kind(path: str) -> str:
    if path.startswith(("/stream", "/api/stream")):
        return "stream"
    if path.startswith(("/hls", "/api/hls")):
        return "hls-master" if path.endswith(".m3u8") else "hls-segment"
    return "access"


def style_payload() -> dict[str, Any]:
    return {
        "order": list(CATEGORIES),
        "categories": {cat: dict(STYLE["categories"][cat], id=cat) for cat in CATEGORIES},
        "levelOrder": list(LEVELS),
        "levels": {lvl: dict(STYLE["levels"][lvl], id=lvl) for lvl in LEVELS},
        "kinds": {cat: {name: dict(style, id=name) for name, style in KINDS.get(cat, {}).items()} for cat in CATEGORIES},
        "tones": {key: dict(value) for key, value in TONES.items()},
        "neutral": dict(NEUTRAL),
        "reset": STYLE["reset"],
    }


def _category(value: object) -> str:
    text = str(value or "").strip().lower()
    return text if text in CATEGORIES else "backend"


def _level(value: object) -> str:
    text = str(value or "").strip().lower()
    return text if text in LEVELS else "info"


def _clean_fields(fields: dict[str, Any] | None) -> dict[str, Any]:
    out: dict[str, Any] = {}
    for key, value in list((fields or {}).items())[:MAX_FIELDS]:
        name = str(key)[:MAX_FIELD_KEY]
        if _SECRET_KEY.search(name):
            out[name] = "[redacted]"
        elif value is None or isinstance(value, (bool, int)):
            out[name] = value
        elif isinstance(value, float):
            out[name] = value if math.isfinite(value) else None
        else:
            out[name] = redact_text(value)[:MAX_FIELD_TEXT]
    return out


def _wanted(categories: Iterable[str] | str | None) -> tuple[str, ...]:
    if not categories:
        return CATEGORIES
    if isinstance(categories, str):
        categories = [categories]
    return tuple(c for c in categories if c in CATEGORIES)


def _deliver(loop: asyncio.AbstractEventLoop, queue: asyncio.Queue, event: dict[str, Any]) -> None:
    def put() -> None:
        try:
            queue.put_nowait(event)
        except asyncio.QueueFull:
            try:
                queue.get_nowait()
                queue.put_nowait(event)
            except (asyncio.QueueEmpty, asyncio.QueueFull):
                pass

    try:
        loop.call_soon_threadsafe(put)
    except RuntimeError:  # loop already closed
        pass


class EventHub:
    """Thread-safe ring buffers per category. The "errors" ring also receives every warn/error."""

    def __init__(self, ring_size: int = RING_SIZE) -> None:
        self._lock = threading.RLock()
        self._rings: dict[str, deque] = {cat: deque(maxlen=ring_size) for cat in CATEGORIES}
        self._next_id = 1
        self._subscribers: list[tuple[asyncio.AbstractEventLoop, asyncio.Queue]] = []
        self._listeners: list[Callable[[dict[str, Any]], None]] = []

    def emit(
        self,
        category: str,
        level: str,
        message: object,
        source: str = "",
        fields: dict[str, Any] | None = None,
        *,
        kind: str = "",
        spans: Any = None,
        **extra: Any,
    ) -> dict[str, Any]:
        cat = _category(category)
        lvl = _level(level)
        merged = dict(fields or {})
        merged.update(extra)
        event: dict[str, Any] = {
            "id": 0,
            "ts": time.time(),
            "category": cat,
            "level": lvl,
            "kind": _kind(kind),
            "source": redact_text(source)[:MAX_SOURCE],
            "message": redact_text(message)[:MAX_MESSAGE],
            "fields": _clean_fields(merged),
            "spans": _clean_spans(spans),
        }
        with self._lock:
            event["id"] = self._next_id
            self._next_id += 1
            self._rings[cat].append(event)
            if lvl in ("warn", "error") and cat != "errors":
                self._rings["errors"].append(event)
            subscribers = list(self._subscribers)
            listeners = list(self._listeners)
        for loop, queue in subscribers:
            _deliver(loop, queue, event)
        for listener in listeners:
            try:
                listener(event)
            except Exception:
                pass
        return event

    def since(self, after_id: int = 0, categories: Iterable[str] | str | None = None, limit: int = 200) -> list[dict[str, Any]]:
        """Events with id > after_id, oldest first, at most `limit`.

        after_id 0 means "start": the newest `limit` events are returned instead.
        """
        wanted = _wanted(categories)
        limit = max(1, min(int(limit), MAX_QUERY_LIMIT))
        after = int(after_id or 0)
        with self._lock:
            found: dict[int, dict[str, Any]] = {}
            for cat in wanted:
                for event in self._rings[cat]:
                    if event["id"] > after:
                        found[event["id"]] = event
            ordered = [found[i] for i in sorted(found)]
            ordered = ordered[-limit:] if after <= 0 else ordered[:limit]
            return [dict(event) for event in ordered]

    def latest_id(self) -> int:
        with self._lock:
            return self._next_id - 1

    def reset(self) -> None:
        """Clear buffers. Ids keep counting up, so cursors stay valid."""
        with self._lock:
            for ring in self._rings.values():
                ring.clear()

    def subscribe(self, maxsize: int = 1000, loop: asyncio.AbstractEventLoop | None = None) -> asyncio.Queue:
        """Async listener: every event is put on the queue on its loop, from any thread."""
        target = loop or asyncio.get_running_loop()
        queue: asyncio.Queue = asyncio.Queue(maxsize=maxsize)
        with self._lock:
            self._subscribers.append((target, queue))
        return queue

    def unsubscribe(self, queue: asyncio.Queue) -> None:
        with self._lock:
            self._subscribers = [(loop, q) for loop, q in self._subscribers if q is not queue]

    def add_listener(self, callback: Callable[[dict[str, Any]], None]) -> None:
        """Sync listener, called in the emitting thread. For a renderer running in its own thread."""
        with self._lock:
            self._listeners.append(callback)

    def remove_listener(self, callback: Callable[[dict[str, Any]], None]) -> None:
        with self._lock:
            self._listeners = [fn for fn in self._listeners if fn is not callback]


HUB = EventHub()


def emit(category: str, level: str, message: object, source: str = "", fields: dict[str, Any] | None = None, *, kind: str = "", spans: Any = None, **extra: Any) -> dict[str, Any]:
    return HUB.emit(category, level, message, source, fields, kind=kind, spans=spans, **extra)


def since(after_id: int = 0, categories: Iterable[str] | str | None = None, limit: int = 200) -> list[dict[str, Any]]:
    return HUB.since(after_id, categories, limit)


def subscribe(maxsize: int = 1000, loop: asyncio.AbstractEventLoop | None = None) -> asyncio.Queue:
    return HUB.subscribe(maxsize, loop)


def unsubscribe(queue: asyncio.Queue) -> None:
    HUB.unsubscribe(queue)


_PATH_RULES = (
    ("/api/search", "search"),
    ("/api/auth", "auth"),
    ("/login", "auth"),
    ("/mcp", "ai"),
    ("/api/tasks", "tasks"),
    ("/api/download", "tasks"),
    ("/stream", "playback"),
    ("/hls", "playback"),
    ("/api/stream", "playback"),
    ("/api/hls", "playback"),
)

_NAME_RULES = (
    ("auth", "auth"),
    ("mcp", "ai"),
    ("search", "search"),
    ("download", "tasks"),
    ("task", "tasks"),
    ("playback", "playback"),
    ("hls", "playback"),
    ("stream", "playback"),
)


def category_for_path(path: str) -> str:
    for prefix, category in _PATH_RULES:
        if path.startswith(prefix):
            return category
    return "backend"


def category_for_record(record: logging.LogRecord) -> str:
    if record.name == "debripod.access":
        args = record.args if isinstance(record.args, tuple) else ()
        return category_for_path(str(args[2]) if len(args) >= 3 else "")
    name = record.name.lower()
    for needle, category in _NAME_RULES:
        if needle in name:
            return category
    return "backend"


_MARKS: dict[str, int] = {}
_MARKS_LOCK = threading.Lock()


def progress_milestone(key: str, done: int, total: int | None) -> int | None:
    """Return 25, 50 or 75 the first time `key` reaches that share of `total`; otherwise None."""
    if not total or total <= 0:
        return None
    share = int(max(0, done) * 100 / total)
    mark = next((m for m in (75, 50, 25) if share >= m), 0)
    with _MARKS_LOCK:
        if mark <= _MARKS.get(key, 0):
            return None
        _MARKS[key] = mark
        if len(_MARKS) > 4096:
            _MARKS.clear()
            _MARKS[key] = mark
    return mark


def kind_for_record(record: logging.LogRecord) -> tuple[str, list[dict[str, str]] | None]:
    """(kind, spans) for a stdlib record. Access-log lines get coloured method/status/duration spans."""
    if record.name == "debripod.access":
        args = record.args if isinstance(record.args, tuple) else ()
        if len(args) >= 5:
            try:
                status = int(args[3])
                ms = float(args[4])
            except (TypeError, ValueError):
                return "access", None
            path = str(args[2])
            return access_kind(path), access_spans(args[1], path, status, ms)
        return "access", None
    return str(getattr(record, "event_kind", "") or ""), None


def _level_for(levelno: int) -> str:
    if levelno >= logging.ERROR:
        return "error"
    if levelno >= logging.WARNING:
        return "warn"
    if levelno >= logging.INFO:
        return "info"
    return "debug"


class EventLogHandler(logging.Handler):
    """Maps stdlib log records into categories. Non-debripod INFO records are skipped."""

    def __init__(self, hub: EventHub | None = None, level: int = logging.INFO) -> None:
        super().__init__(level)
        self._hub = hub

    def emit(self, record: logging.LogRecord) -> None:
        try:
            if record.name.startswith("debripod.event_log"):
                return
            if record.name.startswith("debripod"):
                category = category_for_record(record)
            elif record.levelno >= logging.WARNING:
                category = "errors"
            else:
                return
            kind, spans = kind_for_record(record)
            (self._hub or HUB).emit(
                category,
                _level_for(record.levelno),
                record.getMessage(),
                source=record.name,
                kind=kind,
                spans=spans,
            )
        except Exception:
            self.handleError(record)


def install_logging_bridge(logger: logging.Logger, hub: EventHub | None = None) -> EventLogHandler:
    """Attach an EventLogHandler to `logger` once. Calling it again returns the existing one."""
    for existing in logger.handlers:
        if isinstance(existing, EventLogHandler):
            return existing
    handler = EventLogHandler(hub)
    logger.addHandler(handler)
    return handler


__all__ = [
    "CATEGORIES",
    "LEVELS",
    "HUB",
    "STYLE",
    "KINDS",
    "TONES",
    "access_spans",
    "kind_for_record",
    "kind_style",
    "EventHub",
    "EventLogHandler",
    "category_for_path",
    "category_for_record",
    "emit",
    "install_logging_bridge",
    "since",
    "style_payload",
    "subscribe",
    "unsubscribe",
]
