from __future__ import annotations

import sys
from pathlib import Path

import pytest

from debripod import data_dir as dd


@pytest.mark.parametrize(
    ("platform", "variable", "expected"),
    [
        ("win32", "APPDATA", ("base", "DebriPod")),
        ("linux", "XDG_CONFIG_HOME", ("base", "debripod")),
        ("darwin", "", ("home", "Library", "Application Support", "DebriPod")),
    ],
)
def test_default_folder_per_system(tmp_path, monkeypatch, platform, variable, expected):
    monkeypatch.delenv("DEBRIPOD_DATA_DIR", raising=False)
    monkeypatch.setattr(sys, "platform", platform)
    monkeypatch.setattr(Path, "home", lambda: tmp_path / "home")
    if variable:
        monkeypatch.setenv(variable, str(tmp_path / "base"))
    assert dd.data_dir() == tmp_path.joinpath(*expected)
