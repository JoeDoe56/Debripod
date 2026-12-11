"""/api/playback/hls_source: says whether a file plays as HLS, without downloading it."""
from __future__ import annotations

import asyncio
import shutil
import subprocess
from types import SimpleNamespace

import pytest
from aiohttp import web
from aiohttp.test_utils import TestClient, TestServer

from debripod import runtime_routes as rr


def _app():
    app = web.Application()
    app.router.add_get("/api/playback/hls_source", rr.playback_hls_source)
    return app


@pytest.fixture
def library(tmp_path, monkeypatch):
    (tmp_path / "a.flac").write_bytes(b"not really flac")
    monkeypatch.setattr(
        rr, "_request_root_by_id",
        lambda request, root_id: (root_id, "name", str(tmp_path), "ro") if root_id == "good" else None,
    )
    return tmp_path


def _get(params):
    async def run():
        async with TestClient(TestServer(_app())) as client:
            resp = await client.get("/api/playback/hls_source", params=params)
            body = await resp.json() if resp.status == 200 else None
            return resp.status, body
    return asyncio.run(run())


def test_file_with_plan_reports_hls_and_stream_url(library, monkeypatch):
    monkeypatch.setattr(rr.hls_play, "session_for", lambda path: SimpleNamespace(plan=None))
    status, body = _get({"root_id": "good", "rel": "a.flac"})
    assert status == 200
    assert body == {"ok": True, "hls": True, "url": "/stream/good/a.flac?hls=1"}


def test_file_without_plan_reports_plain_file(library, monkeypatch):
    monkeypatch.setattr(rr.hls_play, "session_for", lambda path: None)
    status, body = _get({"root_id": "good", "rel": "a.flac"})
    assert status == 200
    assert body == {"ok": True, "hls": False, "url": ""}


def test_planning_error_falls_back_to_plain_file(library, monkeypatch):
    def boom(path):
        raise RuntimeError("probe failed")
    monkeypatch.setattr(rr.hls_play, "session_for", boom)
    status, body = _get({"root_id": "good", "rel": "a.flac"})
    assert status == 200
    assert body["hls"] is False


def test_unknown_root_is_404(library, monkeypatch):
    monkeypatch.setattr(rr.hls_play, "session_for", lambda path: SimpleNamespace(plan=None))
    status, _ = _get({"root_id": "missing", "rel": "a.flac"})
    assert status == 404


def test_missing_file_is_404(library, monkeypatch):
    monkeypatch.setattr(rr.hls_play, "session_for", lambda path: SimpleNamespace(plan=None))
    status, _ = _get({"root_id": "good", "rel": "nope.flac"})
    assert status == 404


def test_real_flac_plan_reports_hls_without_downloading(library):
    ffmpeg = shutil.which("ffmpeg")
    if ffmpeg is None:
        pytest.skip("ffmpeg is not installed")
    subprocess.run(
        [ffmpeg, "-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i", "sine=frequency=440:duration=8",
         "-c:a", "flac", str(library / "tone.flac")],
        check=True, timeout=120,
    )
    status, body = _get({"root_id": "good", "rel": "tone.flac"})
    assert status == 200
    # Lossless sources also report their exact length, so the HLS gapless player can join tracks sample-exactly.
    assert body == {"ok": True, "hls": True, "url": "/stream/good/tone.flac?hls=1", "samples": 352800, "sample_rate": 44100}


def test_path_traversal_is_rejected(library, monkeypatch):
    monkeypatch.setattr(rr.hls_play, "session_for", lambda path: SimpleNamespace(plan=None))
    status, _ = _get({"root_id": "good", "rel": "../etc/passwd"})
    assert status == 400
