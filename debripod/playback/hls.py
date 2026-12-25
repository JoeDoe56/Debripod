"""On-the-fly HLS for media the browser can't play as it is, and for all audio.

The playlist covers the whole file before any media exists, so playback can
start and seek anywhere at once. Segments are made only when asked for: one
ffmpeg job per (file, variant) writes fragmented MP4 to a pipe, and this module
cuts its fragments into the segments the playlist promised.

Why a pipe and not ffmpeg's own HLS muxer: after a seek the muxer restarts its
timestamps at zero, so segments of a restarted job don't line up with the
playlist. Here every job's fragments are shifted by one constant offset (their
`tfdt` boxes), which makes a restarted job's segment k identical in time to the
first job's segment k. The init segment (`moov`, written without an edit list)
is byte-identical across jobs, so one init serves every restart.

Segment boundaries:
- video copied as it is: the source's real keyframe times (Matroska Cues), so
  each segment starts on a keyframe;
- video encoded (NVENC, or libx264 without a GPU): a fixed grid, with keyframes
  forced onto it;
- audio: a fixed grid of short segments.

Jobs are throttled by not reading their pipe (ffmpeg blocks) once they are far
enough ahead of the player, and stopped when no segment was asked for a while.
"""
from __future__ import annotations

import hashlib
import math
import os
import shutil
import struct
import subprocess
import sys
import threading
import time
from dataclasses import dataclass
from typing import Callable, Dict, List, Optional, Tuple

from .keyframes import matroska_keyframes
from .probe import ffprobe_json, run_cmd

VIDEO_SEGMENT_SECONDS = 6.0
AUDIO_SEGMENT_SECONDS = 4.0
SEGMENT_WAIT_SECONDS = 45.0
JOB_IDLE_SECONDS = 90.0
VIDEO_MAX_AHEAD = 20          # segments a video job may run ahead of the player (about 2 minutes)
AUDIO_MAX_AHEAD = 10 ** 6     # audio is cheap: finish the whole track so a weak signal can't starve it
RESTART_REACH = 3             # wait for the running job if it is at most this many segments behind
CACHE_MAX_AGE_SECONDS = 24 * 3600
CACHE_MAX_BYTES = 2 * 1024 ** 3
IN_USE_SECONDS = 600.0        # a folder whose player asked for something this recently is never deleted
SWEEP_INTERVAL_SECONDS = 300.0
CUT_TOLERANCE = 0.2
# Copied video keeps the source's own timestamps (-copyts), shifted by this much so none go negative.
COPY_TS_OFFSET = 10.0

LOSSLESS_AUDIO = {"flac", "alac", "wavpack", "ape", "tta", "truehd", "mlp"}
DIRECT_VIDEO_EXTS = {".mp4", ".m4v", ".mov"}
MATROSKA_EXTS = {".mkv", ".webm", ".mka"}
AUDIO_BLOCK_SAMPLES = 4096    # a multiple of the AAC frame (1024) and of the ALAC frame (4096)
MP3_BLOCK_SAMPLES = 9216      # a multiple of the MP3 frame (1152) and of the AAC frame (1024)

_ffmpeg_path_provider: Callable[[], str] = lambda: "ffmpeg"
_cache_dir_provider: Callable[[], str] = lambda: os.path.join(os.path.expanduser("~"), ".cache", "debripod-hls")
_cache_max_bytes_provider: Callable[[], int] = lambda: CACHE_MAX_BYTES


def configure_hls(
    *,
    ffmpeg_path_provider: Callable[[], str],
    cache_dir_provider: Callable[[], str],
    cache_max_bytes_provider: Optional[Callable[[], int]] = None,
) -> None:
    global _ffmpeg_path_provider, _cache_dir_provider, _cache_max_bytes_provider
    _ffmpeg_path_provider = ffmpeg_path_provider
    _cache_dir_provider = cache_dir_provider
    if cache_max_bytes_provider is not None:
        _cache_max_bytes_provider = cache_max_bytes_provider


def _ffmpeg() -> str:
    return _ffmpeg_path_provider() or "ffmpeg"


# --------------------------------------------------------------------- probing

@dataclass
class MediaInfo:
    duration: float
    video: Optional[dict]
    audio: Optional[dict]
    bit_rate: int


_PROBE_CACHE: Dict[str, MediaInfo] = {}
_PROBE_LOCK = threading.Lock()


def file_signature(path: str) -> str:
    ap = os.path.abspath(path)
    st = os.stat(ap)
    return f"{ap}|{int(st.st_mtime)}|{int(st.st_size)}"


def probe_media(path: str) -> MediaInfo:
    sig = file_signature(path)
    with _PROBE_LOCK:
        hit = _PROBE_CACHE.get(sig)
    if hit:
        return hit
    j = ffprobe_json(path)
    streams = j.get("streams") or []
    video = next((s for s in streams if s.get("codec_type") == "video"
                  and not int((s.get("disposition") or {}).get("attached_pic") or 0)), None)
    audio = next((s for s in streams if s.get("codec_type") == "audio"), None)
    fmt = j.get("format") or {}
    try:
        duration = float(fmt.get("duration") or 0)
    except (TypeError, ValueError):
        duration = 0.0
    try:
        bit_rate = int(fmt.get("bit_rate") or 0)
    except (TypeError, ValueError):
        bit_rate = 0
    info = MediaInfo(duration=duration, video=video, audio=audio, bit_rate=bit_rate)
    with _PROBE_LOCK:
        if len(_PROBE_CACHE) > 4000:
            _PROBE_CACHE.clear()
        _PROBE_CACHE[sig] = info
    return info


