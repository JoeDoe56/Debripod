"""stream_info route: which HLS variant a file is playing, per user, with expiry."""
from __future__ import annotations

import asyncio
from types import SimpleNamespace

import pytest
from aiohttp import web
from aiohttp.test_utils import TestClient, TestServer

import debripod.runtime_routes as rr
from debripod.playback import hls as hls_play
from debripod.runtime_routes import USER_RUNTIME_KEY, hls_file

ALICE = "alice-id"
BOB = "bob-id"
ROOT = "r1"
KEY = "abc123"
INFO_URL = f"/api/playback/stream_info?root_id={ROOT}&rel=song.flac"


@web.middleware
async def _as_user(request, handler):
    user_id = str(request.headers.get("X-Test-User") or "")
    if user_id:
        request[USER_RUNTIME_KEY] = SimpleNamespace(user_id=user_id, settings_scope=user_id)
    return await handler(request)


@pytest.fixture(autouse=True)
def _reset_hls_state():
    # Module-level HLS access/variant state persists across tests; start each test clean.
    with rr._HLS_ACCESS_LOCK:
        rr._HLS_VARIANT_SEEN.clear()
        rr._HLS_ACCESS.clear()
    yield
    with rr._HLS_ACCESS_LOCK:
        rr._HLS_VARIANT_SEEN.clear()
        rr._HLS_ACCESS.clear()


def _app():
    app = web.Application(middlewares=[_as_user])
    app.router.add_get("/api/playback/stream_info", rr.api_playback_stream_info)
    app.router.add_get("/hls/{key}/{variant}/{name}", hls_file)
    return app


@pytest.fixture
def env(tmp_path, monkeypatch):
    (tmp_path / "song.flac").write_bytes(b"x")
    seg = tmp_path / "0.m4s"
    seg.write_bytes(b"segment")
    plan = SimpleNamespace(
        key=KEY, kind="audio",
        variant=lambda name: SimpleNamespace(name=name) if name in ("aac256", "alac", "aac128") else None,
    )
    session = SimpleNamespace(plan=plan, wait_segment=lambda variant, index, *a, **k: str(seg))
    monkeypatch.setattr(rr, "root_by_id", lambda root_id, user_id: (root_id, "Music", str(tmp_path), "metadata") if root_id == ROOT else None)
    monkeypatch.setattr(hls_play, "probe_media", lambda path: SimpleNamespace(audio={"codec_name": "flac"}, video=None))
    monkeypatch.setattr(hls_play, "session_for", lambda path: session)
    monkeypatch.setattr(hls_play, "session_by_key", lambda key: session if key == KEY else None)
    return SimpleNamespace(tmp=tmp_path)


def test_no_hls_reports_source_and_null_playing(env):
    async def scenario():
        async with TestClient(TestServer(_app())) as client:
            resp = await client.get(INFO_URL, headers={"X-Test-User": ALICE})
            return resp.status, await resp.json()

    status, body = asyncio.run(scenario())
    assert status == 200
    assert body == {"ok": True, "source": "FLAC", "playing": None, "variant": None}


def test_segment_request_sets_playing_label_for_that_user(env):
    async def scenario():
        async with TestClient(TestServer(_app())) as client:
            token = rr._new_hls_access_token(ALICE, ROOT, KEY)
            seg = await client.get(f"/hls/{KEY}/alac/0.m4s?access_token={token}", headers={"X-Test-User": ALICE})
            assert seg.status == 200
            info = await client.get(INFO_URL, headers={"X-Test-User": ALICE})
            return await info.json()

    assert asyncio.run(scenario()) == {"ok": True, "source": "FLAC", "playing": "ALAC", "variant": "alac"}


def test_another_users_segment_is_not_visible_and_cannot_be_fetched(env):
    async def scenario():
        async with TestClient(TestServer(_app())) as client:
            token = rr._new_hls_access_token(ALICE, ROOT, KEY)
            stolen = await client.get(f"/hls/{KEY}/alac/0.m4s?access_token={token}", headers={"X-Test-User": BOB})
            seg = await client.get(f"/hls/{KEY}/aac128/0.m4s?access_token={token}", headers={"X-Test-User": ALICE})
            assert seg.status == 200
            bob_info = await (await client.get(INFO_URL, headers={"X-Test-User": BOB})).json()
            return stolen.status, bob_info

    stolen_status, bob_info = asyncio.run(scenario())
    assert stolen_status == 404
    assert bob_info["playing"] is None


def test_playing_label_expires_with_the_access_ttl(env):
    token = rr._new_hls_access_token(ALICE, ROOT, KEY)
    rr._hls_note_variant(token, ALICE, KEY, "alac")
    # Age the record past the TTL instead of sleeping, so the test is deterministic.
    rr._HLS_VARIANT_SEEN[token]["at"] -= rr._HLS_ACCESS_TTL_SECONDS + 1

    async def scenario():
        async with TestClient(TestServer(_app())) as client:
            return await (await client.get(INFO_URL, headers={"X-Test-User": ALICE})).json()

    assert asyncio.run(scenario())["playing"] is None
    assert token not in rr._HLS_VARIANT_SEEN
