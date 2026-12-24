"""The MCP tools: short results, clear errors, and ids that work from one tool to the next."""
import asyncio
import json
from types import SimpleNamespace

import pytest

from debripod.MCP import routes as server
from debripod.MCP import tools as mcp_tools
from debripod.MCP.library import LibraryView
from debripod.MCP.tools import TOOLS, ToolError, Tools
from debripod.playback import state as playback_state
from tests.test_mcp_library_view import DATA
from tests.test_mcp_search import _Provider, _row, _runtime, _soulseek


@pytest.fixture
def tools(monkeypatch):
    magnetless = _row("torrent", 1, kind="torrent", title="Pink Floyd Pulse", provider_data={"infohash": "ab" * 20, "seeders": 3})
    runtime = _runtime(soulseek=_Provider("soulseek", [_soulseek(1, "music\\Pink Floyd\\The Wall", 30)]), torrents=_Provider("torrents", [magnetless]))
    runtime.lastfm, runtime.playback = None, playback_state.PlaybackRuntime()
    monkeypatch.setattr(mcp_tools, "SEARCHES", mcp_tools.SearchStore())
    monkeypatch.setattr(mcp_tools, "list_media_likes", lambda _user: [])
    out = Tools(runtime, SimpleNamespace(session=None))

    async def view():
        return LibraryView(DATA, roots=[("r1", "Sorted"), ("r2", "debrid")])

    monkeypatch.setattr(out, "_view", view)
    monkeypatch.setattr(out, "_roots", lambda: [])
    return out


def test_library_sections(tools):
    async def run():
        assert (await tools.call("debripod_library", {"section": "overview"}))["counts"]["albums"] == 2
        for section in mcp_tools.SECTIONS[1:]:
            assert (await tools.call("debripod_library", {"section": section}))["section"] == section
        albums = await tools.call("debripod_library", {"section": "albums", "query": "post"})
        songs = (await tools.call("debripod_details", {"id": albums["items"][0]["id"]}))["songs"]
        assert [song["title"] for song in songs["items"]] == ["Army of Me", "Hyperballad"]
        song = await tools.call("debripod_details", {"id": songs["items"][0]["id"]})
        assert song["file"] == "Sorted/Bjork/Post/01.flac"
        for wrong, message in [({"section": "nope"}, "Use:"), ({"section": "artists", "artist": "x"}, "does not take"), ({"section": "songs", "limit": "x"}, "whole number"),
                               ({"section": "folders", "path": "x"}, "No folder"), ({"section": "episodes", "show": "Sopranos"}, "No single show")]:
            with pytest.raises(ToolError, match=message):
                await tools.call("debripod_library", wrong)
    asyncio.run(run())


def test_search_then_download(tools, monkeypatch):
    started = []

    async def soulseek(user, directory, files, _runtime, _title):
        started.append((user, directory, [item["name"] for item in files]))
        return {"task_id": "a" * 32, "file_count": len(files)}

    async def debrid(_title, magnet, _http, _runtime):
        started.append(magnet)
        raise RuntimeError("No files found in torrent")

    monkeypatch.setattr(server, "_mcp_start_slsk_download", soulseek)
    monkeypatch.setattr(server, "_mcp_start_debrid_download", debrid)

    async def run():
        found = await tools.call("debripod_search", {"query": "pink floyd"})
        assert len(json.dumps(found)) < 1200
        folder, torrent = found["items"]
        files = (await tools.call("debripod_details", {"id": folder["id"], "limit": 5}))["file_list"]
        assert (files["total"], len(files["items"]), files["next_offset"]) == (30, 5, 5)
        out = await tools.call("debripod_download", {"id": folder["id"], "files": [2, 3]})
        assert out["files"] == 2 and started[0] == ("someone", "music\\Pink Floyd\\The Wall", ["001 Song.flac", "002 Song.flac"])
        with pytest.raises(ToolError, match="No files found in torrent"):
            await tools.call("debripod_download", {"id": torrent["id"]})
        assert started[1] == "magnet:?xt=urn:btih:" + "ab" * 20
        for args, message in [({"id": "torrent:x"}, "search again"), ({"id": folder["id"], "files": [99]}, "1 to 30"), ({"id": "song:x"}, "already in the library")]:
            with pytest.raises(ToolError, match=message):
                await tools.call("debripod_download", args)
    asyncio.run(run())


def test_downloads_and_recents_are_short(tools, monkeypatch):
    files = [{"name": f"{n}.mkv", "state": "complete" if n < 30 else "failed", "done": 10 if n < 30 else 0, "total": 10, "raw": "x" * 5000}
             for n in range(60)]
    task = SimpleNamespace(id="b" * 32, title="Show", source="debrid", state="error", paused=False, created=1.0, overall_done=5, overall_total=10,
                           message="Some files failed", debrid_files=files, slsk_files=[], youtube_files=[])
    monkeypatch.setattr(tools, "_tasks", lambda: [task])
    monkeypatch.setattr(mcp_tools, "playback_snapshot_public", lambda _runtime: {"now": None, "recent": [
        {"media": "video", "root_id": "r2", "rel": "Heat.mkv", "title": "Heat", "position": 60, "duration": 600, "ts": 1.0, "playlist": {"items": ["x" * 5000]}}]})

    async def run():
        listed = await tools.call("debripod_downloads", {"state": "failed"})
        assert listed["items"][0]["percent"] == 50 and len(json.dumps(listed)) < 400
        one = await tools.call("debripod_downloads", {"id": listed["items"][0]["id"]})
        assert one["files"]["total"] == 60 and len(json.dumps(one)) < 2500
        recent = await tools.call("debripod_recent", {})
        assert len(json.dumps(recent)) < 400
        assert (await tools.call("debripod_details", {"id": recent["items"][0]["id"]}))["title"] == "Heat"
    asyncio.run(run())


def test_tool_list_is_complete_and_small():
    assert len(json.dumps(TOOLS)) < 12000
    for tool in TOOLS:
        assert tool["description"] and tool["annotations"]["title"]
        assert set(tool["inputSchema"]["required"]) <= set(tool["inputSchema"]["properties"])
