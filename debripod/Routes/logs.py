from __future__ import annotations

import json
import logging
import threading
import time
from collections import deque

from aiohttp import web

from ..auth import require_owner
from ..event_log import CATEGORIES, HUB, emit, style_payload
from ..factory import json_response
from ..security import client_ip

MAX_CLIENT_BODY = 16 * 1024
MAX_CLIENT_EVENTS = 20
CLIENT_WINDOW_SECONDS = 10.0
CLIENT_WINDOW_LIMIT = 60
_CLIENT_KEYS_MAX = 1024

_client_lock = threading.Lock()
_client_hits: dict[str, deque] = {}


def client_budget(key: str, wanted: int, now: float | None = None) -> int:
    """How many of `wanted` client events this key may post now (sliding window)."""
    now = time.monotonic() if now is None else now
    with _client_lock:
        if len(_client_hits) > _CLIENT_KEYS_MAX:
            for stale in [k for k, hits in _client_hits.items() if not hits or now - hits[-1] > CLIENT_WINDOW_SECONDS]:
                del _client_hits[stale]
        hits = _client_hits.setdefault(key, deque())
        while hits and now - hits[0] > CLIENT_WINDOW_SECONDS:
            hits.popleft()
        allowed = max(0, min(int(wanted), CLIENT_WINDOW_LIMIT - len(hits)))
        hits.extend([now] * allowed)
        return allowed


def _int_param(raw: object, default: int, low: int, high: int) -> int:
    try:
        value = int(str(raw))
    except (TypeError, ValueError):
        return default
    return max(low, min(value, high))


def register_log_routes(app) -> None:
    async def api_logs(request):
        require_owner(request)
        raw = str(request.query.get("categories") or "").strip()
        categories = [c.strip() for c in raw.split(",") if c.strip()] if raw else None
        if categories and any(c not in CATEGORIES for c in categories):
            return json_response(ok=False, error="Unknown log category.", status=400)
        after = _int_param(request.query.get("after"), 0, 0, 2**62)
        limit = _int_param(request.query.get("limit"), 200, 1, 1000)
        events = HUB.since(after, categories, limit)
        last_id = events[-1]["id"] if events else after
        return json_response(ok=True, events=events, last_id=last_id, latest_id=HUB.latest_id())

    async def api_logs_style(_request):
        return json_response(style_payload(), ok=True)

    async def api_logs_client(request):
        require_owner(request)
        if int(request.content_length or 0) > MAX_CLIENT_BODY:
            return json_response(ok=False, error="Log payload too large.", status=413)
        chunks: list[bytes] = []
        total = 0
        async for chunk in request.content.iter_chunked(4096):
            total += len(chunk)
            if total > MAX_CLIENT_BODY:
                return json_response(ok=False, error="Log payload too large.", status=413)
            chunks.append(chunk)
        try:
            body = json.loads(b"".join(chunks) or b"null")
        except ValueError:
            return json_response(ok=False, error="Invalid JSON.", status=400)
        if isinstance(body, dict):
            items = body.get("events") if "events" in body else [body]
        else:
            items = body
        if not isinstance(items, list):
            return json_response(ok=False, error="Expected events.", status=400)
        items = items[:MAX_CLIENT_EVENTS]
        allowed = client_budget(client_ip(request) or "unknown", len(items))
        accepted = 0
        for item in items[:allowed]:
            if not isinstance(item, dict):
                continue
            fields = item.get("fields") if isinstance(item.get("fields"), dict) else {}
            emit(
                "perf",
                str(item.get("level") or "info"),
                str(item.get("message") or "")[:300],
                source=str(item.get("source") or "client")[:60],
                fields=fields,
            )
            # Tape diagnostics also go to debripod.log, so they can be read without the Performance panel.
            if str(item.get("source") or "") == "tape":
                logging.getLogger("debripod.client").info(
                    "client tape %s ua=%s", str(item.get("message") or "")[:300], (request.headers.get("User-Agent") or "")[:120]
                )
            accepted += 1
        return json_response(ok=True, accepted=accepted, dropped=len(items) - accepted)

    app.router.add_get("/api/logs", api_logs)
    app.router.add_get("/api/logs/style", api_logs_style)
    app.router.add_post("/api/logs/client", api_logs_client)


__all__ = ["client_budget", "register_log_routes"]
