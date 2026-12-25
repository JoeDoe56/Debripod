"""Real-ffmpeg checks for debripod.playback.hls (plans, playlists, segments, restarts).

Fixtures are generated in tmp_path from lavfi sources: 20 s, 320x180.
"""
from __future__ import annotations

import os
import re
import shutil
import subprocess
import threading
import time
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


@pytest.fixture(autouse=True)
def _ffprobe_provider(monkeypatch):
    # Other test modules import runtime_state, which points ffprobe at a config value that is None
    # when no keyring is available. Pin the probe to the real ffprobe binary for this module.
    from debripod.playback import probe
    monkeypatch.setattr(probe, "_ffprobe_path_provider", lambda: FFPROBE)
    yield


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


def test_flac_plan_has_variants_on_frame_grid(tone_flac):
    plan = hls.build_plan(tone_flac)
    assert plan is not None and plan.kind == "audio"
    assert [v.name for v in plan.variants] == ["flac", "alac", "aac256", "aac128"]
    seg = 43 * 4096 / 44100          # 43 blocks of 4096 samples at 44.1 kHz
    assert plan.frag_seconds == pytest.approx(seg, abs=1e-9)
    assert plan.starts == pytest.approx([i * seg for i in range(6)], abs=1e-6)
    alac = plan.variant("alac")
    assert alac.codecs == "alac" and alac.label == "ALAC"
    assert alac.media_args[alac.media_args.index("-c:a") + 1] == "alac"
    flac = plan.variant("flac")
    assert flac.codecs == "fLaC" and flac.label == "FLAC"
    # Copied when the source's fixed block fits the grid, else re-encoded with 4096-sample frames.
    if flac.media_args[flac.media_args.index("-c:a") + 1] != "copy":
        assert flac.media_args[flac.media_args.index("-c:a") + 1] == "flac"
        assert flac.media_args[flac.media_args.index("-frame_size") + 1] == "4096"
    assert [v.label for v in plan.variants] == ["FLAC", "ALAC", "AAC 256", "AAC 128"]
    assert plan.source_label == "FLAC 16/44.1"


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
    media = hls.media_playlist(plan, "alac", url)
    durs = [float(d) for d in re.findall(r"#EXTINF:([\d.]+),", media)]
    assert sum(durs) == pytest.approx(plan.duration, abs=0.01)
    assert '#EXT-X-MAP:URI="/x/alac/init.mp4"' in media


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

# ------------------------------------------------- 7. audio grid

@pytest.mark.parametrize("rate", [44100, 48000])
def test_audio_grid_is_frame_aligned(tmp_path, rate):
    path = _make(tmp_path, f"grid{rate}.flac",
                 ["-f", "lavfi", "-i", f"sine=frequency=440:sample_rate={rate}:duration=20", "-c:a", "flac"])
    plan = hls.build_plan(path)
    blocks = max(1, round(4.0 * rate / 4096))
    seg = blocks * 4096 / rate
    assert plan.frag_seconds == pytest.approx(seg, abs=1e-9)
    for i, start in enumerate(plan.starts):
        samples = start * rate
        assert abs(samples - round(samples)) < 1e-3
        assert round(samples) == i * blocks * 4096
    for v in plan.variants:
        if "-ar" in v.media_args:
            assert int(v.media_args[v.media_args.index("-ar") + 1]) == rate, v.name


def test_audio_segments_match_extinf_within_1ms(hls_env, tone_flac):
    s = hls.session_for(tone_flac)
    hls_env.sessions.append(s)
    plan = s.plan
    n = len(plan.starts)
    for i in [n - 1, 0] + list(range(1, n - 1)):   # a seek first, then restarts
        assert s.wait_segment("aac256", i)
    tracks = hls.init_tracks(_read(s.wait_init("aac256")))
    ref = _ref_track(tracks, "audio")
    for i in range(n):
        t = hls.fragment_time(_read(s.states["aac256"].segment_path(i)), tracks, ref)
        assert t is not None
        assert abs(t - plan.starts[i]) <= 0.001, (i, t, plan.starts[i])
    media = hls.media_playlist(plan, "aac256", lambda p: p)
    durs = [float(d) for d in re.findall(r"#EXTINF:([\d.]+),", media)]
    for i in range(n - 1):
        assert abs(durs[i] - (plan.starts[i + 1] - plan.starts[i])) < 0.001, i


