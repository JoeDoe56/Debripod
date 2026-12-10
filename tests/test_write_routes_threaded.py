"""Playlist, smart-playlist, palette and backup routes run blocking helpers off the event loop."""
from __future__ import annotations

import asyncio
import threading
from types import SimpleNamespace

import pytest
from aiohttp import web
from aiohttp.test_utils import TestClient, TestServer

import debripod.runtime_routes as rr
from debripod.runtime_routes import USER_RUNTIME_KEY

ROOT = ("r1", "Music", "/music", "metadata")

# (path, method, handler, blocking helper, body, helper return value, expected JSON)
CASES = [
    ("/api/library/playlist_create", "POST", "api_library_playlist_create", "create_root_playlist",
     {"root_id": "r1", "name": "x"}, (True, "", {"rel": "x.m3u", "label": "x"}),
     {"ok": True, "rel": "x.m3u", "label": "x"}),
    ("/api/library/playlist_rename", "POST", "api_library_playlist_rename", "rename_root_playlist",
     {"root_id": "r1", "rel": "a.m3u", "name": "b"}, (True, "", {"rel": "b.m3u", "label": "b"}),
     {"ok": True, "rel": "b.m3u", "label": "b"}),
    ("/api/library/playlist_add", "POST", "api_library_playlist_add", "add_tracks_to_playlist",
     {"root_id": "r1", "rel": "a.m3u", "tracks": ["t"]}, (True, "", {"added": 1}),
     {"ok": True, "added": 1}),
    ("/api/library/playlist_remove", "POST", "api_library_playlist_remove", "remove_tracks_from_playlist",
     {"root_id": "r1", "rel": "a.m3u", "tracks": ["t"]}, (True, "", {"removed": 1}),
     {"ok": True, "removed": 1}),
    ("/api/library/playlist_delete", "POST", "api_library_playlist_delete", "delete_root_playlist",
     {"root_id": "r1", "rel": "a.m3u"}, (True, "", {"smart": False}),
     {"ok": True, "smart": False}),
    ("/api/library/smart_playlist_create", "POST", "api_library_smart_playlist_create", "create_root_smart_playlist",
     {"root_id": "r1", "name": "s"}, (True, "", {"rel": "s.smart", "label": "s"}),
     {"ok": True, "rel": "s.smart", "label": "s"}),
    ("/api/library/smart_playlist_rules", "POST", "api_library_smart_playlist_rules", "save_smart_playlist_rules",
     {"root_id": "r1", "rel": "s.smart", "text": "x"}, (True, "", {"label": "s"}),
     {"ok": True, "label": "s"}),
    ("/api/library/smart_playlist_rules?root_id=r1&rel=s.smart", "GET", "api_library_smart_playlist_rules",
     "load_smart_playlist_rules", None, (True, "", {"text": "t", "label": "s"}),
     {"ok": True, "text": "t", "label": "s"}),
    ("/api/library/palette?key=k", "GET", "api_library_palette", "load_palette",
     None, {"colors": ["#fff"]}, {"ok": True, "palette": {"colors": ["#fff"]}}),
    ("/api/library/palette", "POST", "api_library_palette", "save_palette",
     {"key": "k", "palette": {"a": 1}}, None, {"ok": True}),
    ("/api/system/backups", "GET", "api_system_backups", "list_backups",
     None, [{"path": "/b.sqlite3"}], {"ok": True, "backups": [{"path": "/b.sqlite3"}]}),
]


@web.middleware
async def _as_user(request, handler):
    request[USER_RUNTIME_KEY] = SimpleNamespace(user_id="u1", settings_scope="u1", lastfm=None)
    return await handler(request)


def _install(monkeypatch):
    monkeypatch.setattr(rr, "_request_root_by_id", lambda request, rid: ROOT if rid == "r1" else None)
    monkeypatch.setattr(rr, "_owner_backup_access", lambda request: None)


@pytest.mark.parametrize("path,method,handler,blocking,body,returned,expected", CASES)
def test_write_route_runs_blocking_helper_off_loop(monkeypatch, path, method, handler, blocking, body, returned, expected):
    _install(monkeypatch)
    seen = []

    def fake(*args, **kwargs):
        seen.append(threading.get_ident())
        return returned

    monkeypatch.setattr(rr, blocking, fake)

    async def scenario():
        loop_thread = threading.get_ident()
        app = web.Application(middlewares=[_as_user])
        app.router.add_route(method, path.split("?", 1)[0], getattr(rr, handler))
        async with TestClient(TestServer(app)) as client:
            resp = await client.request(method, path, json=body)
            return loop_thread, resp.status, await resp.json()

    loop_thread, status, payload = asyncio.run(scenario())
    assert status == 200
    assert payload == expected
    assert len(seen) == 1
    assert all(tid != loop_thread for tid in seen)


