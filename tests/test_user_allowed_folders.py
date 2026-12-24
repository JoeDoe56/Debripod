"""Non-owners may only use folders inside the owner-allowed USER_ALLOWED_FOLDERS."""
from __future__ import annotations

import asyncio
import json
import os
from types import SimpleNamespace

import pytest
from aiohttp import web

from debripod import runtime_routes as rr
from debripod.Library.roots import path_allowed_for_user, root_by_id, root_id_for_path, sync_user_roots
from debripod.storage import database, users


@pytest.fixture
def allowed(tmp_path):
    folder = tmp_path / "allowed"
    folder.mkdir()
    return folder


@pytest.fixture
def db_env(tmp_path, monkeypatch):
    monkeypatch.setenv("DEBRIPOD_DATABASE", str(tmp_path / "allowed-folders.sqlite3"))
    database.initialize_database()
    yield


def test_helper_allows_owner_anywhere(tmp_path, allowed):
    assert path_allowed_for_user("/", True, [])
    assert path_allowed_for_user(str(tmp_path), True, [str(allowed)])


def test_helper_default_empty_list_blocks_non_owner(allowed):
    assert not path_allowed_for_user(str(allowed), False, [])


def test_helper_accepts_allowed_folder_and_child_not_sibling_prefix(tmp_path, allowed):
    child = allowed / "music" / "rock"
    sibling = tmp_path / "allowed-evil"
    assert path_allowed_for_user(str(allowed), False, [str(allowed)])
    assert path_allowed_for_user(str(child), False, [str(allowed)])
    assert not path_allowed_for_user(str(sibling), False, [str(allowed)])


def test_helper_refuses_dotdot_escape(allowed):
    assert not path_allowed_for_user(str(allowed / ".." / "elsewhere"), False, [str(allowed)])


def test_helper_refuses_symlink_escape(tmp_path, allowed):
    outside = tmp_path / "outside"
    outside.mkdir()
    link = allowed / "link"
    os.symlink(outside, link, target_is_directory=True)
    assert not path_allowed_for_user(str(link), False, [str(allowed)])
    assert not path_allowed_for_user(str(link / "x"), False, [str(allowed)])


def test_helper_refuses_relative_and_empty_paths(allowed):
    assert not path_allowed_for_user("", False, [str(allowed)])
    assert not path_allowed_for_user("relative/dir", False, [str(allowed)])


class _Req:
    def __init__(self, body):
        self._body = body

    async def json(self):
        return self._body


def _save(monkeypatch, body, *, owner, allowed):
    monkeypatch.setattr(rr, "current_user", lambda request: SimpleNamespace(user_id="u1", role="owner" if owner else "user"))
    monkeypatch.setattr(rr, "is_owner", lambda user: bool(user and user.role == "owner"))
    monkeypatch.setattr(rr, "load_server_settings", lambda *a, **k: {"USER_ALLOWED_FOLDERS": [str(allowed)]})
    monkeypatch.setattr(rr, "_settings_scope", lambda request: "u1")
    return asyncio.run(rr.api_settings_save(_Req({"settings": body})))


@pytest.mark.parametrize("key", ["LIBRARY_FOLDERS", "DOWNLOAD_DIR", "SOULSEEK_DOWNLOAD_DIR", "YOUTUBE_DOWNLOAD_DIR"])
def test_non_owner_save_of_root_path_is_forbidden(monkeypatch, allowed, key):
    value = [{"path": "/"}] if key == "LIBRARY_FOLDERS" else "/"
    response = _save(monkeypatch, {key: value}, owner=False, allowed=allowed)
    assert response.status == 403
    assert "outside the folders the owner allows" in json.loads(response.text)["error"]


def test_non_owner_save_of_escape_via_dotdot_is_forbidden(monkeypatch, allowed):
    response = _save(monkeypatch, {"DOWNLOAD_DIR": str(allowed / ".." / "x")}, owner=False, allowed=allowed)
    assert response.status == 403


def test_non_owner_save_of_user_allowed_folders_is_forbidden(monkeypatch, allowed):
    # USER_ALLOWED_FOLDERS is a server key: non-owners are refused by the existing owner-only check.
    response = _save(monkeypatch, {"USER_ALLOWED_FOLDERS": ["/"]}, owner=False, allowed=allowed)
    assert response.status == 403


def test_owner_save_of_any_path_is_not_refused_by_the_check(monkeypatch, allowed):
    # The owner passes the path check; the handler then continues to persist, which we stub out.
    monkeypatch.setattr(rr, "_persist_app_settings", lambda updates, user_id: (_ for _ in ()).throw(RuntimeError("persist reached")))
    with pytest.raises(RuntimeError, match="persist reached"):
        _save(monkeypatch, {"DOWNLOAD_DIR": "/"}, owner=True, allowed=allowed)


def test_non_owner_disallowed_root_is_dropped_on_sync(db_env, allowed, tmp_path):
    outside = tmp_path / "outside-library"
    outside.mkdir()
    user = users.create_user("carol", "hash", role="user")
    user_id = user["user_id"]
    rid = root_id_for_path(str(outside))
    settings = {"LIBRARY_FOLDERS": [{"path": str(outside)}], "DOWNLOAD_DIR": str(outside)}
    sync_user_roots(user_id, settings, user_is_owner=False, allowed_folders=[str(allowed)])
    assert root_by_id(rid, user_id) is None