def test_audio_variants_share_grid(hls_env, tone_flac):
    s = hls.session_for(tone_flac)
    hls_env.sessions.append(s)
    plan = s.plan
    n = len(plan.starts)
    for v in plan.variants:
        for i in [n - 1] + list(range(n - 1)):
            assert s.wait_segment(v.name, i), (v.name, i)
        tracks = hls.init_tracks(_read(s.wait_init(v.name)))
        ref = _ref_track(tracks, "audio")
        for i in range(n):
            t = hls.fragment_time(_read(s.states[v.name].segment_path(i)), tracks, ref)
            assert t is not None
            assert abs(t - plan.starts[i]) <= 0.001, (v.name, i, t, plan.starts[i])
        # Duration check: EXTINF must equal the tfdt spacing to the next segment, within 1 ms.
        media = hls.media_playlist(plan, v.name, lambda p: p)
        durs = [float(d) for d in re.findall(r"#EXTINF:([\d.]+),", media)]
        starts_t = [hls.fragment_time(_read(s.states[v.name].segment_path(i)), tracks, ref) for i in range(n)]
        for i in range(n - 1):
            assert abs((starts_t[i + 1] - starts_t[i]) - durs[i]) <= 0.001, (v.name, i)


def test_audio_variants_share_grid_48k(hls_env, tmp_path):
    path = _make(tmp_path, "tone48.flac", ["-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000:duration=20",
                                           "-c:a", "flac"])
    s = hls.session_for(path)
    hls_env.sessions.append(s)
    plan = s.plan
    n = len(plan.starts)
    assert plan.frag_seconds == pytest.approx(47 * 4096 / 48000, abs=1e-9)
    for v in plan.variants:
        for i in [n - 1] + list(range(n - 1)):
            assert s.wait_segment(v.name, i), (v.name, i)
        tracks = hls.init_tracks(_read(s.wait_init(v.name)))
        ref = _ref_track(tracks, "audio")
        for i in range(n):
            t = hls.fragment_time(_read(s.states[v.name].segment_path(i)), tracks, ref)
            assert t is not None
            assert abs(t - plan.starts[i]) <= 0.001, (v.name, i, t, plan.starts[i])


def test_hires_flac_lossless_keeps_rate_aac_on_48k(hls_env, tmp_path):
    path = _make(tmp_path, "tone96.flac", ["-f", "lavfi", "-i", "sine=frequency=440:sample_rate=96000:duration=20",
                                           "-c:a", "flac"])
    s = hls.session_for(path)
    hls_env.sessions.append(s)
    plan = s.plan
    n = len(plan.starts)
    assert plan.frag_seconds == pytest.approx(47 * 4096 / 48000, abs=1e-9)
    assert plan.variant("alac") is not None and plan.variant("flac") is not None
    assert "-ar" not in plan.variant("alac").media_args and "-ar" not in plan.variant("flac").media_args
    for v in plan.variants:
        expected = 96000 if v.name in ("alac", "flac") else 48000
        for i in [n - 1] + list(range(n - 1)):
            assert s.wait_segment(v.name, i), (v.name, i)
        tracks = hls.init_tracks(_read(s.wait_init(v.name)))
        ref = _ref_track(tracks, "audio")
        assert tracks[ref][0] == expected, (v.name, tracks[ref][0])
        starts_t = []
        for i in range(n):
            t = hls.fragment_time(_read(s.states[v.name].segment_path(i)), tracks, ref)
            assert t is not None
            assert abs(t - plan.starts[i]) <= 0.001, (v.name, i, t, plan.starts[i])
            starts_t.append(t)
        media = hls.media_playlist(plan, v.name, lambda p: p)
        durs = [float(d) for d in re.findall(r"#EXTINF:([\d.]+),", media)]
        for i in range(n - 1):
            assert abs((starts_t[i + 1] - starts_t[i]) - durs[i]) <= 0.001, (v.name, i)


