"""Keyframe times of a video file, read from the container's index.

Copying video into HLS segments only works when the playlist is built from the
source's real keyframe times. Matroska files carry them in their Cues element,
so they can be read without scanning the whole file (a remux of a film can be
tens of gigabytes). Anything else returns None and the caller encodes instead.
"""
from __future__ import annotations

import os
from typing import BinaryIO, List, Optional, Tuple

ID_SEGMENT = 0x18538067
ID_SEEKHEAD = 0x114D9B74
ID_SEEK = 0x4DBB
ID_SEEKID = 0x53AB
ID_SEEKPOS = 0x53AC
ID_INFO = 0x1549A966
ID_TIMESCALE = 0x2AD7B1
ID_DURATION = 0x4489
ID_TRACKS = 0x1654AE6B
ID_TRACKENTRY = 0xAE
ID_TRACKNUMBER = 0xD7
ID_TRACKTYPE = 0x83
ID_CUES = 0x1C53BB6B
ID_CUEPOINT = 0xBB
ID_CUETIME = 0xB3
ID_CUETRACKPOS = 0xB7
ID_CUETRACK = 0xF7
ID_CLUSTER = 0x1F43B675

UNKNOWN = -1
MAX_ELEMENT_READ = 64 * 1024 * 1024  # Cues of very long files stay well under this


def _read_id(f: BinaryIO) -> Optional[int]:
    b = f.read(1)
    if not b:
        return None
    first = b[0]
    length = 1
    mask = 0x80
    while length <= 4 and not (first & mask):
        mask >>= 1
        length += 1
    if length > 4:
        raise ValueError("bad EBML id")
    rest = f.read(length - 1)
    if len(rest) != length - 1:
        return None
    return int.from_bytes(b + rest, "big")


def _read_size(f: BinaryIO) -> Optional[int]:
    b = f.read(1)
    if not b:
        return None
    first = b[0]
    length = 1
    mask = 0x80
    while length <= 8 and not (first & mask):
        mask >>= 1
        length += 1
    if length > 8:
        raise ValueError("bad EBML size")
    rest = f.read(length - 1)
    if len(rest) != length - 1:
        return None
    value = first & (mask - 1)
    all_ones = value == mask - 1
    for c in rest:
        value = (value << 8) | c
        all_ones = all_ones and c == 0xFF
    return UNKNOWN if all_ones else value


def _children(data: bytes) -> List[Tuple[int, bytes]]:
    """Parse a fully read master element's body into (id, payload) pairs."""
    import io

    out: List[Tuple[int, bytes]] = []
    f = io.BytesIO(data)
    while f.tell() < len(data):
        eid = _read_id(f)
        size = _read_size(f)
        if eid is None or size is None or size == UNKNOWN:
            break
        out.append((eid, f.read(size)))
    return out


def _uint(b: bytes) -> int:
    return int.from_bytes(b, "big") if b else 0


def _float(b: bytes) -> float:
    import struct

    if len(b) == 4:
        return struct.unpack(">f", b)[0]
    if len(b) == 8:
        return struct.unpack(">d", b)[0]
    return 0.0


def matroska_keyframes(path: str) -> Optional[Tuple[List[float], float]]:
    """(keyframe times in seconds for the first video track, duration in seconds), or None."""
    try:
        with open(path, "rb") as f:
            return _matroska_keyframes(f, os.path.getsize(path))
    except (OSError, ValueError):
        return None


def _matroska_keyframes(f: BinaryIO, file_size: int) -> Optional[Tuple[List[float], float]]:
    # EBML header
    if _read_id(f) != 0x1A45DFA3:
        return None
    size = _read_size(f)
    if size is None or size == UNKNOWN:
        return None
    f.seek(size, os.SEEK_CUR)
    if _read_id(f) != ID_SEGMENT:
        return None
    seg_size = _read_size(f)
    seg_start = f.tell()
    seg_end = file_size if seg_size in (None, UNKNOWN) else min(file_size, seg_start + seg_size)

    timescale = 1_000_000
    duration_ticks = 0.0
    video_track: Optional[int] = None
    cues_pos: Optional[int] = None
    cues_data: Optional[bytes] = None

    def read_body(n: int) -> bytes:
        if n > MAX_ELEMENT_READ:
            raise ValueError("element too large")
        return f.read(n)

    # Walk top-level elements until the first Cluster (everything we need is
    # normally before it, or pointed to by the SeekHead).
    while f.tell() < seg_end:
        eid = _read_id(f)
        esize = _read_size(f)
        if eid is None or esize is None:
            break
        if eid == ID_CLUSTER or esize == UNKNOWN:
            break
        if eid == ID_SEEKHEAD:
            for cid, payload in _children(read_body(esize)):
                if cid != ID_SEEK:
                    continue
                target = pos = None
                for sid, sp in _children(payload):
                    if sid == ID_SEEKID:
                        target = _uint(sp)
                    elif sid == ID_SEEKPOS:
                        pos = _uint(sp)
                if target == ID_CUES and pos is not None:
                    cues_pos = seg_start + pos
        elif eid == ID_INFO:
            for cid, payload in _children(read_body(esize)):
                if cid == ID_TIMESCALE:
                    timescale = _uint(payload) or timescale
                elif cid == ID_DURATION:
                    duration_ticks = _float(payload)
        elif eid == ID_TRACKS:
            for cid, payload in _children(read_body(esize)):
                if cid != ID_TRACKENTRY or video_track is not None:
                    continue
                num = ttype = None
                for tid, tp in _children(payload):
                    if tid == ID_TRACKNUMBER:
                        num = _uint(tp)
                    elif tid == ID_TRACKTYPE:
                        ttype = _uint(tp)
                if ttype == 1 and num is not None:
                    video_track = num
        elif eid == ID_CUES:
            cues_data = read_body(esize)
        else:
            f.seek(esize, os.SEEK_CUR)

    if cues_data is None and cues_pos is not None and cues_pos < file_size:
        f.seek(cues_pos)
        if _read_id(f) == ID_CUES:
            esize = _read_size(f)
            if esize not in (None, UNKNOWN):
                cues_data = read_body(esize)
    if cues_data is None or video_track is None:
        return None

    scale = timescale / 1e9
    times: List[float] = []
    for cid, payload in _children(cues_data):
        if cid != ID_CUEPOINT:
            continue
        t = None
        on_video = False
        for pid, pp in _children(payload):
            if pid == ID_CUETIME:
                t = _uint(pp)
            elif pid == ID_CUETRACKPOS:
                for qid, qp in _children(pp):
                    if qid == ID_CUETRACK and _uint(qp) == video_track:
                        on_video = True
        if t is not None and on_video:
            times.append(t * scale)
    times = sorted(set(times))
    if not times:
        return None
    return times, duration_ticks * scale