def test_non_owner_allowed_root_is_kept_on_sync(db_env, allowed):
    inside = allowed / "music"
    inside.mkdir()
    user = users.create_user("dave", "hash", role="user")
    user_id = user["user_id"]
    rid = root_id_for_path(str(inside))
    sync_user_roots(user_id, {"LIBRARY_FOLDERS": [{"path": str(inside)}]}, user_is_owner=False, allowed_folders=[str(allowed)])
    assert root_by_id(rid, user_id) is not None


def test_owner_root_is_not_restricted_on_sync(db_env, tmp_path, allowed):
    outside = tmp_path / "outside-owner"
    outside.mkdir()
    owner = users.create_user("erin", "hash", role="owner")
    rid = root_id_for_path(str(outside))
    sync_user_roots(owner["user_id"], {"LIBRARY_FOLDERS": [{"path": str(outside)}]}, user_is_owner=True, allowed_folders=[])
    assert root_by_id(rid, owner["user_id"]) is not None


def test_download_folder_refused_for_non_owner_outside_allowed(monkeypatch, allowed):
    monkeypatch.setattr(rr, "current_user", lambda request: SimpleNamespace(user_id="u1", role="user"))
    monkeypatch.setattr(rr, "load_server_settings", lambda *a, **k: {"USER_ALLOWED_FOLDERS": [str(allowed)]})
    assert rr._download_folder_refused(None, "/")
    assert not rr._download_folder_refused(None, str(allowed / "downloads"))


def test_mcp_download_refused_for_non_owner_outside_allowed(monkeypatch, allowed):
    from debripod import settings as settings_module
    from debripod.MCP import routes as mcp
    monkeypatch.setattr(settings_module, "load_server_settings", lambda *a, **k: {"USER_ALLOWED_FOLDERS": [str(allowed)]})
    user = SimpleNamespace(user_id="u1", role="user")
    with pytest.raises(RuntimeError, match="outside the folders"):
        mcp._mcp_refuse_disallowed_download(user, "/")
    with pytest.raises(RuntimeError, match="outside the folders"):
        mcp._mcp_refuse_disallowed_download(user, "")
    mcp._mcp_refuse_disallowed_download(user, str(allowed / "dl"))
    mcp._mcp_refuse_disallowed_download(SimpleNamespace(user_id="o", role="owner"), "/")


def _import_client(monkeypatch, allowed, role, saved):
    from aiohttp.test_utils import TestClient, TestServer
    monkeypatch.setattr(rr, "current_user", lambda request: SimpleNamespace(user_id="u1", role=role))
    monkeypatch.setattr(rr, "load_server_settings", lambda *a, **k: {"USER_ALLOWED_FOLDERS": [str(allowed)]})
    monkeypatch.setattr(rr, "_settings_scope", lambda request: "u1")
    monkeypatch.setattr(rr, "_persist_app_settings", lambda clean, user_id: saved.append(dict(clean)) or {})
    monkeypatch.setattr(rr, "_persist_server_settings", lambda server: saved.append(dict(server)))
    async def noop(*a, **k):
        return None
    monkeypatch.setattr(rr, "_invalidate_user_runtimes_for_server_settings", noop)
    monkeypatch.setattr(rr, "_reload_request_runtime", noop)
    monkeypatch.setattr(rr, "_kick_library_indexes_from_settings", lambda *a, **k: None)
    app = web.Application()
    app.router.add_post("/import", rr.api_settings_import)
    return app, TestClient, TestServer


def test_non_owner_import_of_root_library_folder_is_forbidden(monkeypatch, allowed):
    saved = []
    app, TestClient, TestServer = _import_client(monkeypatch, allowed, "user", saved)

    async def scenario():
        client = TestClient(TestServer(app))
        await client.start_server()
        try:
            response = await client.post("/import", json={"settings": {"LIBRARY_FOLDERS": [{"path": "/"}]}})
            assert response.status == 403
            assert saved == []
            inside = str(allowed / "music")
            response = await client.post("/import", json={"settings": {"LIBRARY_FOLDERS": [{"path": inside}]}})
            assert response.status == 200
            assert saved and saved[-1]["LIBRARY_FOLDERS"] == [{"path": inside}]
        finally:
            await client.close()
    asyncio.run(scenario())


def test_owner_import_of_any_library_folder_is_not_refused(monkeypatch, allowed):
    saved = []
    app, TestClient, TestServer = _import_client(monkeypatch, allowed, "owner", saved)

    async def scenario():
        client = TestClient(TestServer(app))
        await client.start_server()
        try:
            response = await client.post("/import", json={"settings": {"LIBRARY_FOLDERS": [{"path": "/"}]}})
            assert response.status == 200
            assert saved and saved[-1]["LIBRARY_FOLDERS"] == [{"path": "/"}]
        finally:
            await client.close()
    asyncio.run(scenario())
