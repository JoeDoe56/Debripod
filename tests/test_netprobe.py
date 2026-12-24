"""The player's network check endpoint: ping and a capped, uncacheable speed test."""
import asyncio

from aiohttp.test_utils import make_mocked_request

from debripod import runtime_routes


def _call(query):
    req = make_mocked_request("GET", "/api/playback/netprobe" + query)
    return asyncio.run(runtime_routes.api_playback_netprobe(req))


def test_ping_is_empty_and_not_cached():
    r = _call("?bytes=0")
    assert r.body in (b"", None) or len(r.body) == 0
    assert r.headers["Cache-Control"] == "no-store"


def test_speed_test_returns_the_bytes_asked_for():
    assert len(_call("?bytes=200000").body) == 200000


def test_size_is_capped_and_bad_values_are_a_ping():
    assert len(_call("?bytes=99999999").body) == 1_000_000
    assert len(_call("?bytes=abc").body or b"") == 0
