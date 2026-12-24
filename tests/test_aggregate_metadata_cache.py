"""Aggregate library metadata: result cache and show-alias save behaviour."""
from __future__ import annotations

import asyncio

import debripod.runtime_routes as rr


def _install_fakes(monkeypatch, *, building=False, aliases=None):
    saves = []
    gets = {"count": 0}

    def fake_get_index(rid):
        gets["count"] += 1
        return {
            "tracks": [{"rel": "a.mp3", "artist": "A", "album": "B"}],
            "videos": [],
            "movies": [],
            "shows": [{"label": "Show A", "episodes": []}],
        }

    monkeypatch.setattr(rr, "root_objects", lambda uid: [{"id": "r1", "path": "/music"}])
    monkeypatch.setattr(rr, "ensure_index_async", lambda *a, **k: None)
    monkeypatch.setattr(rr, "get_index", fake_get_index)
    monkeypatch.setattr(rr, "index_building_status", lambda: (building, {"r1": building}))
    monkeypatch.setattr(rr, "load_show_aliases", lambda root_id: dict(aliases or {}))
    monkeypatch.setattr(rr, "save_show_aliases", lambda root_id, data: saves.append((root_id, dict(data))))
    rr._AGGREGATE_METADATA_CACHE.clear()
    return saves, gets


def test_second_call_with_same_versions_does_not_rebuild(monkeypatch):
    saves, gets = _install_fakes(monkeypatch)
    versions = {"r1": 3}
    first, building1 = asyncio.run(rr._aggregate_metadata_cached("u1", versions))
    second, building2 = asyncio.run(rr._aggregate_metadata_cached("u1", dict(versions)))
    assert gets["count"] == 1
    assert building1 is False and building2 is False
    assert first == second
    assert first["version"] == 3


def test_new_versions_rebuild(monkeypatch):
    _saves, gets = _install_fakes(monkeypatch)
    asyncio.run(rr._aggregate_metadata_cached("u1", {"r1": 1}))
    asyncio.run(rr._aggregate_metadata_cached("u1", {"r1": 2}))
    assert gets["count"] == 2


def test_building_result_is_not_cached(monkeypatch):
    _install_fakes(monkeypatch, building=True)
    asyncio.run(rr._aggregate_metadata_cached("u1", {"r1": 1}))
    assert rr._AGGREGATE_METADATA_CACHE == {}


def test_alias_save_skipped_when_unchanged(monkeypatch):
    raw = rr.normalize_show_key("Show A")
    saves, _gets = _install_fakes(monkeypatch, aliases={raw: raw})
    asyncio.run(rr._aggregate_metadata_cached("u1", {"r1": 1}))
    assert saves == []


def test_cache_is_bounded(monkeypatch):
    _install_fakes(monkeypatch)
    for version in range(10):
        asyncio.run(rr._aggregate_metadata_cached("u1", {"r1": version}))
    assert len(rr._AGGREGATE_METADATA_CACHE) <= rr._AGGREGATE_METADATA_CACHE_LIMIT
