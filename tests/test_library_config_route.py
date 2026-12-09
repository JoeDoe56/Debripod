"""/api/library/config: roots and versions are built in a worker thread with the same shape."""
from __future__ import annotations

import asyncio
import threading
from types import SimpleNamespace

from aiohttp import web
from aiohttp.test_utils import TestClient, TestServer

import debripod.runtime_routes as rr
from debripod.runtime_routes import USER_RUNTIME_KEY


def _install_fakes(monkeypatch, calls):
    monkeypatch.setattr(rr, "roots", lambda uid: [
        ("r1", "Music", "/music", "metadata"),
        ("r2", "Videos", "/videos", "video"),
    ])
    monkeypatch.setattr(rr, "root_objects", lambda uid: [
        {"id": "r1", "name": "Music", "path": "/music", "source": "library"},
        {"id": "r2", "name": "Videos", "path": "/videos", "source": "downloads"},
    ])
    monkeypatch.setattr(rr, "_user_library_versions", lambda uid: {"r1": 4})
    monkeypatch.setattr(rr, "ensure_index_async", lambda rid, path, mode="": calls.append(("ensure", rid, path, mode)))
    monkeypatch.setattr(rr, "library_watch_root", lambda rid, path, mode="": calls.append(("watch", rid, path, mode)) or True)


def test_library_config_roots_shape_and_calls(monkeypatch):
    calls = []
    _install_fakes(monkeypatch, calls)
    rts, versions = rr._library_config_roots("u1")
    assert versions == {"r1": 4}
    assert rts == [
        {"id": "r1", "name": "Music", "mode": "metadata", "source": "library", "version": 4},
        {"id": "r2", "name": "Videos", "mode": "video", "source": "downloads", "version": 0},
    ]
    # ensure_index_async only for metadata-mode roots; watcher for every root.
    assert ("ensure", "r1", rr.os.path.abspath("/music"), "metadata") in calls
    assert not any(c[0] == "ensure" and c[1] == "r2" for c in calls)
    assert ("watch", "r2", rr.os.path.abspath("/videos"), "video") in calls


def test_library_config_route_runs_helper_off_loop(monkeypatch):
    calls = []
    _install_fakes(monkeypatch, calls)
    seen = {}
    original = rr._library_config_roots

    def recording(user_id):
        seen["thread"] = threading.get_ident()
        seen["user"] = user_id
        return original(user_id)

    monkeypatch.setattr(rr, "_library_config_roots", recording)

    @web.middleware
    async def as_user(request, handler):
        request[USER_RUNTIME_KEY] = SimpleNamespace(user_id="u1", settings_scope="u1", lastfm=None)
        return await handler(request)

    async def scenario():
        app = web.Application(middlewares=[as_user])
        app.router.add_get("/api/library/config", rr.api_library_config)
        loop_thread = threading.get_ident()
        async with TestClient(TestServer(app)) as client:
            resp = await client.get("/api/library/config")
            body = await resp.json()
        return loop_thread, resp.status, body

    loop_thread, status, body = asyncio.run(scenario())
    assert status == 200
    assert seen["user"] == "u1"
    assert seen["thread"] != loop_thread
    assert body["roots"][0]["id"] == "r1"
    assert body["library_versions"] == {"r1": 4}
    assert body["aggregate_root"]["id"] == rr.LIBRARY_ALL_ROOT_ID
    for key in ("preload_enabled", "gapless_enabled", "lastfm_enabled", "wheel_rotation_max_degrees"):
        assert key in body
