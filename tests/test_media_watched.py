"""Mark as watched / unwatched (m16027): 100% or cleared, and a replay keeps a hand-marked episode watched."""
import debripod.playback.state as st
from debripod.playback.state import PlaybackRuntime, media_progress_for, playback_update_from_client, set_media_watched


def test_mark_watched_then_unwatched(monkeypatch):
    monkeypatch.setattr(st, "save_playback_state_best_effort", lambda runtime=None: None)
    r = PlaybackRuntime(user_id="t")
    assert set_media_watched([{"root_id": "a", "rel": "S01E01.mkv", "duration": 1200}], True, r)["ok"]
    assert media_progress_for("a", "S01E01.mkv", r)["completion_percent"] == 100
    playback_update_from_client({"media": "video", "root_id": "a", "rel": "S01E01.mkv", "position": 30, "duration": 1200, "event": "time"}, r)
    assert media_progress_for("a", "S01E01.mkv", r)["completion_percent"] == 100
    set_media_watched([{"root_id": "a", "rel": "S01E01.mkv"}], False, r)
    assert media_progress_for("a", "S01E01.mkv", r)["completion_percent"] == 0


def test_no_items_is_an_error():
    assert not set_media_watched([], True, PlaybackRuntime(user_id="t"))["ok"]
