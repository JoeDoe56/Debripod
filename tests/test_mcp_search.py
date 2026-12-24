"""The single MCP search: mixed sources, short rows, stable pages while slow sources finish."""
import asyncio
import json
from types import SimpleNamespace

from debripod.MCP import search as mcp_search
from debripod.MCP.library import short_id
from debripod.Services.search.models import ProviderSearchResponse


def _row(source, number, **extra):
    row = {"result_id": f"{source}:{number}", "provider_group": source, "source": source, "source_label": source, "kind": "song", "kind_label": "Song",
           "title": f"Pink Floyd {number}", "provider_data": {}}
    return {**row, **extra}


class _Provider:
    def __init__(self, group, rows, gate=None, error=""):
        self.provider_group, self.rows, self.gate, self.error, self.calls = group, rows, gate, error, 0

    async def search(self, query, context):
        self.calls += 1
        if self.gate:
            await self.gate.wait()
        return ProviderSearchResponse(self.provider_group, {"status": "unavailable" if self.error else "ok"}, self.rows, error=self.error)


def _soulseek(number, directory, count=228):
    files = [{"name": f"{n:03d} Song.flac", "path": f"{directory}\\{n:03d} Song.flac", "remote_path": f"{directory}\\{n:03d} Song.flac", "size": 10} for n in range(count)]
    return _row("soulseek", number, kind="directory", kind_label="Directory", title=directory.split("\\")[-1], files=files, size=33_255_475_577,
                provider_data={"user": "someone", "directory": directory})


def _runtime(**providers):
    named = {attr: providers.get(name) for name, attr in mcp_search.SOURCES.items()}
    return SimpleNamespace(user_id="u1", settings={}, search_runtime=SimpleNamespace(**named))


def test_sources_share_the_page_and_rows_stay_short():
    async def run():
        torrent = _row("torrent", 1, kind="torrent", title="Pink Floyd - p&middot;u&middot;l&middot;s&middot;e", provider_data={"seeders": 150, "magnet": "magnet:?" + "x" * 900})
        runtime = _runtime(
            library=_Provider("library", [_row("library", 1, artist="Pink Floyd", provider_data={"root_id": "r1", "rel": "a.flac"})]),
            youtube=_Provider("ytdlp", [_row("youtube", n) for n in range(300)]),
            soulseek=_Provider("soulseek", [_soulseek(1, "music\\Pink Floyd\\Pink Floyd The Wall\\Disc 5")]),
            torrents=_Provider("torrents", [torrent]))
        store = mcp_search.SearchStore()
        session = store.open(runtime, "pink floyd")
        await session.wait(5)
        out = session.results(limit=10)
        assert [row["source"] for row in out["items"][:4]] == ["library", "youtube", "soulseek", "torrents"]
        library, youtube, soulseek, found = out["items"][:4]
        assert library["id"] == short_id("song", "r1", "a.flac")
        assert youtube["artist"] == "unknown" and "duration" not in youtube
        assert (soulseek["title"], soulseek["files"], soulseek["type"], soulseek["size"]) == ("Pink Floyd The Wall / Disc 5", 228, "flac", "33.3 GB")
        assert (found["title"], found["size"], found["seeders"]) == ("Pink Floyd - p·u·l·s·e", "unknown", 150)
        assert len(json.dumps(out, ensure_ascii=False)) < 3000
        assert len(store.find("u1", soulseek["id"])["files"]) == 228
        assert store.find("other user", soulseek["id"]) is None and store.find("u1", "torrent:nope") is None
    asyncio.run(run())