def test_flac441_lossless_keeps_rate_and_grid(hls_env, tmp_path):
    path = _make(tmp_path, "tone441.flac", ["-f", "lavfi", "-i", "sine=frequency=440:sample_rate=44100:duration=20",
                                           "-c:a", "flac"])
    s = hls.session_for(path)
    hls_env.sessions.append(s)
    plan = s.plan
    n = len(plan.starts)
    assert plan.frag_seconds == pytest.approx(43 * 4096 / 44100, abs=1e-9)
    assert plan.variant("alac") is not None and plan.variant("flac") is not None
    assert "-ar" not in plan.variant("alac").media_args and "-ar" not in plan.variant("flac").media_args
    for v in plan.variants:
        expected = 44100
        for i in [n - 1] + list(range(n - 1)):
            assert s.wait_segment(v.name, i), (v.name, i)
        tracks = hls.init_tracks(_read(s.wait_init(v.name)))
        ref = _ref_track(tracks, "audio")
        assert tracks[ref][0] == expected, (v.name, tracks[ref][0])
        starts_t = []
        for i in range(n):
            t = hls.fragment_time(_read(s.states[v.name].segment_path(i)), tracks, ref)
            assert t is not None
            assert abs(t - plan.starts[i]) <= 0.001, (v.name, i, t, plan.starts[i])
            starts_t.append(t)
        media = hls.media_playlist(plan, v.name, lambda p: p)
        durs = [float(d) for d in re.findall(r"#EXTINF:([\d.]+),", media)]
        for i in range(n - 1):
            assert abs((starts_t[i + 1] - starts_t[i]) - durs[i]) <= 0.001, (v.name, i)


def _assert_variants_on_grid(s):
    """Every variant: tfdt and EXTINF match plan.starts within 1 ms. Returns {variant: audio timescale}."""
    plan = s.plan
    n = len(plan.starts)
    scales = {}
    for v in plan.variants:
        for i in [n - 1] + list(range(n - 1)):
            assert s.wait_segment(v.name, i), (v.name, i)
        tracks = hls.init_tracks(_read(s.wait_init(v.name)))
        ref = _ref_track(tracks, "audio")
        scales[v.name] = tracks[ref][0]
        starts_t = []
        for i in range(n):
            t = hls.fragment_time(_read(s.states[v.name].segment_path(i)), tracks, ref)
            assert t is not None, (v.name, i)
            assert abs(t - plan.starts[i]) <= 0.001, (v.name, i, t, plan.starts[i])
            starts_t.append(t)
        media = hls.media_playlist(plan, v.name, lambda p: p)
        durs = [float(d) for d in re.findall(r"#EXTINF:([\d.]+),", media)]
        for i in range(n - 1):
            assert abs((starts_t[i + 1] - starts_t[i]) - durs[i]) <= 0.001, (v.name, i)
    return scales


def test_mp3_source_ladder_labels_and_grid(hls_env, tmp_path):
    path = _make(tmp_path, "tone.mp3", TONE + ["-c:a", "libmp3lame", "-b:a", "320k"])
    plan = hls.build_plan(path)
    # MP3 is copied as it is; AAC at the source bitrate covers browsers that can't decode MP3 in fMP4.
    assert [v.name for v in plan.variants] == ["mp3", "aacsrc", "aac128"]
    assert [v.label for v in plan.variants] == ["MP3 320", "AAC 320", "AAC 128"]
    assert [v.codecs for v in plan.variants] == ["mp4a.6B", "mp4a.40.2", "mp4a.40.2"]
    mp3 = plan.variant("mp3")
    assert mp3.media_args[mp3.media_args.index("-c:a") + 1] == "copy"
    # The grid holds whole MP3 (1152) and AAC (1024) frames.
    assert plan.frag_seconds == pytest.approx(19 * 9216 / 44100, abs=1e-9)
    assert plan.source_label == "MP3 320"
    master = hls.master_playlist(plan, lambda p: p)
    assert re.findall(r'CODECS="([^"]+)"', master) == [v.codecs for v in plan.variants]
    # Data saving off: the copy and AAC 320 only, never lower.
    assert [v.name for v in hls.listed_variants(plan, False)] == ["mp3", "aacsrc"]
    assert "aac128/index.m3u8" not in hls.master_playlist(plan, lambda p: p, False)
    s = hls.session_for(path)
    hls_env.sessions.append(s)
    assert _assert_variants_on_grid(s) == {"mp3": 44100, "aacsrc": 44100, "aac128": 44100}


def test_data_saving_off_keeps_lossless_sources_lossless(hls_env, tmp_path):
    path = _make(tmp_path, "tone.flac", TONE + ["-c:a", "flac"])
    plan = hls.build_plan(path)
    assert [v.name for v in hls.listed_variants(plan, False)] == ["flac", "alac"]
    assert [v.name for v in hls.listed_variants(plan, True)] == ["flac", "alac", "aac256", "aac128"]
    master = hls.master_playlist(plan, lambda p: p, False)
    assert "aac" not in master.split("CODECS")[1] if "CODECS" in master else True
    assert "aac256/" not in master and "aac128/" not in master


