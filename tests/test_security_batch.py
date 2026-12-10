from __future__ import annotations

from pathlib import Path

from debripod.Library import playlists
from debripod.media_types import SMART_PLAYLISTS_FOLDER_NAME

BASE = Path(__file__).resolve().parents[1] / "debripod"
MEDIA = playlists.SMART_PLAYLIST_MEDIA_FILENAME
RULES = playlists.SMART_PLAYLIST_RULES_FILENAME


def _make_smart(folder: Path) -> None:
    folder.mkdir(parents=True)
    (folder / MEDIA).write_text("#EXTM3U\n")
    (folder / RULES).write_text("")


def test_delete_smart_playlist_refuses_the_shared_folder(tmp_path):
    root = tmp_path / "root"
    shared = root / SMART_PLAYLISTS_FOLDER_NAME
    _make_smart(shared)
    ok, err, _ = playlists.delete_root_playlist(str(root), f"{SMART_PLAYLISTS_FOLDER_NAME}/{MEDIA}")
    assert ok is False
    assert err == "Invalid playlist path"
    assert shared.is_dir()


def test_delete_smart_playlist_removes_its_own_folder(tmp_path):
    root = tmp_path / "root"
    own = root / SMART_PLAYLISTS_FOLDER_NAME / "Mix"
    _make_smart(own)
    ok, _err, _ = playlists.delete_root_playlist(str(root), f"{SMART_PLAYLISTS_FOLDER_NAME}/Mix/{MEDIA}")
    assert ok is True
    assert not own.exists()


def test_debrid_generic_errors_do_not_embed_exception_text():
    for name in ("alldebrid", "premiumize", "real_debrid", "torbox"):
        src = (BASE / "Services" / "debrid" / f"{name}.py").read_text(encoding="utf-8")
        assert "request failed: {exc}" not in src, name


def test_mcp_get_tasks_uses_the_caller_scope():
    src = (BASE / "MCP" / "routes.py").read_text(encoding="utf-8")
    assert "list_tasks_for_user(runtime.user_id)" in src
    assert "for t in list_tasks():" not in src


def test_log_budget_keys_on_client_ip():
    src = (BASE / "Routes" / "logs.py").read_text(encoding="utf-8")
    assert "client_budget(client_ip(request)" in src
    assert "str(request.remote" not in src


def test_audio_decode_waits_for_ffmpeg_exit():
    src = (BASE / "Library" / "metadata.py").read_text(encoding="utf-8")
    body = src.split("def _decode_audio_feature_blob", 1)[1].split("\ndef ", 1)[0]
    assert "import subprocess" not in body
    assert "proc.wait(timeout=5)" in body


def test_unused_slsk_path_helpers_are_removed():
    from debripod.Services import soulseek

    for name in ("_slsk_local_path", "_slsk_task_download_dir", "_slsk_expected_incoming_path"):
        assert not hasattr(soulseek, name), name


def test_soulseek_poll_task_is_stored_and_loop_honours_stop():
    src = (BASE / "Services" / "soulseek.py").read_text(encoding="utf-8")
    assert "self._poll_task = asyncio.create_task(self._poll_transfers_loop())" in src
    assert "while not self._stop.is_set():" in src


def test_notification_click_resolves_against_origin():
    src = (BASE / "static" / "debripod-sw.js").read_text(encoding="utf-8")
    assert "new URL(rawDestination, self.location.origin)" in src
