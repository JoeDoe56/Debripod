import asyncio
import json
from types import SimpleNamespace

from debripod import runtime_routes as routes


def _request(rel):
    return SimpleNamespace(query={"root_id": "root", "rel": rel})


def _setup(tmp_path, monkeypatch, name):
    (tmp_path / name).write_bytes(b"fixture")
    monkeypatch.setattr(routes, "_request_root_by_id", lambda *_: (None, None, str(tmp_path), None))
    monkeypatch.setattr(routes, "file_meta_cached", lambda *_: {"title": "Tag Title"})


def test_video_episode_title_comes_from_tvmaze(tmp_path, monkeypatch):
    _setup(tmp_path, monkeypatch, "Show.Name.S01E02.Pilot.mkv")
    calls = []

    async def fake(show, season, episode):
        calls.append((show, season, episode))
        return {"episode_title": "The Real Title"}

    monkeypatch.setattr(routes, "normalized_episode_information", fake)
    response = asyncio.run(routes.api_library_filemeta(_request("Show.Name.S01E02.Pilot.mkv")))
    body = json.loads(response.text)
    assert body["title"] == "The Real Title"
    assert body["file_title"] == "Tag Title"
    assert calls and calls[0][1:] == (1, 2)


def test_video_lookup_error_falls_back_to_tag_title(tmp_path, monkeypatch):
    _setup(tmp_path, monkeypatch, "Show.Name.S01E02.Pilot.mkv")

    async def fake(*_):
        raise OSError("offline")

    monkeypatch.setattr(routes, "normalized_episode_information", fake)
    body = json.loads(asyncio.run(routes.api_library_filemeta(_request("Show.Name.S01E02.Pilot.mkv"))).text)
    assert body["title"] == "Tag Title"


def test_video_lookup_timeout_falls_back_without_waiting(tmp_path, monkeypatch):
    _setup(tmp_path, monkeypatch, "Show.Name.S01E02.Pilot.mkv")
    monkeypatch.setattr(routes, "_EPISODE_TITLE_TIMEOUT_SECONDS", 0.05)

    async def slow(*_):
        await asyncio.sleep(5)
        return {"episode_title": "Too Late"}

    monkeypatch.setattr(routes, "normalized_episode_information", slow)
    body = json.loads(asyncio.run(routes.api_library_filemeta(_request("Show.Name.S01E02.Pilot.mkv"))).text)
    assert body["title"] == "Tag Title"


def test_non_episode_video_does_not_look_up(tmp_path, monkeypatch):
    _setup(tmp_path, monkeypatch, "Movie (2019).mkv")

    async def fake(*_):
        raise AssertionError("no episode lookup for a movie")

    monkeypatch.setattr(routes, "normalized_episode_information", fake)
    body = json.loads(asyncio.run(routes.api_library_filemeta(_request("Movie (2019).mkv"))).text)
    assert body["title"] == "Tag Title"
