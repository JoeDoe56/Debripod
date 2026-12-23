"""The app's search limits per engine reach each source, and 0 means no limit."""
import asyncio
import json
import sqlite3
from types import SimpleNamespace

import pytest

from debripod.Services import ytdlp_runner
from debripod.Services.soulseek import SoulseekService
from debripod.Services.torrent_search import TorrentSearchProvider
from debripod.Services.ytdlp_search import YtdlpSearchProvider
from debripod.settings import DEFAULT_APP_SETTINGS, _coerce_setting
from debripod.storage.migrations import _v19


def _context(**settings):
    return SimpleNamespace(settings=settings)


@pytest.mark.parametrize(("limit", "expected"), [(70, ["--playlist-end", "70"]), (0, [])])
def test_youtube_limit_is_passed_to_ytdlp(monkeypatch, limit, expected):
    calls = []

    class _Process:
        returncode = 0

        async def communicate(self):
            return json.dumps({"entries": []}).encode(), b""

    async def fake_exec(*args, **_kwargs):
        calls.append(list(args))
        return _Process()

    monkeypatch.setattr(ytdlp_runner.asyncio, "create_subprocess_exec", fake_exec)
    asyncio.run(YtdlpSearchProvider().search("test", _context(YOUTUBE_SEARCH_LIMIT=limit)))
    assert calls
    for args in calls:
        at = args.index("--playlist-end") if "--playlist-end" in args else len(args)
        assert args[at:at + 2] == expected


@pytest.mark.parametrize(("limit", "expected"), [(2, 2), (0, 5)])
def test_torrent_limit_applies_to_each_source(monkeypatch, limit, expected):
    class _Adapter:
        source_id = source_label = "fake"

        async def search(self, _query, _context):
            return list(range(5))

    monkeypatch.setattr(TorrentSearchProvider, "_result", staticmethod(lambda hit: {"n": hit}))
    response = asyncio.run(TorrentSearchProvider([_Adapter()]).search("test", _context(TORRENT_SEARCH_MAX_RESULTS=limit)))
    assert [row["n"] for row in response.results] == list(range(expected))


@pytest.mark.parametrize(("limit", "expected"), [(2, 2), (0, 5)])
def test_soulseek_limit(limit, expected):
    replies = [SimpleNamespace(username=f"u{n}", shared_items=[SimpleNamespace(filename=f"music\\{n}.flac", filesize=1)]) for n in range(5)]

    async def search(_query):
        return SimpleNamespace(results=replies)

    service = object.__new__(SoulseekService)
    service._client = SimpleNamespace(searches=SimpleNamespace(search=search))
    service.search_timeout_sec = 0.3
    service.search_max_results = limit
    assert len(asyncio.run(service._search_coro("test"))) == expected


def test_limits_accept_zero_but_not_less():
    for key in ("YOUTUBE_SEARCH_LIMIT", "SOULSEEK_SEARCH_MAX_RESULTS", "TORRENT_SEARCH_MAX_RESULTS"):
        assert [_coerce_setting(key, value) for value in (0, -5, "30")] == [0, 0, 30]
        assert _coerce_setting(key, "x") == DEFAULT_APP_SETTINGS[key] > 0


def test_migration_clears_only_the_old_youtube_default():
    conn = sqlite3.connect(":memory:")
    conn.execute("CREATE TABLE app_settings(user_id TEXT, key TEXT, value_json TEXT, updated_at REAL)")
    conn.executemany("INSERT INTO app_settings VALUES(?,?,?,0)", [
        ("", "YOUTUBE_SEARCH_LIMIT", "24"), ("a", "YOUTUBE_SEARCH_LIMIT", "24"),
        ("b", "YOUTUBE_SEARCH_LIMIT", "50"), ("a", "SEARCH_HISTORY_MAX_ITEMS", "24"),
    ])
    _v19(conn)
    assert conn.execute("SELECT user_id,key,value_json FROM app_settings ORDER BY user_id").fetchall() == [
        ("a", "SEARCH_HISTORY_MAX_ITEMS", "24"), ("b", "YOUTUBE_SEARCH_LIMIT", "50"),
    ]
