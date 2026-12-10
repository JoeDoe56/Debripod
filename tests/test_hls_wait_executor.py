"""HLS segment/init waits and YouTube stream prep must run on their own executors, not the default one."""
from __future__ import annotations

import asyncio
import concurrent.futures
import threading
import time
from types import SimpleNamespace

import pytest
from aiohttp import web
from aiohttp.test_utils import TestClient, TestServer

import debripod.runtime_routes as rr
from debripod.playback import hls as hls_play
from debripod.runtime_routes import hls_file, stream

SEGMENT_URL = "/hls/abcd/v0/3.m4s?access_token=x"


class _BlockingSession:
    def __init__(self):
        self.plan = SimpleNamespace(kind="video", variant=lambda name: object())
        self.release = threading.Event()
        self.thread_names = []

    def _wait(self):
        self.thread_names.append(threading.current_thread().name)
        self.release.wait(10)
        return None

    def wait_init(self, variant, timeout=0):
        return self._wait()

    def wait_segment(self, variant, index, timeout=0):
        return self._wait()


@pytest.fixture
def blocking_session(monkeypatch):
    session = _BlockingSession()
    monkeypatch.setattr(hls_play, "session_by_key", lambda key: session)
    monkeypatch.setattr(rr, "_hls_access_allowed", lambda token, user_id, key: True)
    monkeypatch.setattr(rr, "_current_user_id", lambda request: "user-1")
    yield session
    session.release.set()


@pytest.fixture
def youtube_stream(monkeypatch):
    release = threading.Event()
    names = []

    def blocked_prepare(url, item):
        names.append(threading.current_thread().name)
        release.wait(10)
        raise RuntimeError("prep finished without a file")

    monkeypatch.setattr(rr, "_search_stream_get_or_restore", lambda relpath, runtime: {"source": "youtube", "url": "https://example.invalid/v"})
    monkeypatch.setattr(rr, "_prepare_youtube_stream_file", blocked_prepare)
    monkeypatch.setattr(rr, "user_runtime_for", lambda request: None)
    yield SimpleNamespace(names=names, release=release)
    release.set()


def _app():
    app = web.Application()
    app.router.add_get("/hls/{key}/{variant}/{name}", hls_file)
    app.router.add_get("/stream/{root_id}/{relpath:.*}", stream)
    return app


def test_hls_segment_wait_runs_on_dedicated_executor(blocking_session):
    blocking_session.release.set()

    async def scenario():
        async with TestClient(TestServer(_app())) as client:
            response = await client.get(SEGMENT_URL)
            assert response.status == 503

    asyncio.run(scenario())
    assert len(blocking_session.thread_names) == 1
    assert blocking_session.thread_names[0].startswith("debripod-hls-wait"), blocking_session.thread_names


def test_long_hls_wait_does_not_block_other_to_thread_calls(blocking_session):
    async def scenario():
        loop = asyncio.get_running_loop()
        # One default worker: if the HLS wait used the default pool, the call below could not run.
        default_pool = concurrent.futures.ThreadPoolExecutor(max_workers=1)
        loop.set_default_executor(default_pool)
        try:
            async with TestClient(TestServer(_app())) as client:
                pending = asyncio.ensure_future(client.get(SEGMENT_URL))
                deadline = time.monotonic() + 5
                while not blocking_session.thread_names and time.monotonic() < deadline:
                    await asyncio.sleep(0.02)
                assert blocking_session.thread_names, "segment wait never started"
                assert await asyncio.wait_for(asyncio.to_thread(lambda: "ok"), timeout=5) == "ok"
                blocking_session.release.set()
                response = await pending
                assert response.status == 503
        finally:
            default_pool.shutdown(wait=False)

    asyncio.run(scenario())


def test_blocked_youtube_prep_runs_on_dedicated_executor(youtube_stream):
    async def scenario():
        async with TestClient(TestServer(_app())) as client:
            response = await client.get(f"/stream/{rr.SEARCH_STREAM_ROOT_ID}/abc")
            assert response.status == 502

    asyncio.run(scenario())
    assert len(youtube_stream.names) == 1
    assert youtube_stream.names[0].startswith("debripod-ytdlp-stream"), youtube_stream.names


def test_long_youtube_prep_does_not_block_other_to_thread_calls(youtube_stream):
    async def scenario():
        loop = asyncio.get_running_loop()
        # One default worker: if the YouTube prep used the default pool, the call below could not run.
        default_pool = concurrent.futures.ThreadPoolExecutor(max_workers=1)
        loop.set_default_executor(default_pool)
        try:
            async with TestClient(TestServer(_app())) as client:
                pending = asyncio.ensure_future(client.get(f"/stream/{rr.SEARCH_STREAM_ROOT_ID}/abc"))
                deadline = time.monotonic() + 5
                while not youtube_stream.names and time.monotonic() < deadline:
                    await asyncio.sleep(0.02)
                assert youtube_stream.names, "youtube prep never started"
                assert await asyncio.wait_for(asyncio.to_thread(lambda: "ok"), timeout=5) == "ok"
                youtube_stream.release.set()
                response = await pending
                assert response.status == 502
        finally:
            default_pool.shutdown(wait=False)

    asyncio.run(scenario())