def test_slow_source_does_not_hold_back_or_reorder_results():
    async def run():
        gate = asyncio.Event()
        slow = _Provider("soulseek", [_soulseek(n, f"music\\Pink Floyd {n}", 3) for n in range(4)], gate)
        runtime = _runtime(youtube=_Provider("ytdlp", [_row("youtube", n) for n in range(6)]), soulseek=slow)
        store = mcp_search.SearchStore()
        session = store.open(runtime, "Pink Floyd")
        await session.wait(0.1)
        first = session.results(limit=3)
        assert len(first["items"]) == 3 and first["sources"]["soulseek"]["status"] == "searching"
        gate.set()
        again = store.open(runtime, "pink floyd")
        assert again is session
        await again.wait(5)
        assert slow.calls == 1 and again.results(limit=3)["items"] == first["items"]
        rest = again.results(limit=20, offset=3)["items"]
        ids = [row["id"] for row in first["items"] + rest]
        assert len(ids) == len(set(ids)) == 10
        assert {row["source"] for row in rest[:2]} == {"youtube", "soulseek"}
        assert {row["kind"] for row in again.results(limit=20, kinds=["folder"])["items"]} == {"folder"}
    asyncio.run(run())


def test_a_failed_source_says_why_and_is_retried(monkeypatch):
    async def run():
        provider = _Provider("soulseek", [], error="Soulseek is still connecting")
        runtime = _runtime(soulseek=provider)
        store = mcp_search.SearchStore()
        session = store.open(runtime, "pink floyd", ["soulseek"])
        await session.wait(5)
        assert session.results(limit=5)["sources"]["soulseek"] == {"status": "failed", "results": 0, "error": "Soulseek is still connecting"}
        monkeypatch.setattr(mcp_search, "RETRY_FAILED_SECONDS", -1)
        await store.open(runtime, "pink floyd", ["soulseek"]).wait(5)
        assert provider.calls == 2
    asyncio.run(run())


def test_old_searches_are_dropped(monkeypatch):
    async def run():
        monkeypatch.setattr(mcp_search, "MAX_SESSIONS", 2)
        store = mcp_search.SearchStore()
        for query in ("one", "two", "three"):
            await store.open(_runtime(library=_Provider("library", [])), query).wait(5)
        assert [session.query for session in store.sessions.values()] == ["two", "three"]
    asyncio.run(run())


def test_each_engine_has_its_own_limit():
    async def run():
        runtime = _runtime(youtube=_Provider("ytdlp", [_row("youtube", n) for n in range(30)]), soulseek=_Provider("soulseek", [_soulseek(n, f"m\\Pink Floyd {n}", 1) for n in range(30)]))
        runtime.settings = {"MCP_YOUTUBE_SEARCH_LIMIT": 4, "MCP_SOULSEEK_SEARCH_LIMIT": 0, "YOUTUBE_SEARCH_LIMIT": 200}
        store = mcp_search.SearchStore()
        session = store.open(runtime, "pink floyd")
        await session.wait(5)
        assert session.settings["YOUTUBE_SEARCH_LIMIT"] == 4
        session.results(limit=3)
        rows = session.results(limit=100)["items"]
        assert [sum(row["source"] == name for row in rows) for name in ("youtube", "soulseek")] == [4, 30]
        runtime.settings = {**runtime.settings, "MCP_YOUTUBE_SEARCH_LIMIT": 0}
        assert store.open(runtime, "pink floyd") is not session
    asyncio.run(run())


def test_youtube_kinds_take_turns_so_channels_cannot_fill_the_page():
    from debripod.MCP.search import mix_kinds

    rows = [{"kind": "channel", "n": n} for n in range(40)]
    rows += [{"kind": "video", "n": n} for n in range(3)]
    rows += [{"kind": "song", "n": n} for n in range(2)]
    mixed = mix_kinds(rows)

    assert [(row["kind"], row["n"]) for row in mixed[:7]] == [
        ("song", 0), ("video", 0), ("channel", 0), ("song", 1), ("video", 1), ("channel", 1), ("video", 2),
    ]
    assert len(mixed) == len(rows)
    assert [row["n"] for row in mixed if row["kind"] == "channel"] == list(range(40))