def test_hires_flac_ladder_labels_and_grid(hls_env, tmp_path):
    path = _make(tmp_path, "hires96.flac", ["-f", "lavfi", "-i", "sine=frequency=440:sample_rate=96000:duration=20",
                                            "-c:a", "flac", "-sample_fmt", "s32"])
    plan = hls.build_plan(path)
    assert [v.name for v in plan.variants] == ["flac", "alac", "aac256", "aac128"]
    assert plan.source_label == "FLAC 24/96"
    s = hls.session_for(path)
    hls_env.sessions.append(s)
    assert _assert_variants_on_grid(s) == {"alac": 96000, "flac": 96000, "aac256": 48000, "aac128": 48000}
    assert b"fLaC" in _read(s.wait_init("flac"))


def test_alac_source_alac_variant_is_copy(hls_env, tmp_path):
    path = _make(tmp_path, "tone_alac.m4a", TONE + ["-c:a", "alac"])
    plan = hls.build_plan(path)
    assert [v.name for v in plan.variants] == ["alac", "flac", "aac256", "aac128"]
    alac = plan.variant("alac")
    assert alac.media_args[alac.media_args.index("-c:a") + 1] == "copy"
    s = hls.session_for(path)
    hls_env.sessions.append(s)
    assert _assert_variants_on_grid(s)["alac"] == 44100


@pytest.mark.parametrize("rate", [88200, 176400])
def test_flac_multiple_of_441_keeps_rate_and_grid(hls_env, tmp_path, rate):
    # 88.2k and 176.4k are multiples of 44.1k: lossless keeps its rate, AAC stays on 44.1k.
    path = _make(tmp_path, f"tone{rate}.flac", ["-f", "lavfi", "-i", f"sine=frequency=440:sample_rate={rate}:duration=20",
                                               "-c:a", "flac", "-sample_fmt", "s32"])
    plan = hls.build_plan(path)
    assert [v.name for v in plan.variants] == ["flac", "alac", "aac256", "aac128"]
    assert plan.frag_seconds == pytest.approx(43 * 4096 / 44100, abs=1e-9)
    for name in ("alac", "flac"):
        assert "-ar" not in plan.variant(name).media_args
    s = hls.session_for(path)
    hls_env.sessions.append(s)
    scales = _assert_variants_on_grid(s)
    assert scales == {"alac": rate, "flac": rate, "aac256": 44100, "aac128": 44100}


def test_aac_src_label_and_ladder(tmp_path):
    path = _make(tmp_path, "src128.m4a", ["-f", "lavfi", "-i", "sine=frequency=440:sample_rate=44100:duration=20",
                                          "-c:a", "aac", "-b:a", "128k"])
    plan = hls.build_plan(path)
    # A source at or below 160 kb/s skips aac128, so only src remains.
    assert [v.name for v in plan.variants] == ["src"]
    assert plan.variant("src").label.startswith("AAC ")


def test_aac_in_ts_copy_audio_segments_mux(hls_env, tmp_path):
    path = _make(tmp_path, "aac.ts", SRC + TONE + [
        "-map", "0:v:0", "-map", "1:a:0", "-c:v", "libx264", "-g", "48", "-pix_fmt", "yuv420p",
        "-c:a", "aac", "-b:a", "128k", "-f", "mpegts"])
    s = hls.session_for(path)
    hls_env.sessions.append(s)
    assert s.wait_segment("v", 1)


# ------------------------------------------- 8. AAC src copy and seek restarts

def _assert_on_grid(s, name, indices):
    """Each listed segment starts at its grid point, and EXTINF matches the spacing to the next one."""
    plan = s.plan
    tracks = hls.init_tracks(_read(s.wait_init(name)))
    ref = _ref_track(tracks, "audio")
    starts_t = {}
    for i in indices:
        t = hls.fragment_time(_read(s.states[name].segment_path(i)), tracks, ref)
        assert t is not None, (name, i)
        assert abs(t - plan.starts[i]) <= 0.001, (name, i, t, plan.starts[i])
        starts_t[i] = t
    media = hls.media_playlist(plan, name, lambda p: p)
    durs = [float(d) for d in re.findall(r"#EXTINF:([\d.]+),", media)]
    for i in indices:
        if i + 1 in starts_t:
            assert abs((starts_t[i + 1] - starts_t[i]) - durs[i]) <= 0.001, (name, i)


