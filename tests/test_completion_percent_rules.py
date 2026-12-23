import types

import pytest

from debripod.Library import video_parse
from debripod.playback import state
from debripod.Services import youtube


@pytest.mark.parametrize(("position", "duration", "ended"), [
    (0, 0, False), (0, 100, False), (50, 100, False), (80, 100, False),
    (10, 100, True), (None, 100, False), ("x", 100, False), (100, 0, False),
])
def test_completion_percent_single_rule(position, duration, ended):
    assert video_parse.completion_percent({"position": position, "duration": duration, "ended": ended}) == \
        state.completion_percent(position, duration, ended)


def test_completion_percent_duration_fallback_argument():
    assert video_parse.completion_percent({"position": 50}, 100) == state.completion_percent(50, 100, False) == 50


def test_youtube_base_args_unchanged(monkeypatch):
    monkeypatch.setattr(youtube, "_ytdlp_ffmpeg_location", lambda: "")
    assert youtube._yt_dlp_base_args() == ["--no-playlist", "--no-warnings", "--ignore-config", "--encoding", "utf-8", "-S", "res,vcodec:h264,acodec:aac"]
    monkeypatch.setattr(youtube, "_ytdlp_ffmpeg_location", lambda: "/ff")
    assert youtube._yt_dlp_base_args()[-2:] == ["--ffmpeg-location", "/ff"]
