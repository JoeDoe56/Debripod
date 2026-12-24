"""Visualizer analysis runs in a separate process so it cannot stall the server."""
from __future__ import annotations

import shutil
import subprocess

import pytest

from debripod.Library import analysis_worker, metadata


def test_decode_runs_worker_process_not_in_server(monkeypatch):
    calls = []
    real_popen = subprocess.Popen

    def spy(args, *a, **kw):
        calls.append(list(args))
        return real_popen(["python3", "-c", "pass"], stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)

    monkeypatch.setattr(metadata.subprocess, "Popen", spy)
    blob, frames = metadata._decode_audio_feature_blob("/nonexistent.m4a")
    assert (blob, frames) == (b"", 0)
    assert calls and calls[0][2].endswith("analysis_worker.py")
    assert "-I" in calls[0]


def test_frame_function_matches_worker():
    floats = [((i * 37) % 200 - 100) / 120.0 for i in range(1066)]
    assert metadata._audio_feature_frame(floats, 0.2) == analysis_worker.audio_feature_frame(
        floats, 0.2, metadata.ANALYSIS_BANDS, metadata.ANALYSIS_SAMPLE_RATE_HZ
    )


@pytest.mark.skipif(not shutil.which("ffmpeg"), reason="ffmpeg not installed")
def test_worker_output_matches_in_process_analysis(tmp_path):
    song = tmp_path / "tone.m4a"
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-f", "lavfi", "-i", "sine=frequency=440:duration=3", "-c:a", "aac", str(song)], check=True)
    monkey_ffmpeg = metadata._ffmpeg_path_value
    blob, frames = metadata._decode_audio_feature_blob(str(song))
    expected = analysis_worker.analyse(monkey_ffmpeg(), str(song), metadata.ANALYSIS_SAMPLE_RATE_HZ, metadata.ANALYSIS_RATE_HZ, metadata.ANALYSIS_BANDS)
    assert frames > 0 and blob == expected
    assert len(blob) == frames * metadata.ANALYSIS_FRAME_STRIDE