def test_aac_source_src_variant_on_grid(hls_env, tmp_path):
    # The user's failing case: 44.1 kHz AAC copied as "src" (1.02 s fragments before the fix).
    path = _make(tmp_path, "src44.m4a", ["-f", "lavfi", "-i", "sine=frequency=440:sample_rate=44100:duration=20",
                                         "-c:a", "aac", "-ar", "44100"])
    s = hls.session_for(path)
    hls_env.sessions.append(s)
    plan = s.plan
    n = len(plan.starts)
    assert plan.variants[0].name == "src"
    assert plan.frag_seconds == pytest.approx(43 * 4096 / 44100, abs=1e-9)
    for v in plan.variants:
        assert s.wait_segment(v.name, n - 1), v.name
        assert s.wait_segment(v.name, 0), v.name
        for i in range(1, n - 1):
            assert s.wait_segment(v.name, i), (v.name, i)
        _assert_on_grid(s, v.name, list(range(n)))


@pytest.mark.parametrize("variant", ["src", "aac256"])
def test_seek_restart_lands_on_grid(hls_env, tmp_path, tone_flac, variant):
    # Fresh session: the first request is segment 3, so the job starts at index 3 with -ss.
    if variant == "src":
        path = _make(tmp_path, "src44b.m4a", ["-f", "lavfi", "-i", "sine=frequency=440:sample_rate=44100:duration=20",
                                               "-c:a", "aac", "-ar", "44100"])
    else:
        path = tone_flac
    s = hls.session_for(path)
    hls_env.sessions.append(s)
    plan = s.plan
    assert s.plan.variant(variant) is not None
    for i in (3, 4, 5):
        assert s.wait_segment(variant, i), (variant, i)
    st = s.states[variant]
    assert any(j.start_index == 3 and j.state is st for j in hls_env.jobs), "the variant's own job did not start at 3"
    _assert_on_grid(s, variant, [3, 4, 5])


# ------------------------------------------------- 8. copied video keeps source timestamps across restarts

def _first_tfdts(data, tracks):
    out = {}
    for typ, o, size, _h in hls._boxes(data, 0, len(data)):
        if typ == b"moof":
            for tid, _v, _p, val in hls._tfdts(bytearray(data[o:o + size])):
                out.setdefault(tid, val / float(tracks[tid][0]))
    return out


@pytest.mark.parametrize("chapters", [False, True])
def test_copy_restart_segments_match_continuous_run(hls_env, tmp_path, chapters):
    # B-frames (decode times start below 0) and AC-3: the case where a restarted job used to label its first
    # fragment as the planned segment start, whatever keyframe ffmpeg actually landed on.
    # Chapters: ffmpeg adds a chapter track stamped from 0, which made ts_lead 10 s too high, so a restarted
    # job left out the first seconds of its segment (pause, then audio out of sync).
    chapter_args = []
    if chapters:
        meta = tmp_path / "chapters.txt"
        meta.write_text(";FFMETADATA1\n"
                        "[CHAPTER]\nTIMEBASE=1/1000\nSTART=0\nEND=8000\ntitle=One\n"
                        "[CHAPTER]\nTIMEBASE=1/1000\nSTART=8000\nEND=20000\ntitle=Two\n", encoding="utf-8")
        chapter_args = ["-i", str(meta), "-map_chapters", "2"]
    path = _make(tmp_path, "bf.mkv", SRC + TONE + chapter_args + [
        "-map", "0:v:0", "-map", "1:a:0", "-c:v", "libx264", "-bf", "2", "-g", "48", "-keyint_min", "48",
        "-sc_threshold", "0", "-pix_fmt", "yuv420p", "-c:a", "ac3", "-b:a", "192k"])
    s = hls.session_for(path)
    hls_env.sessions.append(s)
    assert s.plan.ts_lead is not None
    assert abs(s.plan.ts_lead) < 1.0
    n = len(s.plan.starts)
    assert n >= 3
    st = s.states["v"]
    for i in range(n):
        assert s.wait_segment("v", i)
    tracks = hls.init_tracks(_read(s.wait_init("v")))
    continuous = {i: _first_tfdts(_read(st.segment_path(i)), tracks) for i in range(n)}
    # Restart from each later segment and compare.
    for i in range(1, n):
        os.remove(st.segment_path(i))
        with st.cond:
            if st.job:
                st.job.stop()
            st.job = hls._Job(st, i)
        assert s.wait_segment("v", i)
        again = _first_tfdts(_read(st.segment_path(i)), tracks)
        for tid, t in continuous[i].items():
            assert again[tid] == pytest.approx(t, abs=1e-3), (i, tid, again, continuous[i])


