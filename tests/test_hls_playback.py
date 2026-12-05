"""Real-ffmpeg checks for debripod.playback.hls (plans, playlists, segments, restarts).

Fixtures are generated in tmp_path from lavfi sources: 20 s, 320x180.
"""
from __future__ import annotations

import os
import re
import shutil
import subprocess
from types import SimpleNamespace

import pytest

from debripod.playback import hls

FFMPEG = shutil.which("ffmpeg") or "/usr/bin/ffmpeg"
FFPROBE = shutil.which("ffprobe") or "/usr/bin/ffprobe"

if not (shutil.which("ffmpeg") and shutil.which("ffprobe")):
    pytest.skip("ffmpeg and ffprobe are required", allow_module_level=True)

SRC = ["-f", "lavfi", "-i", "testsrc2=size=320x180:rate=24:duration=20"]
TONE = ["-f", "lavfi", "-i", "sine=frequency=440:duration=20"]
FRAME = 1.0 / 24.0


def _make(tmp_path, name, args):
    out = tmp_path / name
    subprocess.run([FFMPEG, "-v", "error", "-y", *args, str(out)], check=True, timeout=120)
    return str(out)


@pytest.fixture
def hls_env(tmp_path, monkeypatch):
    """Route HLS caches into tmp_path, record every ffmpeg job, and stop them all at teardown."""
    jobs = []

    class RecordingJob(hls._Job):
        def __init__(self, state, start_index):
            super().__init__(state, start_index)
            jobs.append(self)

    monkeypatch.setattr(hls, "_Job", RecordingJob)
    old_ffmpeg, old_cache = hls._ffmpeg_path_provider, hls._cache_dir_provider
    cache = tmp_path / "cache"
    hls.configure_hls(ffmpeg_path_provider=lambda: FFMPEG, cache_dir_provider=lambda: str(cache))
    env = SimpleNamespace(cache=cache, jobs=jobs, sessions=[])
    yield env
    for s in env.sessions:
        s.stop()
    for j in jobs:
        j.stop()
    for j in jobs:
        try:
            j.proc.wait(timeout=15)
        except Exception:
            pass
        j.thread.join(timeout=15)
    hls.configure_hls(ffmpeg_path_provider=old_ffmpeg, cache_dir_provider=old_cache)
    with hls._SESSIONS_LOCK:
        hls._SESSIONS.clear()
    leaked = [j for j in jobs if j.proc.poll() is None]
    assert not leaked, "ffmpeg jobs still running after teardown"


@pytest.fixture
def mkv_copy(tmp_path):
    # H.264 keyint 60 at 24 fps (keyframe every 2.5 s), AC-3 audio, Matroska (Cues written).
    return _make(tmp_path, "copy.mkv", SRC + TONE + [
        "-map", "0:v:0", "-map", "1:a:0", "-c:v", "libx264", "-g", "60", "-keyint_min", "60",
        "-sc_threshold", "0", "-pix_fmt", "yuv420p", "-c:a", "ac3", "-b:a", "192k"])


@pytest.fixture
def ts_encode(tmp_path):
    # MPEG-TS has no Cues, so H.264 must be encoded onto the fixed 6 s grid.
    return _make(tmp_path, "enc.ts", SRC + TONE + [
        "-map", "0:v:0", "-map", "1:a:0", "-c:v", "libx264", "-g", "48", "-pix_fmt", "yuv420p",
        "-c:a", "ac3", "-b:a", "192k", "-f", "mpegts"])


@pytest.fixture
def mp4_direct(tmp_path):
    return _make(tmp_path, "direct.mp4", SRC + TONE + [
        "-map", "0:v:0", "-map", "1:a:0", "-c:v", "libx264", "-pix_fmt", "yuv420p",
        "-c:a", "aac", "-movflags", "+faststart"])


@pytest.fixture
def tone_flac(tmp_path):
    return _make(tmp_path, "tone.flac", TONE + ["-c:a", "flac"])


def _ref_track(tracks, kind):
    want = "vide" if kind == "video" else "soun"
    return next(t for t, (_scale, handler) in tracks.items() if handler == want)


def _read(path):
    with open(path, "rb") as f:
        return f.read()


# ------------------------------------------------------------------ 1. plans