_NVENC_OK: Optional[bool] = None


def nvenc_available() -> bool:
    """h264_nvenc is listed by any ffmpeg built with it; this checks a GPU really encodes."""
    global _NVENC_OK
    if _NVENC_OK is None:
        code, _out, _err = run_cmd([_ffmpeg(), "-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i",
                                    "color=black:s=256x144:d=0.2", "-c:v", "h264_nvenc", "-f", "null", "-"], timeout=30)
        _NVENC_OK = code == 0
    return _NVENC_OK


# ------------------------------------------------------------------- planning

@dataclass
class Variant:
    name: str
    bandwidth: int
    codecs: str
    media_args: List[str]          # everything between the input and the output
    accurate_seek: bool = True
    label: str = ""                # what the player shows for this level
    saving: bool = True            # listed when data saving is on (the full ladder)
    exact: bool = False            # listed when data saving is off: no quality lost against the source


@dataclass
class Plan:
    key: str
    path: str
    kind: str                       # "audio" or "video"
    starts: List[float]             # segment start times; segment i ends at starts[i+1] or duration
    duration: float
    variants: List[Variant]
    keyframes: Optional[List[float]] = None   # set when video is copied
    frag_seconds: Optional[float] = None      # audio: one fragment per segment, this long
    source_label: str = ""                    # audio: the source, e.g. "FLAC 24/96" or "MP3 320"
    # Copied video: every job keeps source timestamps, and fragment time = source time + ts_lead. ts_lead moves
    # the file's first decode time to 0. Without it a restarted job (after a seek) assumed its first fragment
    # started exactly at the planned segment; when ffmpeg landed on an earlier keyframe, seconds of video and
    # audio were labelled late and overlapped what the player already had (repeated frames, A/V drift).
    ts_lead: Optional[float] = None

    def segment_duration(self, i: int) -> float:
        end = self.starts[i + 1] if i + 1 < len(self.starts) else self.duration
        return max(0.001, end - self.starts[i])

    def seek_for(self, i: int) -> float:
        start = self.starts[i]
        if self.keyframes is None or start <= 0:
            return start
        # Copying can only start on a keyframe; ffmpeg seeks to the keyframe at or
        # before the position, so aim just past this one to never land on the previous.
        later = [k for k in self.keyframes if k > start + 1e-3]
        gap = (later[0] - start) if later else 1.0
        return start + min(gap / 2.0, 0.5)

    def variant(self, name: str) -> Optional[Variant]:
        return next((v for v in self.variants if v.name == name), None)


def _int(v, default: int = 0) -> int:
    try:
        return int(v)
    except (TypeError, ValueError):
        return default


def _h264_codecs(s: dict) -> str:
    prof = str(s.get("profile") or "").lower()
    idc = 0x64 if "high" in prof else 0x4D if "main" in prof else 0x42
    level = _int(s.get("level"), 40) or 40
    return "avc1.%02X00%02X" % (idc, level)


def _hevc_codecs(s: dict) -> str:
    main10 = "10" in str(s.get("profile") or "")
    level = _int(s.get("level"), 120) or 120
    return ("hvc1.2.4.L%d.B0" if main10 else "hvc1.1.6.L%d.B0") % level


def _audio_codecs(name: str) -> str:
    return {"aac": "mp4a.40.2", "ac3": "ac-3", "eac3": "ec-3", "alac": "alac", "mp3": "mp4a.40.34"}.get(name, "mp4a.40.2")


def video_direct_playable(path: str, info: MediaInfo) -> bool:
    """Files iPhone Safari plays as they are (MP4 family, H.264 / HEVC hvc1, common audio)."""
    if os.path.splitext(path)[1].lower() not in DIRECT_VIDEO_EXTS or not info.video:
        return False
    v = info.video
    vc = str(v.get("codec_name") or "").lower()
    pix = str(v.get("pix_fmt") or "").lower()
    if vc == "h264":
        ok = pix in ("", "yuv420p", "yuvj420p")
    elif vc == "hevc":
        ok = str(v.get("codec_tag_string") or "").lower() == "hvc1"
    else:
        ok = False
    ac = str((info.audio or {}).get("codec_name") or "").lower()
    return ok and (not info.audio or ac in ("aac", "ac3", "eac3", "mp3", "alac"))


def _video_copy_mode(info: MediaInfo) -> Optional[Tuple[List[str], str]]:
    v = info.video or {}
    vc = str(v.get("codec_name") or "").lower()
    pix = str(v.get("pix_fmt") or "").lower()
    if vc == "h264" and pix in ("", "yuv420p", "yuvj420p"):
        return ["-c:v", "copy"], _h264_codecs(v)
    if vc == "hevc" and pix in ("", "yuv420p", "yuv420p10le"):
        # Safari plays HEVC only from fMP4, and only tagged hvc1.
        return ["-c:v", "copy", "-tag:v", "hvc1"], _hevc_codecs(v)
    return None


