"""Totals the side panel shows for shows, seasons and playlists."""
from __future__ import annotations

from debripod.Library.playlists import playlist_totals, playlists_overview, scan_root_playlists
from debripod.Library.row_metadata import video_totals
from debripod.media_types import PLAYLISTS_FOLDER_NAME


def make_playlist(root, name, entries):
    folder = root / PLAYLISTS_FOLDER_NAME
    folder.mkdir(exist_ok=True)
    (folder / name).write_text("#EXTM3U\n" + "\n".join(entries) + "\n", encoding="utf-8")


def test_video_totals_add_runtime_and_size_and_report_unknown_durations():
    records = [{"duration": 2520, "size": 100}, {"duration": "2400.5", "file_size": 50}, {"duration": None}]
    assert video_totals(records) == {"total_duration": 4920.5, "total_size": 150, "unknown_duration_count": 1}


def test_video_totals_leave_out_what_is_not_known():
    assert video_totals([]) == {}
    assert video_totals([{"duration": 0}, {"duration": "bad", "size": None}]) == {}


def test_playlist_totals_match_entries_to_the_index(tmp_path):
    for name in ("one.flac", "two.flac", "new.flac"):
        (tmp_path / name).write_bytes(b"x")
    make_playlist(tmp_path, "Mix.m3u", ["../one.flac", "../two.flac", "../two.flac", "../new.flac", "../gone.flac"])
    index = {"tracks": [{"rel": "one.flac", "duration": 60, "size": 10}, {"rel": "two.flac", "duration": 90, "size": 20}]}
    row = scan_root_playlists(str(tmp_path))[0]
    assert playlist_totals(str(tmp_path), row, index) == {
        "item_count": 3, "total_duration": 150, "total_size": 30, "unknown_duration_count": 1,
    }
    assert playlist_totals(str(tmp_path), row, None) == {"item_count": 3}


def test_playlists_overview_counts_and_names_playlists(tmp_path):
    for name in ("b.m3u", "A.m3u", "c.m3u"):
        make_playlist(tmp_path, name, [])
    assert playlists_overview([str(tmp_path), ""], name_limit=2) == {
        "count": 3, "smart_count": 0, "playlist_names": ["A", "b"],
    }
    assert playlists_overview([]) == {"count": 0, "smart_count": 0, "playlist_names": []}
