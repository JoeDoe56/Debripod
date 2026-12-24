from __future__ import annotations

import subprocess

import pytest

from debripod import settings


def _osascript(monkeypatch, returncode=0, stdout="", stderr=""):
    calls = []

    def run(args, **kwargs):
        calls.append(args)
        return subprocess.CompletedProcess(args, returncode, stdout, stderr)

    monkeypatch.setattr(settings.sys, "platform", "darwin")
    monkeypatch.setattr(settings.subprocess, "run", run)
    return calls


def test_folder_dialog_returns_the_path_without_a_trailing_slash(monkeypatch):
    calls = _osascript(monkeypatch, stdout="/Users/alice/Music/Été & more/\n")
    assert settings.pick_system_path("directory") == "/Users/alice/Music/Été & more"
    assert calls[0][0] == "/usr/bin/osascript"
    assert "choose folder" in calls[0][-1]


def test_file_dialog_asks_for_a_file(monkeypatch):
    calls = _osascript(monkeypatch, stdout="/opt/homebrew/bin/ffmpeg\n")
    assert settings.pick_system_path("file") == "/opt/homebrew/bin/ffmpeg"
    assert "choose file" in calls[0][-1]


def test_cancel_returns_no_path_in_any_language(monkeypatch):
    _osascript(monkeypatch, returncode=1, stderr="0:42: execution error: Annulé par l’utilisateur. (-128)\n")
    assert settings.pick_system_path("directory") == ""


def test_a_dialog_that_cannot_open_is_an_error(monkeypatch):
    _osascript(monkeypatch, returncode=1, stderr="execution error: No user interaction allowed. (-1713)\n")
    with pytest.raises(RuntimeError):
        settings.pick_system_path("directory")