def _video_encode_args() -> List[str]:
    force = "expr:gte(t,n_forced*%g)" % VIDEO_SEGMENT_SECONDS
    vf = ["-vf", "scale='min(1920,iw)':-2,format=yuv420p"]
    if nvenc_available():
        enc = ["-c:v", "h264_nvenc", "-preset", "p4", "-rc", "vbr", "-cq", "23", "-b:v", "0",
               "-maxrate", "16M", "-bufsize", "32M", "-profile:v", "high", "-forced-idr", "1"]
    else:
        enc = ["-c:v", "libx264", "-preset", "veryfast", "-crf", "21", "-maxrate", "16M", "-bufsize", "32M",
               "-profile:v", "high"]
    return vf + enc + ["-force_key_frames", force]


def _aac_rate(sample_rate: int) -> int:
    return 44100 if sample_rate == 44100 else 48000


def _aac_args(bitrate_k: int, sample_rate: int) -> List[str]:
    return ["-c:a", "aac", "-b:a", f"{bitrate_k}k", "-ac", "2", "-ar", str(sample_rate)]


def _grid(duration: float, step: float) -> List[float]:
    n = max(1, int(math.ceil(max(duration, 0.001) / step - 1e-6)))
    return [round(i * step, 6) for i in range(n)]


def _audio_plan_rate(sample_rate: int) -> int:
    """The grid rate of an audio plan: always an AAC rate (44100 for the 44.1k family, else 48000)."""
    return 44100 if sample_rate > 0 and sample_rate % 44100 == 0 else 48000


def _audio_grid(duration: float, rate: int, block: int = AUDIO_BLOCK_SAMPLES) -> Tuple[List[float], float]:
    """Segment starts on a whole number of `block`-sample blocks, closest to AUDIO_SEGMENT_SECONDS."""
    blocks = max(1, int(round(AUDIO_SEGMENT_SECONDS * rate / block)))
    seg = blocks * block / float(rate)
    n = max(1, int(math.ceil(max(duration, 0.001) / seg - 1e-6)))
    return [round(i * seg, 9) for i in range(n)], seg


_SOURCE_NAMES = {"mp3": "MP3", "aac": "AAC", "flac": "FLAC", "alac": "ALAC", "opus": "OPUS", "vorbis": "OGG",
                 "wmav1": "WMA", "wmav2": "WMA", "wmapro": "WMA", "wmalossless": "WMA", "ac3": "AC3", "eac3": "EAC3"}
_SAMPLE_BITS = {"u8": 8, "s16": 16, "s16p": 16, "s32": 32, "s32p": 32}


def _audio_source_label(a: dict, ac: str, bit_rate: int, rate: int) -> str:
    name = "WAV" if ac.startswith("pcm_") else _SOURCE_NAMES.get(ac, ac.upper() or "AUDIO")
    if ac in LOSSLESS_AUDIO or ac.startswith("pcm_"):
        bits = _int(a.get("bits_per_raw_sample"), 0) or _SAMPLE_BITS.get(str(a.get("sample_fmt") or ""), 0)
        if bits and rate > 0:
            return f"{name} {bits}/{rate / 1000:g}"
        return name
    kbps = bit_rate // 1000
    return f"{name} {kbps}" if kbps else name


def flac_fixed_block(path: str) -> int:
    """The FLAC stream's block size when every frame has the same size (STREAMINFO min == max), else 0."""
    try:
        with open(path, "rb") as f:
            head = f.read(64 * 1024)
        i = head.find(b"fLaC")
        if i < 0 or i + 12 > len(head):
            return 0
        lo, hi = struct.unpack(">HH", head[i + 8:i + 12])
        return lo if lo == hi else 0
    except OSError:
        return 0


def _keyframe_segments(keyframes: List[float], duration: float) -> List[float]:
    starts = [0.0]
    for k in keyframes:
        if k - starts[-1] >= VIDEO_SEGMENT_SECONDS - 0.05 and duration - k > 0.5:
            starts.append(k)
    return starts


def copy_ts_lead(path: str) -> Optional[float]:
    """How far the copy job's earliest fragment time (with -copyts and COPY_TS_OFFSET) sits above 0, as
    ts_lead = COPY_TS_OFFSET - earliest tfdt. Measured from ffmpeg's own output for the first seconds, because
    Matroska has no decode times: ffmpeg makes them up for B-frames (they start below 0), and ffprobe can't see that."""
    args = [_ffmpeg(), "-nostdin", "-hide_banner", "-loglevel", "error", "-copyts", "-t", "3", "-i", path,
            "-map", "0:v:0", "-map", "0:a:0?", "-c", "copy", "-sn", "-dn",
            # Like the real job. With chapters kept, ffmpeg adds a chapter track stamped from 0 (lead 10 s too high).
            "-map_metadata", "-1", "-map_chapters", "-1",
            "-f", "mp4", "-movflags", "frag_keyframe+empty_moov+default_base_moof+delay_moov+frag_discont",
            "-use_editlist", "0", "-avoid_negative_ts", "disabled", "-output_ts_offset", "%g" % COPY_TS_OFFSET, "pipe:1"]
    try:
        flags = getattr(subprocess, "CREATE_NO_WINDOW", 0) if sys.platform == "win32" else 0
        out = subprocess.run(args, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                             timeout=60, creationflags=flags).stdout
    except Exception:
        return None
    tracks: Dict[int, Tuple[int, str]] = {}
    first: List[float] = []
    for typ, o, size, _h in _boxes(out, 0, len(out)):
        if typ == b"moov":
            tracks = init_tracks(out[o:o + size])
        elif typ == b"moof" and tracks:
            for tid, _v, _p, val in _tfdts(bytearray(out[o:o + size])):
                if tid in tracks and tracks[tid][1] in ("vide", "soun"):
                    first.append(val / float(tracks[tid][0]))
    if not first:
        return None
    return COPY_TS_OFFSET - min(first)


