from __future__ import annotations

import asyncio
import json
import logging
import re
import threading
from pathlib import Path

import pytest
from aiohttp import web
from aiohttp.test_utils import TestClient, TestServer

from debripod import event_log
from debripod.event_log import (
    CATEGORIES,
    EventHub,
    EventLogHandler,
    category_for_record,
    install_logging_bridge,
    style_payload,
)
from debripod.Routes import logs as log_routes


def _access_record(path: str) -> logging.LogRecord:
    return logging.LogRecord(
        "debripod.access", logging.INFO, __file__, 1,
        "[DebriPod %s] %s %s -> %s (%.1f ms)", ("API", "GET", path, 200, 1.0), None,
    )


def test_ring_buffer_is_bounded_per_category():
    hub = EventHub(ring_size=3)
    for i in range(5):
        hub.emit("backend", "info", f"m{i}")
    events = hub.since(0, ["backend"], limit=10)
    assert [e["message"] for e in events] == ["m2", "m3", "m4"]


def test_since_returns_newer_events_oldest_first_and_respects_limit():
    hub = EventHub()
    ids = [hub.emit("search", "info", f"s{i}")["id"] for i in range(6)]
    assert [e["id"] for e in hub.since(ids[1], ["search"], limit=3)] == ids[2:5]
    assert hub.since(ids[-1], ["search"]) == []
    assert hub.since(0, ["search"], limit=2)[-1]["id"] == ids[-1]


def test_category_filter_and_unknown_values_are_coerced():
    hub = EventHub()
    hub.emit("auth", "ok", "login")
    hub.emit("tasks", "ok", "task")
    assert [e["category"] for e in hub.since(0, ["tasks"])] == ["tasks"]
    assert len(hub.since(0, None)) == 2
    weird = hub.emit("nope", "loud", "x")
    assert weird["category"] == "backend"
    assert weird["level"] == "info"


def test_errors_tab_collects_warnings_and_errors_from_every_category():
    hub = EventHub()
    hub.emit("backend", "info", "fine")
    warned = hub.emit("playback", "warn", "slow stream")
    failed = hub.emit("tasks", "error", "download failed")
    hub.emit("errors", "error", "direct")
    errors = hub.since(0, ["errors"])
    assert [e["message"] for e in errors] == ["slow stream", "download failed", "direct"]
    assert errors[0]["id"] == warned["id"] and errors[1]["id"] == failed["id"]
    assert all(e["level"] in ("warn", "error") for e in errors)


def test_messages_and_fields_are_redacted():
    hub = EventHub()
    ev = hub.emit(
        "auth", "warn", "login https://alice:hunter2@example.com token=abc123",
        source="auth", password="p4ss", count=3, note="Authorization: Bearer xyz",
    )
    dumped = json.dumps(ev)
    assert "hunter2" not in dumped and "abc123" not in dumped
    assert "p4ss" not in dumped and "xyz" not in dumped
    assert ev["fields"]["password"] == "[redacted]"
    assert ev["fields"]["count"] == 3


def test_emit_is_thread_safe_and_ids_are_unique():
    hub = EventHub(ring_size=10000)

    def worker():
        for i in range(200):
            hub.emit("backend", "info", f"t{i}")

    threads = [threading.Thread(target=worker) for _ in range(8)]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    assert hub.latest_id() == 1600
    ids = [e["id"] for e in hub.since(0, ["backend"], limit=1000)]
    assert len(ids) == 1000 and len(set(ids)) == 1000


def test_subscribe_receives_events_emitted_from_a_worker_thread():
    async def scenario():
        hub = EventHub()
        queue = hub.subscribe()
        threading.Thread(target=hub.emit, args=("playback", "ok", "stream ready")).start()
        event = await asyncio.wait_for(queue.get(), timeout=5)
        hub.unsubscribe(queue)
        return event

    event = asyncio.run(scenario())
    assert event["message"] == "stream ready"
    assert event["category"] == "playback"


def test_sync_listener_sees_every_event():
    hub = EventHub()
    seen = []
    hub.add_listener(seen.append)
    hub.emit("backend", "info", "one")
    hub.emit("backend", "warn", "two")
    assert [e["message"] for e in seen] == ["one", "two"]


def test_style_payload_is_json_and_matches_categories():
    payload = style_payload()
    json.dumps(payload)
    assert payload["order"] == list(CATEGORIES) == [
        "perf", "backend", "ai", "tasks", "search", "playback", "auth", "errors",
    ]
    assert set(payload["levels"]) == {"debug", "info", "ok", "warn", "error"}
    for level in payload["levels"].values():
        assert level["ansi"].startswith("\x1b[") and level["hex"].startswith("#")


