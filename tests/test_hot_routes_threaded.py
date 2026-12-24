"""Hot polling routes (client-state, sync, library manifest/browse) run blocking work in a worker thread."""
from __future__ import annotations

import asyncio
import json
import threading
from types import SimpleNamespace

from aiohttp import web
from aiohttp.test_utils import TestClient, TestServer

import debripod.runtime_routes as rr
from debripod.runtime_routes import USER_RUNTIME_KEY


CLIENT_STATE_KEYS = {
    "ok", "user", "app_version", "short_commit", "asset_version", "icon_version",
    "settings_version", "library_versions", "search_history_version", "playback_version",
    "service_status_version", "setup_complete", "library_building", "library_building_roots",
}
SYNC_KEYS = {
    "ok", "server_version", "user", "asset_version", "icon_version", "roots", "library_versions",
    "library_changes", "deleted", "settings", "search_history", "playback", "services", "setup_complete",
}


def _runtime():
    return SimpleNamespace(
        user_id="u1",
        username="alice",
        settings={"SETUP_WIZARD_COMPLETE": True},
        search_history=[{"ts": 5, "q": "x"}],
        playback=SimpleNamespace(
            lock=threading.Lock(),
            state={"now": None, "recent": [], "version": 0, "playback_session": {}},
        ),
        soulseek_service=None,
        lastfm=None,
    )


def _install(monkeypatch, seen, root_dir):
    def rec(name, fn):
        def wrapper(*args, **kwargs):
            seen.setdefault(name, []).append(threading.get_ident())
            return fn(*args, **kwargs)
        return wrapper

    monkeypatch.setattr(rr, "roots", rec("roots", lambda uid: [("r1", "Music", str(root_dir), "metadata")]))
    monkeypatch.setattr(rr, "root_objects", lambda uid: [{"id": "r1", "name": "Music", "path": str(root_dir), "source": "library"}])
    monkeypatch.setattr(rr, "root_by_id", rec("root_by_id", lambda rid, uid: ("r1", "Music", str(root_dir), "metadata") if rid == "r1" else None))
    monkeypatch.setattr(rr, "library_root_versions", lambda: {"r1": 4})
    monkeypatch.setattr(rr, "index_building_status", lambda: (False, {"r1": False}))
    monkeypatch.setattr(rr, "ensure_index_async", rec("ensure", lambda rid, path, mode="": None))
    monkeypatch.setattr(rr, "library_watch_root", rec("watch", lambda rid, path, mode="": True))
    monkeypatch.setattr(rr, "library_manifest", rec("manifest", lambda rid, since_version=0: {
        "ok": True,
        "version": 4,
        "items": [{"id": "t1", "deleted": False}, {"id": "t2", "deleted": True}],
    }))
    monkeypatch.setattr(rr, "load_folder_entries", rec("load_folder", lambda rid, rel, path: None))
    monkeypatch.setattr(rr, "save_folder_entries", rec("save_folder", lambda rid, rel, path, entries: 7))
    monkeypatch.setattr(rr, "_service_status_payload", lambda settings, sx, lf: {})
    monkeypatch.setattr(rr, "is_audio", lambda p: p.endswith(".mp3"))
    monkeypatch.setattr(rr, "is_video", lambda p: False)


def _call(handler, path, params=None):
    @web.middleware
    async def as_user(request, handler):
        request[USER_RUNTIME_KEY] = _runtime()
        return await handler(request)

    async def scenario():
        app = web.Application(middlewares=[as_user])
        app.router.add_get(path, handler)
        loop_thread = threading.get_ident()
        async with TestClient(TestServer(app)) as client:
            resp = await client.get(path, params=params)
            body = await resp.json() if resp.status == 200 else None
            return loop_thread, resp.status, body

    return asyncio.run(scenario())


def test_client_state_runs_off_loop_with_same_shape(monkeypatch, tmp_path):
    seen = {}
    _install(monkeypatch, seen, tmp_path)
    loop_thread, status, body = _call(rr.api_client_state, "/api/client-state")
    assert status == 200
    assert set(body) == CLIENT_STATE_KEYS
    assert body["library_versions"] == {"r1": 4}
    assert body["library_building_roots"] == {"r1": False}
    assert all(t != loop_thread for t in seen["ensure"] + seen["watch"] + seen["roots"])


def test_sync_runs_off_loop_with_same_shape(monkeypatch, tmp_path):
    seen = {}
    _install(monkeypatch, seen, tmp_path)
    since = json.dumps({"library_versions": {"r1": 2}})
    loop_thread, status, body = _call(rr.api_sync, "/api/sync", params={"since": since})
    assert status == 200
    assert set(body) == SYNC_KEYS
    assert body["library_versions"] == {"r1": 4}
    assert body["roots"] == [{"id": "r1", "name": "Music", "mode": "metadata", "version": 4}]
    assert body["library_changes"] == [{"id": "t1", "deleted": False, "root_id": "r1"}]
    assert body["deleted"] == [{"id": "t2", "deleted": True, "root_id": "r1"}]
    assert all(t != loop_thread for t in seen["manifest"] + seen["ensure"] + seen["roots"])


def test_library_manifest_runs_off_loop_with_same_shape(monkeypatch, tmp_path):
    seen = {}
    _install(monkeypatch, seen, tmp_path)
    loop_thread, status, body = _call(
        rr.api_library_manifest, "/api/library/manifest", params={"root_id": "r1", "since_version": "3"}
    )
    assert status == 200
    assert set(body) == {"ok", "version", "items", "building", "stale"}
    assert body["stale"] is False
    assert body["building"] is False
    assert all(t != loop_thread for t in seen["root_by_id"] + seen["ensure"] + seen["manifest"])


def test_library_manifest_unknown_root_is_404(monkeypatch, tmp_path):
    seen = {}
    _install(monkeypatch, seen, tmp_path)
    _, status, _ = _call(rr.api_library_manifest, "/api/library/manifest", params={"root_id": "nope"})
    assert status == 404


def test_library_browse_runs_off_loop_with_same_shape(monkeypatch, tmp_path):
    seen = {}
    _install(monkeypatch, seen, tmp_path)
    sub = tmp_path / "sub"
    (sub / "x").mkdir(parents=True)
    (sub / "a.mp3").write_bytes(b"")
    (sub / "b.txt").write_bytes(b"")
    loop_thread, status, body = _call(rr.api_library_browse, "/api/library/browse", params={"root_id": "r1", "rel": "sub"})
    assert status == 200
    assert set(body) == {"entries", "version", "building", "stale"}
    assert body["entries"] == [
        {"type": "dir", "name": "x", "rel": "sub/x"},
        {"type": "file", "name": "a.mp3", "rel": "sub/a.mp3", "media": "audio"},
    ]
    assert body["version"] == 7
    assert body["building"] is False
    assert body["stale"] is False
    assert all(t != loop_thread for t in seen["root_by_id"] + seen["load_folder"] + seen["save_folder"])


def test_library_browse_missing_dir_is_404(monkeypatch, tmp_path):
    seen = {}
    _install(monkeypatch, seen, tmp_path)
    _, status, _ = _call(rr.api_library_browse, "/api/library/browse", params={"root_id": "r1", "rel": "missing"})
    assert status == 404
