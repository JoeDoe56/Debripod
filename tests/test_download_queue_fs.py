from __future__ import annotations

import asyncio
import threading

from debripod import runtime_debrid_downloads as downloads


def test_free_download_path_skips_existing_names(tmp_path):
    (tmp_path / "a.bin").write_bytes(b"1")
    (tmp_path / "a (1).bin").write_bytes(b"2")
    assert downloads._free_download_path(str(tmp_path / "a.bin")) == str(tmp_path / "a (2).bin")
    assert downloads._free_download_path(str(tmp_path / "b.bin")) == str(tmp_path / "b.bin")


def test_remove_partial_download_removes_file_off_loop(tmp_path):
    part = tmp_path / "p.bin"
    part.write_bytes(b"x")
    seen = {}
    real_remove = downloads.os.remove

    def spy(path):
        seen["thread"] = threading.current_thread()
        real_remove(path)

    downloads.os.remove = spy
    try:
        async def go():
            loop_thread = threading.current_thread()
            await asyncio.to_thread(downloads._remove_partial_download, str(part))
            return loop_thread
        loop_thread = asyncio.run(go())
    finally:
        downloads.os.remove = real_remove
    assert not part.exists()
    assert seen["thread"] is not loop_thread


def test_remove_partial_download_ignores_missing_file(tmp_path):
    downloads._remove_partial_download(str(tmp_path / "missing.bin"))
    downloads._remove_partial_download("")