def test_planned_cut_without_a_fragment_still_gets_a_segment(hls_env, mkv_copy):
    # Real files: a keyframe in the Matroska Cues that ffmpeg makes no fragment on, so a planned segment had no
    # fragment starting inside it. That segment was never written: the player waited 45 s, got 503 and stalled.
    plan = hls.build_plan(mkv_copy)
    assert plan.keyframes and len(plan.starts) > 2
    a = plan.starts[1]
    plan.starts = sorted(plan.starts + [a + 0.5, a + 1.0])   # fragments every 2.5 s: a + 0.5 gets none
    target = plan.starts.index(a + 0.5)
    s = hls.Session(plan)
    hls_env.sessions.append(s)
    assert s.wait_segment("v", target, timeout=30)
    assert s.wait_segment("v", target + 1, timeout=30)


def test_restart_after_a_cut_without_a_fragment_does_not_repeat_it(hls_env, mkv_copy):
    # The segment with no fragment of its own takes the next fragment. A job restarted at the following segment
    # must not put that same fragment in again (repeated video and audio would drift).
    plan = hls.build_plan(mkv_copy)
    a = plan.starts[1]
    plan.starts = sorted(plan.starts + [a + 0.5, a + 1.0])
    target = plan.starts.index(a + 0.5)
    s = hls.Session(plan)
    hls_env.sessions.append(s)
    first = s.wait_segment("v", target, timeout=30)
    assert first
    st = s.states["v"]
    st.job.stop()
    st.job.thread.join(timeout=15)
    for i in range(target + 1, len(plan.starts)):
        try:
            os.remove(st.segment_path(i))
        except OSError:
            pass
    second = s.wait_segment("v", target + 1, timeout=30)
    assert second
    tracks = hls.init_tracks(next(_read(st.init_path())[o:o + n] for t, o, n, _h in
                                  hls._boxes(_read(st.init_path()), 0, len(_read(st.init_path()))) if t == b"moov"))
    ref = _ref_track(tracks, "video")

    def times(path):
        b = _read(path)
        return [hls.fragment_time(b[o:o + n], tracks, ref) for t, o, n, _h in hls._boxes(b, 0, len(b)) if t == b"moof"]

    assert not set(round(x, 3) for x in times(first)) & set(round(x, 3) for x in times(second))


def test_session_makes_segments_again_after_its_folder_is_deleted(tone_flac):
    s = hls.session_for(tone_flac)
    assert s.wait_segment("aac256", 0)
    folder = os.path.join(hls._cache_dir_provider(), s.plan.key)
    assert not hls._delete_folder(s.plan.key, folder)   # being played
    assert os.path.isdir(folder)
    s.touched -= hls.IN_USE_SECONDS + 1                  # paused for a while
    assert hls._delete_folder(s.plan.key, folder)
    assert not os.path.exists(folder)
    assert s.wait_segment("aac256", 0, timeout=20)
    assert s.wait_init("aac256", timeout=20)


def test_a_seek_is_not_held_up_by_an_abandoned_request(hls_env, monkeypatch, ts_encode):
    # The player drops its old request on a seek, but the server is still waiting on it. The two used to
    # restart ffmpeg over each other until both timed out.
    started = []

    class SlowJob:
        def __init__(self, state, start_index):
            self.start_index = self.current = start_index
            self.stopped = self.finished = False
            started.append(start_index)
            if start_index == 3:
                threading.Timer(0.5, self._write, (state,)).start()

        def _write(self, state):
            if self.stopped:
                return
            os.makedirs(state.dir, exist_ok=True)
            hls._write_atomic(state.segment_path(3), b"segment")
            with state.cond:
                state.cond.notify_all()

        def alive(self):
            return not self.stopped

        def stop(self):
            self.stopped = True

    monkeypatch.setattr(hls, "_Job", SlowJob)
    monkeypatch.setattr(hls, "RESTART_REACH", 0)
    s = hls.session_for(ts_encode)
    name = s.plan.variants[0].name
    abandoned = []
    old = threading.Thread(target=lambda: abandoned.append(s.wait_segment(name, 0, 10)))
    old.start()
    deadline = time.monotonic() + 5
    while not started and time.monotonic() < deadline:
        time.sleep(0.01)
    assert s.wait_segment(name, 3, 5)
    old.join(timeout=3)
    s.stop()
    assert abandoned == [None]
    assert started == [0, 3]
