"""End-to-end HTTP checks for the on-demand HLS routes, using real ffmpeg fixtures."""
from __future__ import annotations

import asyncio
import os
import re
import shutil
import signal
import subprocess
import time
from pathlib import Path
from types import SimpleNamespace
from urllib.parse import urljoin, urlsplit

import pytest
from aiohttp import web
from aiohttp.test_utils import TestClient, TestServer

from debripod.Library.library_db import user_library_roots
from debripod.Library.roots import sync_user_roots
from debripod.playback import hls as hls_play
from debripod.runtime_routes import USER_RUNTIME_KEY, hls_file, stream
from debripod.storage import database, users

FFMPEG = shutil.which("ffmpeg")
pytestmark = pytest.mark.skipif(FFMPEG is None, reason="ffmpeg is not installed")
HLS_MIME = "application/vnd.apple.mpegurl"


@web.middleware
async def _as_test_user(request, handler):
    user_id = str(request.headers.get("X-Test-User") or "")
    if user_id:
        request[USER_RUNTIME_KEY] = SimpleNamespace(user_id=user_id, settings_scope=user_id)
    return await handler(request)


@pytest.fixture(autouse=True)
def _ffprobe_provider(monkeypatch):
    # runtime_state points ffprobe at a config value that is None when no keyring is available.
    # Pin the probe to the real binary for this module, as test_hls_playback.py does.
    from debripod.playback import probe
    monkeypatch.setattr(probe, "_ffprobe_path_provider", lambda: shutil.which("ffprobe") or "ffprobe")
    yield


def _app():
    app = web.Application(middlewares=[_as_test_user])
    app.router.add_get("/stream/{root_id}/{relpath:.*}", stream)
    app.router.add_get("/hls/{key}/{variant}/{name}", hls_file)
    return app


def _ffmpeg(*args: str, out: Path) -> Path:
    subprocess.run([FFMPEG, "-hide_banner", "-loglevel", "error", "-y", *args, str(out)], check=True, timeout=180)
    return out


def _ffmpeg_pids_using(path: Path) -> list[int]:
    found = []
    if not os.path.isdir("/proc"):   # macOS
        listing = subprocess.run(["ps", "-axww", "-o", "pid=,command="], capture_output=True, text=True,
                                 errors="replace", check=True, timeout=10).stdout
        for line in listing.splitlines():
            pid, _, command = line.strip().partition(" ")
            program = command.split(" -", 1)[0].strip()
            if os.path.basename(program).startswith("ffmpeg") and str(path) in command:
                found.append(int(pid))
        return found
    for entry in os.listdir("/proc"):
        if not entry.isdigit():
            continue
        try:
            with open(f"/proc/{entry}/cmdline", "rb") as f:
                argv = f.read().split(b"\0")
        except OSError:
            continue
        if argv and os.path.basename(argv[0]).startswith(b"ffmpeg") and str(path).encode() in b" ".join(argv):
            found.append(int(entry))
    return found


