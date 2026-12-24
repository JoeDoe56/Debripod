from __future__ import annotations

from debripod.Services import soulseek


def test_local_progress_reports_bytes_on_disk(tmp_path):
    final = tmp_path / "song.mp3"
    incoming = tmp_path / "incoming" / "song.mp3"
    incoming.parent.mkdir()
    incoming.with_name("song.mp3.part").write_bytes(b"x" * 123)
    path, done = soulseek._slsk_local_progress(str(incoming), str(final), 7)
    assert done == 123
    assert path.endswith(".part")


def test_local_progress_missing_file_is_zero_without_fallback(tmp_path):
    path, done = soulseek._slsk_local_progress(str(tmp_path / "a.mp3"), str(tmp_path / "b.mp3"), 0)
    assert (path, done) == ("", 0)
