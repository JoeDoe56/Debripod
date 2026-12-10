from __future__ import annotations

import os
import sqlite3
import time

import pytest

from debripod.storage import database


@pytest.fixture
def db(tmp_path, monkeypatch):
    monkeypatch.setenv("DEBRIPOD_DATABASE", str(tmp_path / "db-size.sqlite3"))
    database.initialize_database()
    yield tmp_path


def test_trim_recent_keeps_the_newest_hundred_entries():
    from debripod.playback.state import RECENT_MAX_ITEMS, _trim_recent

    recent = [{"n": i} for i in range(RECENT_MAX_ITEMS + 50)]
    trimmed = _trim_recent(recent)
    assert RECENT_MAX_ITEMS == 100
    assert len(trimmed) == 100
    assert trimmed[0] == {"n": 0}
    assert trimmed[-1] == {"n": 99}


def test_search_cache_round_trips_through_blob(db):
    from debripod.Library import library_db as ldb

    payload = {"items": [{"title": "Song " + str(i)} for i in range(200)]}
    ldb.save_search_cache("live", "youtube", "q", {"x": 1}, payload, ttl_seconds=3600)
    loaded = ldb.load_search_cache("live")
    assert loaded["payload"] == payload
    assert loaded["engine"] == "youtube"
    assert loaded["q"] == "q"
    assert loaded["extra"] == {"x": 1}
    with ldb.library_db() as conn:
        row = conn.execute(
            "SELECT payload_json, payload_blob, payload_codec FROM search_cache WHERE cache_key='live'"
        ).fetchone()
    assert row["payload_json"] == ""
    assert bytes(row["payload_blob"])[:4] == b"DPB1"


def test_search_cache_reads_legacy_raw_json_rows(db):
    from debripod.Library import library_db as ldb

    with ldb.library_db() as conn:
        conn.execute(
            "INSERT INTO search_cache(cache_key, source, query, extra_json, saved_at, expires_at, payload_json)"
            " VALUES('legacy','youtube','q','{}',?,NULL,'{\"a\": 2}')",
            (time.time(),),
        )
    assert ldb.load_search_cache("legacy")["payload"] == {"a": 2}


def test_expired_search_cache_rows_are_deleted(db):
    from debripod.Library import library_db as ldb

    ldb.save_search_cache("stale", "youtube", "old", {}, {"a": 1}, ttl_seconds=3600)
    with ldb.library_db() as conn:
        conn.execute("UPDATE search_cache SET expires_at=? WHERE cache_key='stale'", (time.time() - 10,))
    assert ldb.load_search_cache("stale") is None
    with ldb.library_db() as conn:
        assert conn.execute("SELECT COUNT(*) FROM search_cache WHERE cache_key='stale'").fetchone()[0] == 0

    ldb.save_search_cache("stale2", "youtube", "old", {}, {"a": 1}, ttl_seconds=3600)
    with ldb.library_db() as conn:
        conn.execute("UPDATE search_cache SET expires_at=? WHERE cache_key='stale2'", (time.time() - 10,))
    ldb.save_search_cache("fresh2", "youtube", "new", {}, {"b": 2}, ttl_seconds=3600)
    with ldb.library_db() as conn:
        assert conn.execute("SELECT COUNT(*) FROM search_cache WHERE cache_key='stale2'").fetchone()[0] == 0


def test_v17_drops_non_fifteen_hz_analysis_and_expired_search_cache():
    from debripod.storage import migrations

    conn = sqlite3.connect(":memory:")
    conn.execute("CREATE TABLE visualizer_analysis(analysis_key TEXT PRIMARY KEY, analysis_rate_hz INTEGER NOT NULL DEFAULT 30)")
    conn.executemany("INSERT INTO visualizer_analysis VALUES(?,?)", [("old", 30), ("new", 15)])
    conn.execute("CREATE TABLE search_cache(cache_key TEXT PRIMARY KEY, expires_at REAL)")
    now = time.time()
    conn.executemany(
        "INSERT INTO search_cache VALUES(?,?)",
        [("expired", now - 3600), ("live", now + 3600), ("forever", None)],
    )
    migrations._v17(conn)
    assert [r[0] for r in conn.execute("SELECT analysis_key FROM visualizer_analysis")] == ["new"]
    assert {r[0] for r in conn.execute("SELECT cache_key FROM search_cache")} == {"live", "forever"}
    assert any(version == 17 and name == "fifteen_hz_visualizer_analysis" for version, name, _fn in migrations.MIGRATIONS)
    assert [n for v, n, _f in migrations.MIGRATIONS if v == 17] == ["fifteen_hz_visualizer_analysis"]
    conn.close()


def test_youtube_stream_prune_removes_only_files_older_than_seven_days(tmp_path):
    from debripod.Services import youtube

    folder = tmp_path / "ytdlp"
    folder.mkdir()
    old = folder / ("a" * 40 + ".mp4")
    new = folder / ("b" * 40 + ".m4a")
    old.write_bytes(b"x")
    new.write_bytes(b"y")
    eight_days_ago = time.time() - 8 * 24 * 3600
    os.utime(old, (eight_days_ago, eight_days_ago))
    assert youtube._prune_youtube_stream_cache(str(folder)) == 1
    assert not old.exists()
    assert new.exists()


def test_youtube_stream_prune_runs_at_most_once_per_interval(monkeypatch):
    from debripod.Services import youtube

    calls = []
    monkeypatch.setattr(youtube, "_prune_youtube_stream_cache", lambda folder, **kw: calls.append(folder) or 0)
    monkeypatch.setattr(youtube, "_YOUTUBE_STREAM_LAST_PRUNE", 0.0)
    youtube._maybe_prune_youtube_stream_cache("f")
    youtube._maybe_prune_youtube_stream_cache("f")
    assert len(calls) == 1
