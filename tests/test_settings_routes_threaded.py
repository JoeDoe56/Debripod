"""Settings, setup and search-history routes run blocking persistence in a worker thread, in the same order."""
from __future__ import annotations

import asyncio
import threading
from types import SimpleNamespace

from aiohttp import web
from aiohttp.test_utils import TestClient, TestServer

import debripod.runtime_routes as rr
from debripod.runtime_routes import USER_RUNTIME_KEY


class _FakeService:
    def is_ready(self):
        return True

    def create_search_session(self, cache_key, q):
        return "s1"

    def start_search_session(self, sid, q):
        pass

    def mark_search_session_done(self, sid, error=""):
        pass


def _runtime():
    return SimpleNamespace(
        user_id="u1",
        username="alice",
        settings_scope="u1",
        settings={"SEARCH_HISTORY_MAX_ITEMS": 100, "SETUP_WIZARD_COMPLETE": True},
        search_history=[],
        soulseek_service=_FakeService(),
        lastfm=None,
    )


def _recorder(seen, result=None):
    def fake(*args, **kwargs):
        seen.append(threading.get_ident())
        return result
    return fake


def _call(route_handler, method, path, *, runtime=None, body=None, params=None):
    runtime = runtime or _runtime()

    @web.middleware
    async def as_user(request, handler):
        request[USER_RUNTIME_KEY] = runtime
        return await handler(request)

    async def scenario():
        loop_thread = threading.get_ident()
        app = web.Application(middlewares=[as_user])
        app.router.add_route(method, path, route_handler)
        async with TestClient(TestServer(app)) as client:
            resp = await client.request(method, path, json=body, params=params)
            return loop_thread, resp.status, await resp.json()

    return asyncio.run(scenario())


def _install_settings(monkeypatch, events):
    saved = {"THEME": "x"}

    def save_app(updates, user_id=None, defaults_overrides=None):
        events.append(("save_app", threading.get_ident(), dict(updates)))
        saved.update(updates)
        return dict(saved)

    def save_server(updates, defaults_overrides=None):
        events.append(("save_server", threading.get_ident(), dict(updates)))
        return {}

    def save_cfg(data, path=None):
        events.append(("save_config", threading.get_ident(), dict(data)))

    async def reload(request):
        events.append(("reload", threading.get_ident()))
        return SimpleNamespace(settings=dict(saved))

    monkeypatch.setattr(rr, "save_app_settings", save_app)
    monkeypatch.setattr(rr, "save_server_settings", save_server)
    monkeypatch.setattr(rr, "ensure_startup_security_config", lambda path=None: {})
    monkeypatch.setattr(rr, "save_config", save_cfg)
    monkeypatch.setattr(rr, "_reload_request_runtime", reload)
    monkeypatch.setattr(rr, "_default_app_overrides", lambda: {})
    monkeypatch.setattr(rr, "masked_settings", lambda data: dict(data))
    monkeypatch.setattr(rr, "_user_library_versions", lambda uid: {"r1": 1})
    monkeypatch.setattr(rr, "_kick_library_indexes_from_settings", lambda uid, settings: None)
    monkeypatch.setattr(rr, "is_owner", lambda user: True)
    monkeypatch.setattr(rr, "current_user", lambda request: None)


def test_libsearch_soulseek_cached_records_history_off_loop(monkeypatch):
    seen = []
    monkeypatch.setattr(rr, "_disk_cache_get", lambda key: {"payload": {"slsk_users": [], "slsk_total_results": 2}})
    monkeypatch.setattr(rr, "record_search_history_row", _recorder(seen))
    runtime = _runtime()
    loop_thread, status, body = _call(rr.api_libsearch_soulseek, "GET", "/api/libsearch/soulseek", runtime=runtime, params={"q": "abba"})
    assert status == 200
    assert set(body) == {"ok", "q", "cache_key", "slsk_users", "result_count"}
    assert body["result_count"] == 2
    assert [row["q"] for row in runtime.search_history] == ["abba"]
    assert len(seen) == 1 and seen[0] != loop_thread


def test_libsearch_soulseek_start_records_history_off_loop(monkeypatch):
    seen = []
    monkeypatch.setattr(rr, "_disk_cache_get", lambda key: None)
    monkeypatch.setattr(rr, "record_search_history_row", _recorder(seen))
    loop_thread, status, body = _call(rr.api_libsearch_soulseek_start, "GET", "/api/libsearch/soulseek/start", params={"q": "abba"})
    assert status == 200
    assert set(body) == {"ok", "q", "cache_key", "sid", "rev", "done", "slsk_users", "file_count", "dir_count", "error", "changed"}
    assert body["sid"] == "s1"
    assert len(seen) == 1 and seen[0] != loop_thread