def test_mkv_copy_plan_uses_cues(mkv_copy):
    info = hls.probe_media(mkv_copy)
    assert info.video["codec_name"] == "h264"
    assert info.audio["codec_name"] == "ac3"
    plan = hls.build_plan(mkv_copy)
    assert plan is not None and plan.kind == "video"
    assert plan.keyframes and len(plan.keyframes) >= 8
    assert plan.starts[0] == 0
    assert all(any(abs(s - k) < 1e-3 for k in plan.keyframes) for s in plan.starts)
    gaps = [b - a for a, b in zip(plan.starts, plan.starts[1:])]
    assert gaps and min(gaps) >= hls.VIDEO_SEGMENT_SECONDS - 0.05
    v = plan.variants[0]
    assert v.media_args[v.media_args.index("-c:v") + 1] == "copy"
    assert v.codecs.startswith("avc1.64") and "ac-3" in v.codecs
    assert v.accurate_seek is False


def test_non_matroska_without_cues_uses_encode_grid(ts_encode):
    plan = hls.build_plan(ts_encode)
    assert plan is not None and plan.kind == "video"
    assert plan.keyframes is None
    assert plan.starts == [0.0, 6.0, 12.0, 18.0]
    v = plan.variants[0]
    assert v.accurate_seek is True
    assert "libx264" in v.media_args or "h264_nvenc" in v.media_args


def test_flac_plan_has_variants_on_4s_grid(tone_flac):
    plan = hls.build_plan(tone_flac)
    assert plan is not None and plan.kind == "audio"
    assert [v.name for v in plan.variants] == ["aac256", "lossless", "aac128"]
    assert plan.starts == [0.0, 4.0, 8.0, 12.0, 16.0]
    lossless = plan.variant("lossless")
    assert lossless.codecs == "alac"
    assert lossless.media_args[lossless.media_args.index("-c:a") + 1] == "alac"


def test_direct_playable_mp4_has_no_hls(hls_env, mp4_direct):
    info = hls.probe_media(mp4_direct)
    assert hls.video_direct_playable(mp4_direct, info) is True
    assert hls.build_plan(mp4_direct) is None
    assert hls.session_for(mp4_direct) is None


# ---------------------------------------------------------------- 2. playlists

def test_video_playlists(ts_encode):
    plan = hls.build_plan(ts_encode)
    url = lambda p: f"/x/{p}"
    master = hls.master_playlist(plan, url)
    assert "#EXT-X-STREAM-INF:BANDWIDTH=" in master
    codecs = re.findall(r'CODECS="([^"]+)"', master)
    assert codecs == [v.codecs for v in plan.variants]
    assert codecs[0].startswith("avc1.")
    assert "/x/v/index.m3u8" in master

    media = hls.media_playlist(plan, "v", url)
    assert "#EXT-X-PLAYLIST-TYPE:VOD" in media
    assert '#EXT-X-MAP:URI="/x/v/init.mp4"' in media
    assert media.rstrip().endswith("#EXT-X-ENDLIST")
    durs = [float(d) for d in re.findall(r"#EXTINF:([\d.]+),", media)]
    assert len(durs) == len(plan.starts)
    assert sum(durs) == pytest.approx(plan.duration, abs=0.01)
    target = int(re.search(r"TARGETDURATION:(\d+)", media).group(1))
    assert max(durs) <= target
    seg_ids = [int(s) for s in re.findall(r"^/x/v/(\d+)\.m4s$", media, re.M)]
    assert seg_ids == list(range(len(plan.starts)))


def test_audio_playlists(tone_flac):
    plan = hls.build_plan(tone_flac)
    url = lambda p: f"/x/{p}"
    master = hls.master_playlist(plan, url)
    codecs = re.findall(r'CODECS="([^"]+)"', master)
    assert codecs == [v.codecs for v in plan.variants]
    assert "alac" in codecs
    media = hls.media_playlist(plan, "lossless", url)
    durs = [float(d) for d in re.findall(r"#EXTINF:([\d.]+),", media)]
    assert sum(durs) == pytest.approx(plan.duration, abs=0.01)
    assert '#EXT-X-MAP:URI="/x/lossless/init.mp4"' in media


# ----------------------------------------------------------- 3. segments

@pytest.mark.parametrize("fixture_name", ["mkv_copy", "ts_encode"])
def test_segments_start_on_their_playlist_time(request, hls_env, fixture_name):
    path = request.getfixturevalue(fixture_name)
    s = hls.session_for(path)
    hls_env.sessions.append(s)
    plan = s.plan
    n = len(plan.starts)
    # Ask for the last segment first (a seek), then the earlier ones (restarts).
    for i in [n - 1] + list(range(n - 1)):
        seg = s.wait_segment("v", i)
        assert seg, f"segment {i} was not produced"
        assert seg.startswith(str(hls_env.cache))
    init = s.wait_init("v")
    assert init and os.path.exists(s.states["v"].init_path())
    tracks = hls.init_tracks(_read(init))
    ref = _ref_track(tracks, "video")
    assert len(hls_env.jobs) >= 2, "a late segment request should start its own job"
    for i in range(n):
        t = hls.fragment_time(_read(s.states["v"].segment_path(i)), tracks, ref)
        assert t is not None
        assert abs(t - plan.starts[i]) <= FRAME + 0.01, (i, t, plan.starts[i])


