from __future__ import annotations

import asyncio
import json

import pytest

from debripod import runtime_routes as rr
from debripod.auth import UserContext
from debripod.Library.roots import _parse_library_folder_spec, clean_library_folders, new_library_folder_problem


@pytest.fixture
def home(monkeypatch, tmp_path):
    (tmp_path / "Music").mkdir()
    monkeypatch.setenv("HOME", str(tmp_path))
    monkeypatch.setenv("USERPROFILE", str(tmp_path))
    return tmp_path


def test_home_shortcut_and_quotes_become_a_full_path_once(home):
    music = str(home / "Music")
    typed = [{"path": music, "mode": "meta"}, {"path": f"'{music}'", "mode": "meta"}]
    assert clean_library_folders(typed) == [{"path": music, "mode": "meta"}]
    cleaned = clean_library_folders([{"path": "~/Music", "mode": "meta"}])
    assert new_library_folder_problem(cleaned, []) == ""


def test_home_shortcut_saved_by_an_older_version_is_used(home):
    assert _parse_library_folder_spec({"path": "~/Music"})[1] == str((home / "Music").resolve())


def test_new_folder_must_be_a_full_path_that_exists(home):
    assert "full folder path" in new_library_folder_problem([{"path": "Users/alice/Music"}], [])
    assert "not found" in new_library_folder_problem([{"path": str(home / "Nope")}], [])


def test_a_saved_folder_that_is_missing_does_not_block_saving(home):
    gone = {"path": str(home / "Unplugged")}
    assert new_library_folder_problem([gone, {"path": str(home / "Music")}], [gone]) == ""


def test_save_route_reports_an_unusable_folder_and_saves_nothing(monkeypatch):
    class Req:
        async def json(self):
            return {"settings": {"LIBRARY_FOLDERS": [{"path": "Users/alice/Music", "mode": "meta"}]}}

    saved = []
    monkeypatch.setattr(rr, "current_user", lambda request: UserContext("u1", "alice", "owner"))
    monkeypatch.setattr(rr, "_settings_scope", lambda request: "u1")
    monkeypatch.setattr(rr, "ensure_app_settings", lambda *a, **kw: {"LIBRARY_FOLDERS": []})
    monkeypatch.setattr(rr, "_persist_app_settings", lambda *a: saved.append(a))
    response = asyncio.run(rr.api_settings_save(Req()))
    assert response.status == 400
    assert "full folder path" in json.loads(response.body)["error"]
    assert saved == []