def test_unknown_root_is_404_without_blocking_call(monkeypatch):
    _install(monkeypatch)
    seen = []
    monkeypatch.setattr(rr, "create_root_playlist", lambda *a, **k: seen.append(1) or (True, "", {}))

    async def scenario():
        app = web.Application(middlewares=[_as_user])
        app.router.add_route("POST", "/api/library/playlist_create", rr.api_library_playlist_create)
        async with TestClient(TestServer(app)) as client:
            resp = await client.post("/api/library/playlist_create", json={"root_id": "missing", "name": "x"})
            return resp.status

    assert asyncio.run(scenario()) == 404
    assert seen == []


def test_search_history_clear_runs_off_loop(monkeypatch):
    seen = []
    monkeypatch.setattr(rr, "clear_search_history", lambda user_id=None: seen.append(threading.get_ident()))

    class History:
        def clear(self):
            pass

    @web.middleware
    async def as_user(request, handler):
        request[USER_RUNTIME_KEY] = SimpleNamespace(user_id="u1", settings_scope="u1", lastfm=None, search_history=History())
        return await handler(request)

    async def scenario():
        loop_thread = threading.get_ident()
        app = web.Application(middlewares=[as_user])
        app.router.add_post("/api/search_history/clear", rr.api_search_history_clear)
        async with TestClient(TestServer(app)) as client:
            resp = await client.post("/api/search_history/clear")
            return loop_thread, resp.status, await resp.json()

    loop_thread, status, payload = asyncio.run(scenario())
    assert status == 200
    assert payload == {"ok": True}
    assert len(seen) == 1 and seen[0] != loop_thread


def test_backup_restore_lists_backups_off_loop(monkeypatch):
    _install(monkeypatch)
    list_seen = []
    restore_seen = []

    def fake_list(*args, **kwargs):
        list_seen.append(threading.get_ident())
        return [{"path": "/b.sqlite3"}]

    monkeypatch.setattr(rr, "list_backups", fake_list)
    monkeypatch.setattr(rr, "restore_database_backup", lambda path: restore_seen.append(threading.get_ident()))
    monkeypatch.setattr(rr, "clear_all_tasks", lambda: None)
    monkeypatch.setattr(rr, "restore_persisted_tasks", lambda: None)

    async def scenario():
        loop_thread = threading.get_ident()
        app = web.Application(middlewares=[_as_user])
        app.router.add_post("/api/system/backups/restore", rr.api_system_backup_restore)
        async with TestClient(TestServer(app)) as client:
            resp = await client.post("/api/system/backups/restore", json={"path": "/b.sqlite3"})
            return loop_thread, resp.status, await resp.json()

    loop_thread, status, payload = asyncio.run(scenario())
    assert status == 200
    assert payload == {"ok": True, "restart_required": True}
    assert len(list_seen) == 1 and list_seen[0] != loop_thread
    assert len(restore_seen) == 1 and restore_seen[0] != loop_thread


def test_backup_restore_unknown_backup_is_404(monkeypatch):
    _install(monkeypatch)
    monkeypatch.setattr(rr, "list_backups", lambda *a, **k: [])

    async def scenario():
        app = web.Application(middlewares=[_as_user])
        app.router.add_post("/api/system/backups/restore", rr.api_system_backup_restore)
        async with TestClient(TestServer(app)) as client:
            resp = await client.post("/api/system/backups/restore", json={"path": "/nope"})
            return resp.status, await resp.json()

    status, payload = asyncio.run(scenario())
    assert status == 404
    assert payload == {"ok": False, "error": "Unknown backup"}


def test_pick_path_runs_off_loop_with_same_shape(monkeypatch):
    monkeypatch.setattr(rr, "current_user", lambda request: type("Owner", (), {"role": "owner"})())
    _install(monkeypatch)
    seen = []

    def fake_pick(kind="directory"):
        seen.append((threading.get_ident(), kind))
        return "/picked"

    monkeypatch.setattr(rr, "pick_system_path", fake_pick)

    async def scenario():
        loop_thread = threading.get_ident()
        app = web.Application(middlewares=[_as_user])
        app.router.add_post("/api/settings/pick_path", rr.api_settings_pick_path)
        async with TestClient(TestServer(app)) as client:
            resp = await client.post("/api/settings/pick_path", json={"kind": "file"})
            return loop_thread, resp.status, await resp.json()

    loop_thread, status, payload = asyncio.run(scenario())
    assert status == 200
    assert payload == {"ok": True, "path": "/picked"}
    assert len(seen) == 1 and seen[0][0] != loop_thread and seen[0][1] == "file"


def test_pick_path_error_is_400_manual(monkeypatch):
    monkeypatch.setattr(rr, "current_user", lambda request: type("Owner", (), {"role": "owner"})())
    _install(monkeypatch)

    def broken(kind="directory"):
        raise RuntimeError("no tk")

    monkeypatch.setattr(rr, "pick_system_path", broken)

    async def scenario():
        app = web.Application(middlewares=[_as_user])
        app.router.add_post("/api/settings/pick_path", rr.api_settings_pick_path)
        async with TestClient(TestServer(app)) as client:
            resp = await client.post("/api/settings/pick_path", json={})
            return resp.status, await resp.json()

    status, payload = asyncio.run(scenario())
    assert status == 400
    assert payload == {"ok": False, "error": "System picker is unavailable", "manual": True}