@pytest.mark.parametrize(
    "path, category",
    [
        ("/stream/abc", "playback"),
        ("/hls/x/index.m3u8", "playback"),
        ("/api/search/torrents", "search"),
        ("/api/auth/status", "auth"),
        ("/login", "auth"),
        ("/mcp", "ai"),
        ("/api/tasks/clear", "tasks"),
        ("/api/downloads/x", "tasks"),
        ("/api/library", "backend"),
    ],
)
def test_access_log_paths_map_to_categories(path, category):
    assert category_for_record(_access_record(path)) == category


def test_logging_bridge_maps_records_and_mirrors_warnings_to_errors():
    hub = EventHub()
    handler = EventLogHandler(hub)
    logger = logging.getLogger("debripod.test_event_log_bridge")
    third_party = logging.getLogger("thirdparty.example")
    logger.setLevel(logging.DEBUG)
    third_party.setLevel(logging.DEBUG)
    logger.addHandler(handler)
    third_party.addHandler(handler)
    try:
        logger.info("Library scan finished")
        logger.warning("Passkey login verification failed (%s)", "ValueError")
        third_party.info("noise from a library")
        third_party.warning("library warning")
    finally:
        logger.removeHandler(handler)
        third_party.removeHandler(handler)
    backend = [e["message"] for e in hub.since(0, ["backend"])]
    assert backend == ["Library scan finished", "Passkey login verification failed (ValueError)"]
    errors = [e["message"] for e in hub.since(0, ["errors"])]
    assert errors == ["Passkey login verification failed (ValueError)", "library warning"]


def test_install_logging_bridge_is_idempotent():
    logger = logging.getLogger("debripod.test_bridge_install")
    try:
        first = install_logging_bridge(logger, EventHub())
        second = install_logging_bridge(logger, EventHub())
        assert first is second
        assert sum(isinstance(h, EventLogHandler) for h in logger.handlers) == 1
    finally:
        for handler in list(logger.handlers):
            logger.removeHandler(handler)


def test_client_budget_caps_per_window_and_recovers():
    log_routes._client_hits.clear()
    assert log_routes.client_budget("k", 5, now=0.0) == 5
    assert log_routes.client_budget("k", 100, now=1.0) == 55
    assert log_routes.client_budget("k", 10, now=2.0) == 0
    assert log_routes.client_budget("k", 10, now=20.0) == 10


@pytest.fixture
def app(monkeypatch):
    event_log.HUB.reset()
    log_routes._client_hits.clear()
    monkeypatch.setattr(log_routes, "require_owner", lambda request: None)
    application = web.Application()
    log_routes.register_log_routes(application)
    return application


def _run(app, scenario):
    async def main():
        async with TestClient(TestServer(app)) as client:
            return await scenario(client)

    return asyncio.run(main())


def test_get_logs_requires_owner(app, monkeypatch):
    def deny(request):
        raise web.HTTPForbidden(text="Forbidden")

    monkeypatch.setattr(log_routes, "require_owner", deny)

    async def scenario(client):
        return (await client.get("/api/logs")).status

    assert _run(app, scenario) == 403


def test_get_logs_returns_events_with_cursor_and_rejects_unknown_category(app):
    event_log.emit("search", "info", "query one")
    event_log.emit("search", "info", "query two")
    event_log.emit("auth", "info", "not searched")

    async def scenario(client):
        first = await client.get("/api/logs?categories=search&limit=1")
        body = await first.json()
        event_log.emit("search", "info", "query three")
        second = await client.get(f"/api/logs?categories=search&after={body['last_id']}")
        bad = await client.get("/api/logs?categories=nope")
        return body, await second.json(), bad.status

    body, rest, bad_status = _run(app, scenario)
    assert [e["message"] for e in body["events"]] == ["query two"]
    assert [e["message"] for e in rest["events"]] == ["query three"]
    assert bad_status == 400


def test_style_endpoint_returns_shared_table(app):
    async def scenario(client):
        return await (await client.get("/api/logs/style")).json()

    body = _run(app, scenario)
    assert body["ok"] is True
    assert body["order"] == list(CATEGORIES)
    assert body["levels"]["warn"]["hex"] == event_log.STYLE["levels"]["warn"]["hex"]


def test_client_events_land_in_perf_redacted(app):
    payload = {"events": [{
        "level": "ok", "message": "fps ok token=abc", "source": "overlay",
        "fields": {"fps": 59.5, "password": "x"},
    }]}

    async def scenario(client):
        resp = await client.post("/api/logs/client", json=payload)
        return resp.status, await resp.json()

    status, body = _run(app, scenario)
    assert status == 200 and body["accepted"] == 1
    perf = event_log.HUB.since(0, ["perf"])
    assert len(perf) == 1
    assert perf[0]["level"] == "ok"
    assert "abc" not in perf[0]["message"]
    assert perf[0]["fields"] == {"fps": 59.5, "password": "[redacted]"}