def test_audio_segment_starts_on_grid(request, hls_env, tone_flac):
    s = hls.session_for(tone_flac)
    hls_env.sessions.append(s)
    plan = s.plan
    n = len(plan.starts)
    for i in [n - 1, 0, 2]:
        assert s.wait_segment("aac256", i)
    tracks = hls.init_tracks(_read(s.wait_init("aac256")))
    ref = _ref_track(tracks, "audio")
    for i in (0, 2, n - 1):
        t = hls.fragment_time(_read(s.states["aac256"].segment_path(i)), tracks, ref)
        assert t is not None and abs(t - plan.starts[i]) <= hls.CUT_TOLERANCE + 0.01, (i, t)


def test_init_identical_across_restarts(hls_env, ts_encode):
    s = hls.session_for(ts_encode)
    hls_env.sessions.append(s)
    plan = s.plan
    st = s.states["v"]
    assert s.wait_segment("v", 0)
    first = _read(s.wait_init("v"))
    # Force a fresh init from a new job started at a late segment (a seek restart).
    os.remove(st.init_path())
    with st.cond:
        if st.job:
            st.job.stop()
    assert s.wait_segment("v", len(plan.starts) - 1)
    second = _read(s.wait_init("v"))
    assert second == first


# ------------------------------------------------- 4. concatenation decodes

@pytest.mark.parametrize("fixture_name", ["mkv_copy", "ts_encode"])
def test_concatenated_segments_across_restart_decode_clean(request, hls_env, tmp_path, fixture_name):
    path = request.getfixturevalue(fixture_name)
    s = hls.session_for(path)
    hls_env.sessions.append(s)
    n = len(s.plan.starts)
    order = [n - 1, 0] + list(range(1, n - 1))
    for i in order:
        assert s.wait_segment("v", i)
    st = s.states["v"]
    joined = tmp_path / f"joined-{fixture_name}.mp4"
    with open(joined, "wb") as out:
        out.write(_read(s.wait_init("v")))
        for i in range(n):
            out.write(_read(st.segment_path(i)))
    res = subprocess.run([FFMPEG, "-v", "error", "-i", str(joined), "-f", "null", "-"],
                         capture_output=True, text=True, timeout=120)
    assert res.returncode == 0, res.stderr
    assert res.stderr.strip() == ""


# --------------------------------------------------------- 5. cache and stop

def test_stop_ends_ffmpeg_jobs(hls_env, ts_encode):
    s = hls.session_for(ts_encode)
    hls_env.sessions.append(s)
    assert s.wait_segment("v", 1)
    procs = [j.proc for j in hls_env.jobs]
    assert procs
    s.stop()
    for p in procs:
        p.wait(timeout=15)
        assert p.poll() is not None


def test_aac_in_mkv_copy_audio_segments_mux(hls_env, tmp_path):
    # Non-ADTS AAC (Matroska): the bitstream filter must pass it through unchanged.
    path = _make(tmp_path, "aac.mkv", SRC + TONE + [
        "-map", "0:v:0", "-map", "1:a:0", "-c:v", "libx264", "-g", "60", "-keyint_min", "60",
        "-sc_threshold", "0", "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "128k"])
    s = hls.session_for(path)
    hls_env.sessions.append(s)
    assert s.plan.kind == "video" and s.plan.keyframes
    assert s.wait_segment("v", 1)
    assert os.path.getsize(s.states["v"].segment_path(1)) > 0


# ------------------------------------------------- 6. AAC audio stream copy

def test_aac_in_ts_copy_audio_segments_mux(hls_env, tmp_path):
    path = _make(tmp_path, "aac.ts", SRC + TONE + [
        "-map", "0:v:0", "-map", "1:a:0", "-c:v", "libx264", "-g", "48", "-pix_fmt", "yuv420p",
        "-c:a", "aac", "-b:a", "128k", "-f", "mpegts"])
    s = hls.session_for(path)
    hls_env.sessions.append(s)
    assert s.wait_segment("v", 1)
