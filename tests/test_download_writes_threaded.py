from __future__ import annotations

import asyncio
import threading
from types import SimpleNamespace

import pytest

from debripod import runtime_debrid_downloads as downloads
from debripod.Services import http as http_module
from debripod.Services.http import HttpClient


LOOP_THREAD = threading.main_thread()


def _recording_open(log, real_open=open):
    def fake_open(path, mode="r", *args, **kwargs):
        handle = real_open(path, mode, *args, **kwargs)

        class Wrapped:
            def write(self, data):
                log["write_threads"].append(threading.current_thread())
                return handle.write(data)

            def close(self):
                log["closed"] = True
                handle.close()

        return Wrapped()

    return fake_open


class _Content:
    def __init__(self, chunks, fail_after=None):
        self._chunks = chunks
        self._fail_after = fail_after

    async def iter_chunked(self, size):
        for i, chunk in enumerate(self._chunks):
            if self._fail_after is not None and i == self._fail_after:
                raise RuntimeError("boom mid-stream")
            yield chunk


class _Response:
    def __init__(self, chunks, status=200, fail_after=None):
        self.status = status
        self.headers = {"Content-Length": str(sum(len(c) for c in chunks))}
        self.content = _Content(chunks, fail_after)
        self.url = "https://example.invalid/file"
        self.closed = False

    def close(self):
        self.closed = True

    def release(self):
        self.closed = True


class _RequestCtx:
    def __init__(self, response):
        self._response = response

    async def __aenter__(self):
        return self._response

    async def __aexit__(self, *exc):
        return False


class _FakeSession:
    def __init__(self, response):
        self._response = response

    def request(self, method, url, headers=None, timeout=None):
        return _RequestCtx(self._response)


def _download_http(response):
    async def get(url, timeout=None):
        return response

    return SimpleNamespace(session=SimpleNamespace(get=get), timeouts=SimpleNamespace(download=5))


def _new_log():
    return {"write_threads": [], "closed": False}


def test_download_stream_writes_off_loop_and_keeps_content(tmp_path, monkeypatch):
    chunks = [b"a" * 1000, b"b" * 2000, b"c" * 500]
    log = _new_log()
    monkeypatch.setitem(downloads.__dict__, "open", _recording_open(log))
    response = _Response(chunks)
    monkeypatch.setattr(downloads, "_HTTP", _download_http(response))
    task = downloads.Task(id="dl-ok", title="t", magnet="", task_dir=str(tmp_path))
    out = tmp_path / "out.bin"

    asyncio.run(downloads.download_stream("https://example.invalid/f", str(out), task))

    assert out.read_bytes() == b"".join(chunks)
    assert log["closed"] is True
    assert len(log["write_threads"]) == len(chunks)
    assert all(t is not LOOP_THREAD for t in log["write_threads"])
    assert response.closed is True


def test_download_stream_closes_file_on_mid_stream_failure(tmp_path, monkeypatch):
    log = _new_log()
    monkeypatch.setitem(downloads.__dict__, "open", _recording_open(log))
    response = _Response([b"x" * 100, b"y" * 100, b"z" * 100], fail_after=1)
    monkeypatch.setattr(downloads, "_HTTP", _download_http(response))
    task = downloads.Task(id="dl-fail", title="t", magnet="", task_dir=str(tmp_path))

    with pytest.raises(RuntimeError, match="boom mid-stream"):
        asyncio.run(downloads.download_stream("https://example.invalid/f", str(tmp_path / "f.bin"), task))

    assert log["closed"] is True
    assert response.closed is True


def test_http_client_download_writes_off_loop_and_keeps_content(tmp_path, monkeypatch):
    chunks = [b"p" * (70 * 1024), b"q" * 1000]
    log = _new_log()
    monkeypatch.setitem(http_module.__dict__, "open", _recording_open(log))
    response = _Response(chunks)
    dest = tmp_path / "h.bin"

    written = asyncio.run(HttpClient(_FakeSession(response)).download("GET", "https://example.invalid/x", str(dest)))

    assert written == sum(len(c) for c in chunks)
    assert dest.read_bytes() == b"".join(chunks)
    assert log["closed"] is True
    assert len(log["write_threads"]) == len(chunks)
    assert all(t is not LOOP_THREAD for t in log["write_threads"])


def test_http_client_download_closes_file_on_mid_stream_failure(tmp_path, monkeypatch):
    log = _new_log()
    monkeypatch.setitem(http_module.__dict__, "open", _recording_open(log))
    response = _Response([b"x" * 100, b"y" * 100], fail_after=1)

    with pytest.raises(RuntimeError, match="boom mid-stream"):
        asyncio.run(HttpClient(_FakeSession(response)).download("GET", "https://example.invalid/x", str(tmp_path / "h.bin")))

    assert log["closed"] is True