def test_client_posts_are_rate_limited(app):
    item = {"message": "tick"}

    async def scenario(client):
        accepted = 0
        for _ in range(5):
            resp = await client.post("/api/logs/client", json={"events": [item] * 20})
            accepted += (await resp.json())["accepted"]
        return accepted

    assert _run(app, scenario) == log_routes.CLIENT_WINDOW_LIMIT


def test_client_posts_reject_oversize_and_bad_json(app):
    async def scenario(client):
        big = await client.post(
            "/api/logs/client", data="x" * (log_routes.MAX_CLIENT_BODY + 10),
            headers={"Content-Type": "application/json"},
        )
        bad = await client.post("/api/logs/client", data="{bad", headers={"Content-Type": "application/json"})
        return big.status, bad.status

    assert _run(app, scenario) == (413, 400)


def test_client_posts_are_owner_only(app, monkeypatch):
    def deny(request):
        raise web.HTTPForbidden(text="Forbidden")

    monkeypatch.setattr(log_routes, "require_owner", deny)

    async def scenario(client):
        resp = await client.post("/api/logs/client", json={"events": [{"message": "x"}]})
        return resp.status

    assert _run(app, scenario) == 403
    assert event_log.HUB.since(0, ["perf"]) == []


def test_every_kind_used_in_emit_calls_has_a_style_entry():
    root = Path(__file__).resolve().parents[1] / "debripod"
    pattern = re.compile(r"""\w*emit\w*\((?:[^()]|\([^()]*\))*?\bkind\s*=\s*["']([a-z][a-z0-9-]*)["']""", re.S)
    used: set[str] = set()
    for path in root.rglob("*.py"):
        if "__pycache__" in path.parts:
            continue
        used.update(pattern.findall(path.read_text(encoding="utf-8")))
    known = {name for table in event_log.KINDS.values() for name in table}
    assert sorted(used - known) == []


def test_unknown_kind_falls_back_to_neutral():
    style = event_log.kind_style("backend", "made-up")
    assert style["hex"] == event_log.NEUTRAL["hex"]
    assert event_log.kind_style("tasks", "failed")["hex"] == "#f85149"


def test_access_spans_colour_method_status_and_slow_requests():
    spans = event_log.access_spans("get", "/api/library", 503, 812.0)
    styles = [s["style"] for s in spans]
    assert styles[0] == "method.GET"
    assert styles[3] == "status.5xx"
    assert styles[4] == "duration.slow"
    assert "".join(s["text"] for s in spans).startswith("GET /api/library -> 503")
    assert event_log.access_spans("PATCH", "/x", 204, 3.0)[0]["style"] == "method.PUT"
    assert event_log.status_tone(302) == "status.3xx"
    assert event_log.duration_tone(250) == "duration.mid"
    assert event_log.duration_tone(20) == "duration.fast"


def test_emit_carries_kind_and_sanitised_spans():
    hub = EventHub()
    ev = hub.emit("playback", "ok", "stream", kind="Stream", spans=[{"text": "token=abc", "style": "x"}, "bad"])
    assert ev["kind"] == "stream"
    assert ev["spans"] == [{"text": "token=[redacted]", "style": "x"}]
    assert hub.emit("backend", "info", "plain")["spans"] == []


def test_access_records_get_kind_and_spans_through_the_bridge():
    hub = EventHub()
    handler = EventLogHandler(hub)
    handler.emit(_access_record("/hls/x/index.m3u8"))
    handler.emit(_access_record("/hls/x/seg1.m4s"))
    handler.emit(_access_record("/api/library"))
    playback = hub.since(0, ["playback"])
    assert [e["kind"] for e in playback] == ["hls-master", "hls-segment"]
    assert playback[0]["spans"][0] == {"text": "GET", "style": "method.GET"}
    backend = hub.since(0, ["backend"])
    assert backend[0]["kind"] == "access"
    assert backend[0]["spans"][4]["style"] == "duration.fast"
    for event in hub.since(0):
        assert event_log.kind_style(event["category"], event["kind"])["hex"] != ""


def test_style_payload_exposes_kinds_and_tones():
    payload = style_payload()
    json.dumps(payload)
    assert payload["kinds"]["tasks"]["failed"]["hex"] == "#f85149"
    assert payload["tones"]["status.5xx"]["ansi"] == "\x1b[31m"
    assert payload["neutral"]["hex"] == event_log.NEUTRAL["hex"]


def test_progress_milestone_fires_once_per_bucket():
    key = "task-milestone-test"
    assert event_log.progress_milestone(key, 10, 100) is None
    assert event_log.progress_milestone(key, 30, 100) == 25
    assert event_log.progress_milestone(key, 31, 100) is None
    assert event_log.progress_milestone(key, 80, 100) == 75
    assert event_log.progress_milestone(key, 100, None) is None