@pytest.fixture
def hls_env(tmp_path, monkeypatch):
    monkeypatch.setenv("DEBRIPOD_DATABASE", str(tmp_path / "hls-routes.sqlite3"))
    database.initialize_database()
    previous = (hls_play._ffmpeg_path_provider, hls_play._cache_dir_provider)
    hls_play.configure_hls(ffmpeg_path_provider=lambda: FFMPEG, cache_dir_provider=lambda: str(tmp_path / "hls-cache"))
    library = tmp_path / "library"
    library.mkdir()
    video = ["-f", "lavfi", "-i", "testsrc=duration=20:size=320x240:rate=25",
             "-f", "lavfi", "-i", "sine=frequency=440:duration=20",
             "-map", "0:v", "-map", "1:a", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-preset", "ultrafast", "-g", "25", "-keyint_min", "25", "-shortest"]
    _ffmpeg(*video, "-c:a", "ac3", out=library / "movie.mkv")
    _ffmpeg(*video, "-c:a", "aac", "-movflags", "+faststart", out=library / "clip.mp4")
    _ffmpeg("-f", "lavfi", "-i", "sine=frequency=330:duration=20", "-c:a", "flac", out=library / "song.flac")

    alice = users.create_user("alice", "hash", role="owner")
    bob = users.create_user("bob", "hash", role="user")
    sync_user_roots(alice["user_id"], {"LIBRARY_FOLDERS": [{"path": str(library)}]})
    root_id = user_library_roots(alice["user_id"])[0]["root_id"]
    env = SimpleNamespace(
        root_id=root_id,
        library=library,
        alice={"X-Test-User": alice["user_id"]},
        bob={"X-Test-User": bob["user_id"]},
    )
    try:
        yield env
    finally:
        hls_play.configure_hls(ffmpeg_path_provider=previous[0], cache_dir_provider=previous[1])
        with hls_play._SESSIONS_LOCK:
            sessions = list(hls_play._SESSIONS.values())
        for session in sessions:
            session.stop()
        deadline = time.monotonic() + 10
        leaked = _ffmpeg_pids_using(tmp_path)
        while leaked and time.monotonic() < deadline:
            time.sleep(0.2)
            leaked = _ffmpeg_pids_using(tmp_path)
        for pid in leaked:
            try:
                os.kill(pid, signal.SIGKILL)
            except OSError:
                pass
        assert not leaked, f"ffmpeg processes left running after the test: {leaked}"


def _uris(playlist: str) -> list[str]:
    return [line.strip() for line in playlist.splitlines() if line.strip() and not line.startswith("#")]


def _map_uri(playlist: str) -> str:
    match = re.search(r'#EXT-X-MAP:URI="([^"]+)"', playlist)
    assert match, playlist[:400]
    return match.group(1)


def _local(base: str, uri: str) -> str:
    parts = urlsplit(urljoin(base, uri))
    return parts.path + ("?" + parts.query if parts.query else "")


def test_mkv_h264_ac3_master_variant_init_and_segments(hls_env):
    async def scenario():
        async with TestClient(TestServer(_app())) as client:
            master_url = f"/stream/{hls_env.root_id}/movie.mkv?hls=1"
            response = await client.get(master_url, headers=hls_env.alice)
            master = await response.text()
            assert response.status == 200, master[:300]
            assert response.content_type == HLS_MIME
            assert "#EXTM3U" in master

            variant_url = _local(master_url, _uris(master)[0])
            media_response = await client.get(variant_url, headers=hls_env.alice)
            media = await media_response.text()
            assert media_response.status == 200, media[:300]
            assert media_response.content_type == HLS_MIME
            assert "#EXTINF" in media

            segments = [_local(variant_url, uri) for uri in _uris(media)]
            assert len(segments) >= 3
            init_url = _local(variant_url, _map_uri(media))
            for url in (init_url, segments[0], segments[-1]):
                resp = await client.get(url, headers=hls_env.alice)
                body = await resp.read()
                assert resp.status == 200, url
                assert body, url
                assert resp.content_type == "video/mp4", url

    asyncio.run(scenario())


def test_flac_master_lists_three_audio_variants_and_each_serves_a_segment(hls_env):
    async def scenario():
        async with TestClient(TestServer(_app())) as client:
            master_url = f"/stream/{hls_env.root_id}/song.flac?hls=1"
            response = await client.get(master_url, headers=hls_env.alice)
            master = await response.text()
            assert response.status == 200, master[:300]
            assert response.content_type == HLS_MIME
            uris = _uris(master)
            for name in ("alac", "flac", "aac256", "aac128"):
                matches = [uri for uri in uris if name in uri]
                assert matches, (name, master)
                variant_url = _local(master_url, matches[0])
                media = await (await client.get(variant_url, headers=hls_env.alice)).text()
                init = await client.get(_local(variant_url, _map_uri(media)), headers=hls_env.alice)
                assert init.status == 200, name
                segment_url = _local(variant_url, _uris(media)[0])
                resp = await client.get(segment_url, headers=hls_env.alice)
                body = await resp.read()
                assert resp.status == 200, (name, segment_url)
                assert body, name
                assert resp.content_type == "audio/mp4", name

    asyncio.run(scenario())


def test_direct_playable_mp4_with_hls_flag_is_served_as_the_plain_file(hls_env):
    data = (hls_env.library / "clip.mp4").read_bytes()

    async def scenario():
        async with TestClient(TestServer(_app())) as client:
            url = f"/stream/{hls_env.root_id}/clip.mp4?hls=1"
            response = await client.get(url, headers=hls_env.alice)
            body = await response.read()
            assert response.status == 200
            assert response.content_type != HLS_MIME
            assert body == data

            ranged = await client.get(url, headers={**hls_env.alice, "Range": "bytes=0-99"})
            assert ranged.status == 206
            assert await ranged.read() == data[:100]

    asyncio.run(scenario())


def test_other_users_and_garbage_tokens_cannot_reach_hls_routes(hls_env):
    async def scenario():
        async with TestClient(TestServer(_app())) as client:
            master_url = f"/stream/{hls_env.root_id}/movie.mkv?hls=1"
            owner = await client.get(master_url, headers=hls_env.alice)
            assert owner.status == 200
            master = await owner.text()
            variant_url = _local(master_url, _uris(master)[0])
            media = await (await client.get(variant_url, headers=hls_env.alice)).text()
            init_url = _local(variant_url, _map_uri(media))
            segment_url = _local(variant_url, _uris(media)[0])

            denied = await client.get(master_url, headers=hls_env.bob)
            assert denied.status in (403, 404)
            for url in (variant_url, init_url, segment_url):
                resp = await client.get(url, headers=hls_env.bob)
                assert resp.status in (403, 404), url

            garbage = re.sub(r"access_token=[^&]+", "access_token=garbage", segment_url)
            resp = await client.get(garbage, headers=hls_env.alice)
            assert resp.status in (403, 404)
            no_token = segment_url.split("?")[0]
            resp = await client.get(no_token, headers=hls_env.alice)
            assert resp.status in (403, 404)

    asyncio.run(scenario())


def test_without_hls_flag_file_bytes_and_range_are_unchanged(hls_env):
    data = (hls_env.library / "movie.mkv").read_bytes()

    async def scenario():
        async with TestClient(TestServer(_app())) as client:
            url = f"/stream/{hls_env.root_id}/movie.mkv"
            response = await client.get(url, headers=hls_env.alice)
            body = await response.read()
            assert response.status == 200
            assert response.content_type != HLS_MIME
            assert body == data

            ranged = await client.get(url, headers={**hls_env.alice, "Range": "bytes=10-109"})
            assert ranged.status == 206
            assert ranged.headers["Content-Range"] == f"bytes 10-109/{len(data)}"
            assert await ranged.read() == data[10:110]

    asyncio.run(scenario())
