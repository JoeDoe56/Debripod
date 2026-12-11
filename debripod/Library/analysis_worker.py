"""Visualizer audio analysis, run in its own process.

The per-frame band analysis is plain Python and holds the interpreter lock for
about a second per track. Run inside the server it stalls every request while
the library is being analysed, so metadata.py starts this file as a separate,
low-priority process. It only imports the standard library so it can run with
``python -I`` and never imports the server.

Usage: analysis_worker.py FFMPEG AUDIO_PATH SAMPLE_RATE_HZ FRAMES_PER_SECOND BAND_HZ...
Writes the raw feature blob (len(bands) + 2 bytes per frame) to stdout.
"""
from __future__ import annotations

import math
import os
import struct
import subprocess
import sys


def audio_feature_frame(floats: list[float], energy_avg: float, bands: list[int], sample_rate_hz: int) -> tuple[bytes, float]:
    if not floats:
        return bytes(len(bands) + 2), energy_avg
    rms = math.sqrt(sum(sample * sample for sample in floats) / len(floats))
    energy = max(0.0, min(1.0, rms * 3.2))
    smoothed_energy = energy if not energy_avg else (energy_avg * 0.965 + energy * 0.035)
    beat = max(0.0, min(1.0, (energy - max(0.06, smoothed_energy * 1.28)) * 3.0))
    frame_values: list[int] = []
    for freq in bands:
        coeff = 2.0 * math.cos(2.0 * math.pi * freq / sample_rate_hz)
        q0 = q1 = q2 = 0.0
        for sample in floats:
            q0 = coeff * q1 - q2 + sample
            q2 = q1
            q1 = q0
        power = q1 * q1 + q2 * q2 - coeff * q1 * q2
        value = max(0.0, min(1.0, math.sqrt(max(0.0, power)) / len(floats) * 10.0))
        frame_values.append(int(round(value * 255)))
    return bytes(frame_values + [int(round(energy * 255)), int(round(beat * 255))]), smoothed_energy


def analyse(ffmpeg: str, abs_path: str, sample_rate_hz: int, frames_per_second: int, bands: list[int]) -> bytes:
    frame_samples = max(1, int(sample_rate_hz / frames_per_second))
    frame_bytes = frame_samples * 2
    args = [ffmpeg, "-hide_banner", "-loglevel", "error", "-i", abs_path, "-vn", "-ac", "1",
            "-ar", str(sample_rate_hz), "-f", "s16le", "pipe:1"]
    blob = bytearray()
    energy_avg = 0.0
    proc = subprocess.Popen(args, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
    try:
        assert proc.stdout is not None
        unpack = struct.Struct("<" + "h" * frame_samples).unpack
        while True:
            chunk = proc.stdout.read(frame_bytes)
            if not chunk or len(chunk) < frame_bytes:
                break
            floats = [s / 32768.0 for s in unpack(chunk)]
            frame, energy_avg = audio_feature_frame(floats, energy_avg, bands, sample_rate_hz)
            blob.extend(frame)
    finally:
        try:
            proc.kill()
        except Exception:
            pass
        try:
            proc.wait(timeout=5)
        except Exception:
            pass
        try:
            proc.stdout.close() if proc.stdout else None
        except Exception:
            pass
    return bytes(blob)


def main(argv: list[str]) -> int:
    if len(argv) < 6:
        return 2
    if hasattr(os, "nice"):
        try:
            os.nice(10)
        except OSError:
            pass
    ffmpeg, abs_path, sample_rate, rate = argv[1], argv[2], int(argv[3]), int(argv[4])
    bands = [int(value) for value in argv[5:]]
    try:
        blob = analyse(ffmpeg, abs_path, sample_rate, rate, bands)
    except Exception:
        return 1
    sys.stdout.buffer.write(blob)
    sys.stdout.buffer.flush()
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