def build_plan(path: str) -> Optional[Plan]:
    """How to stream a file over HLS, or None when it should be served as it is."""
    info = probe_media(path)
    if info.duration <= 0:
        return None
    key = hashlib.sha1(file_signature(path).encode("utf-8", "surrogatepass")).hexdigest()
    if info.video:
        if video_direct_playable(path, info):
            return None
        audio_args: List[str] = []
        acodec = ""
        if info.audio:
            ac = str(info.audio.get("codec_name") or "").lower()
            if ac in ("aac", "ac3", "eac3"):
                audio_args, acodec = ["-c:a", "copy"], _audio_codecs(ac)
                if ac == "aac":
                    # AAC from MPEG-TS is ADTS; the MP4 muxer needs ASC framing (no-op for AAC already in MP4/MKV).
                    audio_args += ["-bsf:a", "aac_adtstoasc"]
            else:
                audio_args, acodec = _aac_args(192, _aac_rate(_int(info.audio.get("sample_rate"), 48000))), "mp4a.40.2"
        maps = ["-map", "0:v:0"] + (["-map", "0:a:0"] if info.audio else [])
        copy = _video_copy_mode(info)
        keyframes = None
        if copy and os.path.splitext(path)[1].lower() in MATROSKA_EXTS:
            found = matroska_keyframes(path)
            if found and len(found[0]) > 1:
                keyframes = found[0]
        ts_lead = None
        if copy and keyframes:
            vargs, vcodec = copy
            starts = _keyframe_segments(keyframes, info.duration)
            accurate = False
            ts_lead = copy_ts_lead(path)
            if ts_lead is not None:
                # Segments made the old way are timed differently: don't mix them with new ones.
                # 2: files with chapters were cached 10 s off, with holes after restarts.
                key = hashlib.sha1((key + "|video-copyts-2").encode("utf-8")).hexdigest()
        else:
            vargs, vcodec = _video_encode_args(), "avc1.640028"
            starts = _grid(info.duration, VIDEO_SEGMENT_SECONDS)
            keyframes = None
            accurate = True
        codecs = ",".join(c for c in (vcodec, acodec) if c)
        bandwidth = max(info.bit_rate, 2_000_000) if keyframes else 8_000_000
        variant = Variant("v", bandwidth, codecs, maps + vargs + audio_args, accurate_seek=accurate)
        return Plan(key, path, "video", starts, info.duration, [variant], keyframes, ts_lead=ts_lead)

    if not info.audio:
        return None
    # Ladder and names changed: a new key keeps caches built for the old layout from being reused.
    key = hashlib.sha1((key + "|audio-copy-1").encode("utf-8")).hexdigest()
    a = info.audio
    ac = str(a.get("codec_name") or "").lower()
    rate = _int(a.get("sample_rate"), 44100)
    channels = max(1, _int(a.get("channels"), 2))
    plan_rate = _audio_plan_rate(rate)
    src_rate = _int(a.get("bit_rate"), 0) or info.bit_rate
    maps = ["-map", "0:a:0", "-vn"]
    keep_rate = rate % plan_rate == 0
    rate_args = [] if keep_rate else ["-ar", str(plan_rate)]
    lossless_src = ac in LOSSLESS_AUDIO or ac.startswith("pcm_")
    block = AUDIO_BLOCK_SAMPLES
    variants: List[Variant] = []
    # Variants are listed in the order a player should prefer them: the source copied as it is first, then a
    # lossless re-wrap for browsers that can't decode the source codec, then (data saving only) AAC fallbacks.
    # exact: loses nothing against the source (offered with data saving off). saving: offered with it on.
    if ac == "aac":
        kbps = src_rate // 1000
        variants.append(Variant("src", max(src_rate, 128_000), "mp4a.40.2",
                                maps + ["-c:a", "copy", "-bsf:a", "aac_adtstoasc"],
                                label=f"AAC {kbps}" if kbps else "AAC", exact=True))
        if src_rate > 160_000:
            variants.append(Variant("aac128", 140_000, "mp4a.40.2", maps + _aac_args(128, plan_rate), label="AAC 128"))
    elif lossless_src:
        bits = _int(a.get("bits_per_raw_sample"), 0) or _SAMPLE_BITS.get(str(a.get("sample_fmt") or ""), 0) or 24
        out_rate = rate if keep_rate else plan_rate
        pcm_bw = out_rate * channels * min(32, bits)
        flac_bw = max(src_rate, 900_000) if ac == "flac" else max(900_000, pcm_bw * 7 // 10)
        fixed = flac_fixed_block(path) if ac == "flac" else 0
        if fixed and AUDIO_BLOCK_SAMPLES % fixed == 0 and keep_rate:
            flac = Variant("flac", flac_bw, "fLaC", maps + ["-c:a", "copy"], label="FLAC")
        else:
            # A fixed frame size keeps FLAC frames on the 4096-sample grid (variable frames would not).
            flac = Variant("flac", flac_bw, "fLaC", maps + ["-c:a", "flac", "-frame_size", "4096"] + rate_args, label="FLAC")
        alac_args = maps + (["-c:a", "copy"] if ac == "alac" and keep_rate else ["-c:a", "alac"] + rate_args)
        # Declared at the PCM rate, which ALAC stays under, so players never under-plan their buffering.
        alac = Variant("alac", max(flac_bw, pcm_bw), "alac", alac_args, label="ALAC")
        for v in ([alac, flac] if ac == "alac" else [flac, alac]):
            v.exact = True
            variants.append(v)
        variants.append(Variant("aac256", 280_000, "mp4a.40.2", maps + _aac_args(256, plan_rate), label="AAC 256"))
        variants.append(Variant("aac128", 140_000, "mp4a.40.2", maps + _aac_args(128, plan_rate), label="AAC 128"))
    else:
        src_k = min(320, max(128, int(math.ceil((src_rate or 320_000) / 32_000.0)) * 32))
        if ac == "mp3" and rate == plan_rate:
            # MP3 is copied into fMP4; the grid uses blocks that hold whole MP3 and AAC frames.
            block = MP3_BLOCK_SAMPLES
            kbps = src_rate // 1000
            variants.append(Variant("mp3", max(src_rate, 128_000), "mp4a.6B", maps + ["-c:a", "copy"],
                                    label=f"MP3 {kbps}" if kbps else "MP3", exact=True))
        # Other lossy codecs no browser plays everywhere (Vorbis, Opus, WMA): AAC at the source bitrate. For MP3
        # this is the level used where MP3 in fMP4 can't be decoded.
        variants.append(Variant("aacsrc", src_k * 1000 + src_k * 100, "mp4a.40.2", maps + _aac_args(src_k, plan_rate),
                                label=f"AAC {src_k}", exact=True))
        if src_k > 160:
            variants.append(Variant("aac128", 140_000, "mp4a.40.2", maps + _aac_args(128, plan_rate), label="AAC 128"))
    starts, seg = _audio_grid(info.duration, plan_rate, block)
    source_label = _audio_source_label(a, ac, src_rate, rate)
    return Plan(key, path, "audio", starts, info.duration, variants, frag_seconds=seg, source_label=source_label)


# --------------------------------------------------------------- fMP4 boxes

def _boxes(b, off: int, end: int):
    while off + 8 <= end:
        size, typ = struct.unpack(">I4s", b[off:off + 8])
        hdr = 8
        if size == 1:
            size = struct.unpack(">Q", b[off + 8:off + 16])[0]
            hdr = 16
        if size < hdr:
            break
        yield typ, off, size, hdr
        off += size


def init_tracks(moov: bytes) -> Dict[int, Tuple[int, str]]:
    """track id -> (timescale, handler type) from a moov box (with its header)."""
    out: Dict[int, Tuple[int, str]] = {}
    for typ, o, s, h in _boxes(moov, 0, len(moov)):
        if typ != b"moov":
            continue
        for t2, o2, s2, h2 in _boxes(moov, o + h, o + s):
            if t2 != b"trak":
                continue
            tid = None
            scale = 0
            handler = ""
            for t3, o3, s3, h3 in _boxes(moov, o2 + h2, o2 + s2):
                if t3 == b"tkhd":
                    v = moov[o3 + h3]
                    p = o3 + h3 + (20 if v == 1 else 12)
                    tid = struct.unpack(">I", moov[p:p + 4])[0]
                elif t3 == b"mdia":
                    for t4, o4, s4, h4 in _boxes(moov, o3 + h3, o3 + s3):
                        if t4 == b"mdhd":
                            v = moov[o4 + h4]
                            p = o4 + h4 + (20 if v == 1 else 12)
                            scale = struct.unpack(">I", moov[p:p + 4])[0]
                        elif t4 == b"hdlr":
                            handler = moov[o4 + h4 + 8:o4 + h4 + 12].decode("latin1")
            if tid is not None and scale:
                out[tid] = (scale, handler)
    return out


def _tfdts(moof: bytearray) -> List[Tuple[int, int, int, int]]:
    """(track id, tfdt version, offset of the value, value) for each traf."""
    out = []
    for typ, o, s, h in _boxes(moof, 0, len(moof)):
        if typ != b"moof":
            continue
        for t2, o2, s2, h2 in _boxes(moof, o + h, o + s):
            if t2 != b"traf":
                continue
            tid = None
            entry = None
            for t3, o3, s3, h3 in _boxes(moof, o2 + h2, o2 + s2):
                if t3 == b"tfhd":
                    tid = struct.unpack(">I", moof[o3 + h3 + 4:o3 + h3 + 8])[0]
                elif t3 == b"tfdt":
                    v = moof[o3 + h3]
                    p = o3 + h3 + 4
                    val = struct.unpack(">Q", moof[p:p + 8])[0] if v == 1 else struct.unpack(">I", moof[p:p + 4])[0]
                    entry = (v, p, val)
            if tid is not None and entry is not None:
                out.append((tid, entry[0], entry[1], entry[2]))
    return out


def shift_fragment(moof: bytearray, tracks: Dict[int, Tuple[int, str]], seconds: float) -> None:
    """Move every track's fragment start time by `seconds` (in place)."""
    for tid, ver, p, val in _tfdts(moof):
        scale = tracks.get(tid, (1, ""))[0]
        new = max(0, val + int(round(seconds * scale)))
        if ver == 1:
            moof[p:p + 8] = struct.pack(">Q", new)
        else:
            moof[p:p + 4] = struct.pack(">I", min(new, 0xFFFFFFFF))


def fragment_time(moof: bytes, tracks: Dict[int, Tuple[int, str]], ref_track: int) -> Optional[float]:
    for tid, _v, _p, val in _tfdts(bytearray(moof)):
        if tid == ref_track:
            return val / float(tracks[tid][0])
    return None


def _read_exact(f, n: int) -> bytes:
    chunks = []
    while n > 0:
        b = f.read(n)
        if not b:
            break
        chunks.append(b)
        n -= len(b)
    return b"".join(chunks)


def _write_atomic(path: str, data: bytes) -> None:
    tmp = f"{path}.{os.getpid()}.{threading.get_ident()}.tmp"
    with open(tmp, "wb") as f:
        f.write(data)
    os.replace(tmp, path)


# ------------------------------------------------------------------- jobs

class _VariantState:
    def __init__(self, plan: Plan, variant: Variant, directory: str):
        self.plan = plan
        self.variant = variant
        self.dir = directory
        self.cond = threading.Condition()
        self.job: Optional[_Job] = None
        self.last_request = 0
        self.last_request_at = time.monotonic()
        self.request_seq = 0
        self.error = ""

    def init_path(self) -> str:
        return os.path.join(self.dir, "init.mp4")

    def segment_path(self, i: int) -> str:
        return os.path.join(self.dir, f"seg_{i}.m4s")

    def max_ahead(self) -> int:
        return AUDIO_MAX_AHEAD if self.plan.kind == "audio" else VIDEO_MAX_AHEAD


class _Job:
    def __init__(self, state: _VariantState, start_index: int):
        self.state = state
        self.start_index = start_index
        self.current = start_index        # the segment being filled
        self.stopped = False
        self.finished = False
        plan, variant = state.plan, state.variant
        copy_ts = plan.ts_lead is not None
        # Copied video: a restarted job reads from one segment earlier and writes nothing before start_index. Which
        # segment a fragment goes into depends on the segment before it (a segment with no fragment of its own takes
        # the next one), so a job that saw that segment assigns fragments exactly like the job that made it.
        # The last audio segment also reads from one earlier: ffmpeg 9 can't seek to the last moments of a FLAC file
        # and writes nothing.
        last_audio = plan.kind == "audio" and start_index == len(plan.starts) - 1
        self.lead_index = start_index - 1 if ((copy_ts or last_audio) and start_index > 0) else start_index
        seek = plan.seek_for(self.lead_index)
        args = [_ffmpeg(), "-nostdin", "-hide_banner", "-loglevel", "error"]
        if copy_ts:
            args += ["-copyts"]
        if seek > 0:
            args += ([] if variant.accurate_seek else ["-noaccurate_seek"]) + ["-ss", "%.3f" % seek]
        args += ["-i", plan.path] + variant.media_args + [
            "-sn", "-dn", "-map_metadata", "-1", "-map_chapters", "-1",
            # delay_moov: AC-3/E-AC-3 copy needs a packet before the init can be written.
            "-f", "mp4", "-movflags", "frag_keyframe+empty_moov+default_base_moof+delay_moov" + ("+frag_discont" if copy_ts else ""),
            "-use_editlist", "0",
        ]
        if copy_ts:
            args += ["-avoid_negative_ts", "disabled", "-output_ts_offset", "%g" % COPY_TS_OFFSET]
        if plan.kind == "audio":
            # One fragment per segment. Minus 1 us so rounding can't push a cut past the grid point.
            args += ["-frag_duration", str(max(1, int(round(plan.frag_seconds * 1e6)) - 1))]
        args += ["pipe:1"]
        os.makedirs(state.dir, exist_ok=True)
        self._log = open(os.path.join(state.dir, "ffmpeg.log"), "ab")
        flags = getattr(subprocess, "CREATE_NO_WINDOW", 0) if sys.platform == "win32" else 0
        self.proc = subprocess.Popen(args, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                                     stderr=self._log, creationflags=flags)
        self.thread = threading.Thread(target=self._run, name=f"hls-{plan.key[:8]}-{variant.name}", daemon=True)
        self.thread.start()

    def alive(self) -> bool:
        return not self.stopped and not self.finished

    def stop(self) -> None:
        self.stopped = True
        try:
            self.proc.kill()
        except Exception:
            pass

    def _flush(self, index: int, data: bytearray) -> None:
        if data and index >= self.start_index:
            _write_atomic(self.state.segment_path(index), bytes(data))

    def _run(self) -> None:
        st = self.state
        plan = st.plan
        try:
            f = self.proc.stdout
            init = bytearray()
            tracks: Dict[int, Tuple[int, str]] = {}
            ref = None
            delta: Optional[float] = None
            pending = bytearray()
            moof: Optional[bytearray] = None
            idx = self.lead_index
            while not self.stopped:
                hdr = _read_exact(f, 8)
                if len(hdr) < 8:
                    break
                size, typ = struct.unpack(">I4s", hdr)
                if size == 1:
                    ext = _read_exact(f, 8)
                    hdr += ext
                    size = struct.unpack(">Q", ext)[0]
                if size == 0:
                    body = f.read()
                else:
                    body = _read_exact(f, size - len(hdr))
                box = bytearray(hdr + body)
                if typ == b"ftyp":
                    init = box
                elif typ == b"moov":
                    init += box
                    tracks = init_tracks(bytes(box))
                    want = "vide" if plan.kind == "video" else "soun"
                    ref = next((t for t, (_s, hd) in tracks.items() if hd == want), None) or next(iter(tracks), None)
                    if not os.path.exists(st.init_path()):
                        _write_atomic(st.init_path(), bytes(init))
                    with st.cond:
                        st.cond.notify_all()
                elif typ == b"moof":
                    moof = box
                elif typ == b"mdat" and moof is not None and ref is not None:
                    t = fragment_time(moof, tracks, ref)
                    if t is None:
                        moof = None
                        continue
                    if delta is None:
                        if plan.ts_lead is not None:
                            delta = plan.ts_lead - COPY_TS_OFFSET
                        else:
                            delta = plan.starts[self.lead_index] - t
                    if (plan.ts_lead is not None and not pending and idx == self.lead_index
                            and t + delta < plan.starts[idx] - CUT_TOLERANCE):
                        moof = None   # the seek landed on an earlier keyframe: belongs to segments already made
                        continue
                    shift_fragment(moof, tracks, delta)
                    t += delta
                    # A fragment can start past the next planned cut when the source has a keyframe in its index
                    # (Cues) that ffmpeg doesn't cut a fragment on. Never leave a segment empty: an empty one was
                    # never written, so the player waited 45 s for it, got 503 and stalled (the sections that only
                    # loaded after skipping away and back). The fragment goes into the empty segment instead; a job
                    # restarted at that segment assigns it the same way, so restarts stay consistent.
                    while pending and idx + 1 < len(plan.starts) and t >= plan.starts[idx + 1] - CUT_TOLERANCE:
                        self._flush(idx, pending)
                        pending = bytearray()
                        idx += 1
                        if idx > self.start_index and not self._advance(idx):
                            return
                    pending += moof
                    pending += box
                    moof = None
            if not self.stopped:
                self._flush(idx, pending)
                code = self.proc.wait()
                if code != 0:
                    st.error = f"ffmpeg exited with {code}"
        except Exception as e:  # pragma: no cover - logged for the route
            st.error = str(e)
        finally:
            self.finished = True
            try:
                self.proc.kill()
            except Exception:
                pass
            try:
                self.proc.wait()
            except Exception:
                pass
            try:
                if self.proc.stdout is not None:
                    self.proc.stdout.close()
            except Exception:
                pass
            try:
                self._log.close()
            except Exception:
                pass
            with st.cond:
                st.cond.notify_all()

    def _advance(self, idx: int) -> bool:
        """A segment was written; wait while far ahead of the player. False stops the job."""
        st = self.state
        with st.cond:
            self.current = idx
            st.cond.notify_all()
            while not self.stopped and idx - st.last_request > st.max_ahead():
                if time.monotonic() - st.last_request_at > JOB_IDLE_SECONDS:
                    self.stop()
                    break
                st.cond.wait(5.0)
        return not self.stopped


# ---------------------------------------------------------------- sessions

class Session:
    def __init__(self, plan: Plan):
        self.plan = plan
        base = os.path.join(_cache_dir_provider(), plan.key)
        self.states = {v.name: _VariantState(plan, v, os.path.join(base, v.name)) for v in plan.variants}
        self.touched = time.monotonic()

    def start(self, variant: str) -> None:
        """Begin making a variant's first segments (when its playlist is asked for)."""
        st = self.states.get(variant)
        if not st:
            return
        with st.cond:
            if st.job is None and not os.path.exists(st.segment_path(0)):
                st.last_request_at = time.monotonic()
                st.job = _Job(st, 0)

    def wait_init(self, variant: str, timeout: float = SEGMENT_WAIT_SECONDS) -> Optional[str]:
        st = self.states.get(variant)
        if not st:
            return None
        if os.path.exists(st.init_path()):
            return st.init_path()
        self.start(variant)
        deadline = time.monotonic() + timeout
        with st.cond:
            while not os.path.exists(st.init_path()):
                job = st.job
                if job is None or job.finished:
                    st.job = _Job(st, 0)
                left = deadline - time.monotonic()
                if left <= 0:
                    return None
                st.cond.wait(min(left, 0.5))
        return st.init_path()

    def wait_segment(self, variant: str, index: int, timeout: float = SEGMENT_WAIT_SECONDS) -> Optional[str]:
        st = self.states.get(variant)
        if not st or index < 0 or index >= len(self.plan.starts):
            return None
        self.touched = time.monotonic()
        path = st.segment_path(index)
        deadline = time.monotonic() + timeout
        restarts = 0
        with st.cond:
            st.last_request = index
            st.last_request_at = time.monotonic()
            st.request_seq += 1
            seq = st.request_seq
            st.cond.notify_all()
            while not os.path.exists(path):
                job = st.job
                usable = job is not None and job.alive() and job.start_index <= index <= job.current + RESTART_REACH
                if not usable:
                    # Only the newest request may move ffmpeg. After a seek the player has dropped its old request,
                    # but it still waits here; both restarting ffmpeg would cancel each other until they timed out.
                    if seq != st.request_seq:
                        return None
                    if job is not None and job.finished and job.start_index <= index and restarts >= 1:
                        return None   # a fresh job already ended without making it
                    if job is not None:
                        job.stop()
                    st.error = ""
                    st.job = _Job(st, index)
                    restarts += 1
                left = deadline - time.monotonic()
                if left <= 0:
                    return None
                st.cond.wait(min(left, 0.5))
        return path

    def stop(self) -> None:
        for st in self.states.values():
            with st.cond:
                if st.job:
                    st.job.stop()
                st.cond.notify_all()


_SESSIONS: Dict[str, Session] = {}
_SESSIONS_LOCK = threading.Lock()
_LAST_SWEEP = float("-inf")


def session_for(path: str) -> Optional[Session]:
    """The HLS session of a file, made on first use; None when the file plays as it is."""
    key = hashlib.sha1(file_signature(path).encode("utf-8", "surrogatepass")).hexdigest()
    with _SESSIONS_LOCK:
        s = _SESSIONS.get(key)
    if s:
        s.touched = time.monotonic()
        return s
    plan = build_plan(path)
    if plan is None:
        return None
    _sweep()
    with _SESSIONS_LOCK:
        s = _SESSIONS.get(plan.key)
        if s is None:
            s = _SESSIONS[plan.key] = Session(plan)
        return s


def session_by_key(key: str) -> Optional[Session]:
    with _SESSIONS_LOCK:
        return _SESSIONS.get(key)


def _last_used(path: str) -> float:
    """Newest mtime of a cache folder and its direct subfolders (segments are written into variant subfolders)."""
    newest = os.path.getmtime(path)
    try:
        for entry in os.scandir(path):
            if entry.is_dir(follow_symlinks=False):
                newest = max(newest, entry.stat().st_mtime)
    except OSError:
        pass
    return newest


def _folder_bytes(path: str) -> int:
    total = 0
    for root, _dirs, files in os.walk(path):
        for f in files:
            try:
                total += os.path.getsize(os.path.join(root, f))
            except OSError:
                pass
    return total


def _delete_folder(key: str, path: str) -> bool:
    """Delete a cache folder unless its player is active; True when it is gone. A session kept in memory makes its
    segments again when asked, but only once its job has ended: a running job counts segments it already wrote as
    available."""
    with _SESSIONS_LOCK:
        s = _SESSIONS.get(key)
    if s is not None:
        if time.monotonic() - s.touched < IN_USE_SECONDS:
            return False
        s.stop()
        for st in s.states.values():
            if st.job:
                st.job.thread.join(5.0)   # it holds ffmpeg.log open, which blocks deletion on Windows
    shutil.rmtree(path, ignore_errors=True)
    return not os.path.exists(path)


def sweep_cache() -> None:
    """Keep the cache within its limits; called at startup and on a timer."""
    _sweep()


def _sweep() -> None:
    """Forget idle sessions; delete folders unused for a day; then delete the least recently used
    folders until the cache is under its size cap. Folders being played are never deleted."""
    global _LAST_SWEEP
    now = time.monotonic()
    if now - _LAST_SWEEP < SWEEP_INTERVAL_SECONDS:
        return
    _LAST_SWEEP = now
    with _SESSIONS_LOCK:
        idle = [k for k, s in _SESSIONS.items() if now - s.touched > 6 * 3600]
        for k in idle:
            _SESSIONS.pop(k).stop()
    base = _cache_dir_provider()
    try:
        names = os.listdir(base)
    except OSError:
        return
    cutoff = time.time() - CACHE_MAX_AGE_SECONDS
    kept = []   # (last_used, name, size, path) of folders still on disk
    for name in names:
        p = os.path.join(base, name)
        try:
            if not os.path.isdir(p):
                continue
            last = _last_used(p)
            if last < cutoff and _delete_folder(name, p):
                continue
            kept.append((last, name, _folder_bytes(p), p))
        except OSError:
            continue
    cap = max(0, int(_cache_max_bytes_provider()))
    total = sum(size for _, _, size, _ in kept)
    for last, name, size, p in sorted(kept):   # least recently used first
        if total <= cap:
            break
        if _delete_folder(name, p):
            total -= size


# --------------------------------------------------------------- playlists

def media_playlist(plan: Plan, variant: str, url_for: Callable[[str], str]) -> str:
    target = max(int(math.ceil(plan.segment_duration(i))) for i in range(len(plan.starts)))
    lines = [
        "#EXTM3U", "#EXT-X-VERSION:7", f"#EXT-X-TARGETDURATION:{target}", "#EXT-X-PLAYLIST-TYPE:VOD",
        "#EXT-X-MEDIA-SEQUENCE:0", "#EXT-X-INDEPENDENT-SEGMENTS",
        f'#EXT-X-MAP:URI="{url_for(f"{variant}/init.mp4")}"',
    ]
    for i in range(len(plan.starts)):
        lines.append("#EXTINF:%.6f," % plan.segment_duration(i))
        lines.append(url_for(f"{variant}/{i}.m4s"))
    lines.append("#EXT-X-ENDLIST")
    return "\n".join(lines) + "\n"


def listed_variants(plan: Plan, data_saving: bool = True) -> List[Variant]:
    """The levels a player is offered. Data saving on: the full ladder, so the player may step down on a weak
    network. Off: only the levels that lose nothing against the source (video always gets its one level)."""
    if plan.kind != "audio":
        return list(plan.variants)
    chosen = [v for v in plan.variants if (v.saving if data_saving else v.exact)]
    return chosen or [v for v in plan.variants if v.saving]


def master_playlist(plan: Plan, url_for: Callable[[str], str], data_saving: bool = True) -> str:
    lines = ["#EXTM3U", "#EXT-X-VERSION:7", "#EXT-X-INDEPENDENT-SEGMENTS"]
    for v in listed_variants(plan, data_saving):
        lines.append(f'#EXT-X-STREAM-INF:BANDWIDTH={v.bandwidth},CODECS="{v.codecs}"')
        lines.append(url_for(f"{v.name}/index.m3u8"))
    return "\n".join(lines) + "\n"
