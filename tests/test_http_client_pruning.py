from __future__ import annotations

import asyncio
import time

from debripod.Services import http as http_module
from debripod.Services.http import HttpClient


def _client() -> HttpClient:
    return HttpClient(session=None)  # type: ignore[arg-type]


def test_expired_cache_entries_are_pruned():
    client = _client()
    now = time.monotonic()
    client._cache["old"] = (now - 1.0, b"", {}, 200)
    client._cache["new"] = (now + 60.0, b"", {}, 200)
    client._prune_cache(now)
    assert list(client._cache) == ["new"]


def test_cache_is_capped_and_keeps_latest_expiry():
    client = _client()
    now = time.monotonic()
    for i in range(http_module._CACHE_MAX_ENTRIES + 10):
        client._cache[f"k{i}"] = (now + 100 + i, b"", {}, 200)
    client._prune_cache(now)
    assert len(client._cache) == http_module._CACHE_MAX_ENTRIES
    assert "k0" not in client._cache
    assert f"k{http_module._CACHE_MAX_ENTRIES + 9}" in client._cache


def test_idle_key_locks_are_released():
    client = _client()

    async def scenario():
        async with client._key_lock("a"):
            assert "a" in client._locks
        assert client._locks == {}

    asyncio.run(scenario())