def test_libsearch_combined_cached_records_history_off_loop(monkeypatch):
    seen = []
    payload = {"schema_version": rr.SEARCH_CACHE_SCHEMA, "results": [{"id": 1}], "provider_status": []}
    monkeypatch.setattr(rr, "_disk_cache_get", lambda key: {"payload": payload})
    monkeypatch.setattr(rr, "_request_library_versions", lambda request: {})
    monkeypatch.setattr(rr, "_active_search_runtime", lambda request: SimpleNamespace(pipeline=None))
    monkeypatch.setattr(rr, "record_search_history_row", _recorder(seen))
    loop_thread, status, body = _call(rr.api_libsearch_combined, "GET", "/api/libsearch/combined", params={"q": "abba"})
    assert status == 200
    assert set(body) == {"ok", "q", "cache_key", "cached", "results", "result_count", "provider_status", "schema_version"}
    assert body["cached"] is True and body["result_count"] == 1
    assert len(seen) == 1 and seen[0] != loop_thread


def test_setup_skip_persists_off_loop_then_reloads(monkeypatch):
    events = []
    _install_settings(monkeypatch, events)
    monkeypatch.setattr(rr, "_setup_status_for_user", lambda username, settings, lastfm=None: {"ok": True, "skipped": settings.get("SETUP_SKIPPED_SERVICES")})
    loop_thread, status, body = _call(rr.api_setup_skip, "POST", "/api/setup/skip", body={"service": "lastfm"})
    assert status == 200
    assert body == {"ok": True, "skipped": {"lastfm": "skipped"}}
    assert [e[0] for e in events] == ["save_app", "reload"]
    assert events[0][1] != loop_thread
    assert events[0][2] == {"SETUP_SKIPPED_SERVICES": {"lastfm": "skipped"}}


def test_setup_finish_persists_off_loop_then_reloads(monkeypatch):
    events = []
    _install_settings(monkeypatch, events)
    monkeypatch.setattr(rr, "_setup_status_for_user", lambda username, settings, lastfm=None: {"required_complete": True, "ok": True})
    loop_thread, status, body = _call(rr.api_setup_finish, "POST", "/api/setup/finish", body={})
    assert status == 200
    assert set(body) == {"required_complete", "ok"}
    assert [e[0] for e in events] == ["save_app", "reload"]
    assert events[0][1] != loop_thread
    assert events[0][2] == {"SETUP_WIZARD_COMPLETE": True}


def test_settings_save_persists_off_loop_then_reloads(monkeypatch):
    events = []
    _install_settings(monkeypatch, events)
    loop_thread, status, body = _call(
        rr.api_settings_save, "POST", "/api/settings/save",
        body={"settings": {"THEME": "x"}, "startup": {"PORT": "5050"}},
    )
    assert status == 200
    assert set(body) == {"ok", "settings", "restart_required", "library_versions"}
    assert body["restart_required"] is True
    assert body["library_versions"] == {"r1": 1}
    assert [e[0] for e in events] == ["save_app", "save_config", "reload"]
    assert events[0][1] != loop_thread and events[1][1] != loop_thread
    assert events[1][2]["PORT"] == 5050


def test_settings_import_persists_off_loop_then_reloads(monkeypatch):
    events = []
    _install_settings(monkeypatch, events)
    loop_thread, status, body = _call(rr.api_settings_import, "POST", "/api/settings/import", body={"settings": {"THEME": "x"}})
    assert status == 200
    assert set(body) == {"ok", "settings", "imported_keys"}
    assert [e[0] for e in events] == ["save_app", "reload"]
    assert events[0][1] != loop_thread


def test_mcp_reset_token_writes_config_off_loop(monkeypatch):
    events = []
    _install_settings(monkeypatch, events)
    token = "aB3_-" * 12 + "wxyz"
    loop_thread, status, body = _call(rr.api_settings_mcp_reset_token, "POST", "/api/settings/mcp_reset_token", body={"token": token})
    assert status == 200
    assert body == {"ok": True, "saved": True}
    assert [e[0] for e in events] == ["save_config"]
    assert events[0][1] != loop_thread
    assert events[0][2]["ENABLE_MCP"] is True and events[0][2]["MCP_TOKEN"] == token


def test_mcp_reset_token_refuses_a_missing_or_malformed_token(monkeypatch):
    events = []
    _install_settings(monkeypatch, events)
    for body in ({}, {"token": ""}, {"token": "short"}, {"token": "a" * 63 + " "}, {"token": 5}, []):
        _, status, reply = _call(rr.api_settings_mcp_reset_token, "POST", "/api/settings/mcp_reset_token", body=body)
        assert status == 400 and reply["ok"] is False
    assert events == []
