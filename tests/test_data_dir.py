from __future__ import annotations

import errno
import json
import os
import sqlite3
import sys
from contextlib import closing
from pathlib import Path

import pytest

from debripod import data_dir as dd
from debripod.storage import legacy_import


@pytest.fixture
def install(tmp_path, monkeypatch):
    """An old install with its data in the program folder."""
    root = (tmp_path / "program").resolve()
    target = (tmp_path / "home" / "DebriPod").resolve()
    monkeypatch.setenv("DEBRIPOD_DATA_DIR", str(target))
    monkeypatch.delenv("DEBRIPOD_DATABASE", raising=False)
    data = root / "data"
    (data / "users" / "u1").mkdir(parents=True)
    (data / "users" / "u1" / "song.flac").write_bytes(b"song")
    (data / "logs").mkdir()
    (data / "logs" / "debripod.log").write_text("log")
    (root / "config").mkdir()
    (root / "config" / "debripod.local.json").write_text("{}")
    with closing(sqlite3.connect(data / dd.DATABASE_NAME)) as conn, conn:
        conn.executescript(
            """
            CREATE TABLE tasks(task_id TEXT PRIMARY KEY, task_dir TEXT, state_json TEXT);
            CREATE TABLE task_files(task_id TEXT, local_path TEXT);
            CREATE TABLE legacy_imports(source_path TEXT PRIMARY KEY, source_kind TEXT,
                imported_at REAL, row_counts_json TEXT, backup_path TEXT);
            """
        )
        song = str(data / "users" / "u1" / "song.flac")
        state = {"files": [{"path": song}], "note": "data stays", "other": str(root / "database" / "x")}
        conn.execute("INSERT INTO tasks VALUES('t1',?,?)", (str(data / "users" / "u1"), json.dumps(state)))
        conn.execute("INSERT INTO task_files VALUES('t1',?)", (song,))
        conn.execute("INSERT INTO task_files VALUES('t1','/music/elsewhere.flac')")
        for old in (data / "users" / "u1" / "library.sqlite3", root / "config" / "auth.sqlite3"):
            conn.execute("INSERT INTO legacy_imports VALUES(?,'library',0,'{}',?)", (str(old), f"{old}.migrated.local"))
    return root, target


def tree(folder: Path) -> dict[str, bytes]:
    return {str(p.relative_to(folder)): p.read_bytes() for p in folder.rglob("*") if p.is_file()}


def rows(target: Path, query: str) -> list[tuple]:
    with closing(sqlite3.connect(target / dd.DATABASE_NAME)) as conn:
        return conn.execute(query).fetchall()


def check_moved(root: Path, target: Path) -> None:
    assert not (root / "data").exists()
    assert not (root / "config").exists()
    song = target / "users" / "u1" / "song.flac"
    assert song.read_bytes() == b"song"
    assert (target / "config" / "debripod.local.json").read_text() == "{}"
    assert rows(target, "SELECT task_dir FROM tasks") == [(str(song.parent),)]
    assert rows(target, "SELECT local_path FROM task_files") == [(str(song),), ("/music/elsewhere.flac",)]
    state = json.loads(rows(target, "SELECT state_json FROM tasks")[0][0])
    assert state == {"files": [{"path": str(song)}], "note": "data stays", "other": str(root / "database" / "x")}


def test_moves_everything_and_updates_saved_paths(install):
    root, target = install
    assert dd.move_program_folder_data(root) is True
    assert dd.update_moved_paths() > 0
    check_moved(root, target)
    before = tree(target)
    assert dd.move_program_folder_data(root) is False
    assert dd.update_moved_paths() == 0
    assert tree(target) == before


def test_copies_between_drives(install, monkeypatch):
    root, target = install

    def other_drive(*_args, **_kwargs):
        raise OSError(errno.EXDEV, "other drive")

    monkeypatch.setattr(dd.os, "rename", other_drive)
    assert dd.move_program_folder_data(root) is True
    dd.update_moved_paths()
    check_moved(root, target)


def test_finished_imports_are_not_repeated_after_the_move(install):
    root, target = install
    dd.move_program_folder_data(root)
    dd.update_moved_paths()
    for old in (target / "users" / "u1" / "library.sqlite3", target / "config" / "auth.sqlite3"):
        with closing(sqlite3.connect(old)) as conn, conn:
            conn.execute("CREATE TABLE task_files(task_id TEXT, local_path TEXT)")
            conn.execute("INSERT INTO task_files VALUES('old','old')")
    with closing(sqlite3.connect(target / dd.DATABASE_NAME)) as conn:
        assert legacy_import.import_legacy_databases(conn) == {}


def test_failed_move_puts_everything_back(install, monkeypatch):
    root, target = install
    before = tree(root)
    real = os.rename

    def locked(source, destination, *args, **kwargs):
        if Path(source) == root / "data" / dd.DATABASE_NAME:
            raise PermissionError(errno.EACCES, "in use")
        return real(source, destination, *args, **kwargs)

    monkeypatch.setattr(dd.os, "rename", locked)
    with pytest.raises(dd.DataMoveError):
        dd.move_program_folder_data(root)
    assert tree(root) == before
    assert tree(target) == {}


def test_database_in_use_is_refused(install):
    root, target = install
    with closing(sqlite3.connect(root / "data" / dd.DATABASE_NAME, isolation_level=None)) as conn:
        conn.execute("PRAGMA journal_mode=WAL")
        conn.execute("BEGIN IMMEDIATE")
        conn.execute("INSERT INTO task_files VALUES('t2','x')")
        with pytest.raises(dd.DataMoveError):
            dd.move_program_folder_data(root)
        conn.execute("ROLLBACK")
    assert (root / "data" / "users" / "u1" / "song.flac").exists()
    assert tree(target) == {}


def test_existing_database_is_never_overwritten(install):
    root, target = install
    target.mkdir(parents=True)
    (target / dd.DATABASE_NAME).write_bytes(b"current")
    before = tree(root)
    assert dd.move_program_folder_data(root) is False
    assert (target / dd.DATABASE_NAME).read_bytes() == b"current"
    assert tree(root) == before


def test_new_install_moves_nothing(tmp_path, monkeypatch):
    monkeypatch.setenv("DEBRIPOD_DATA_DIR", str(tmp_path / "new"))
    assert dd.move_program_folder_data(tmp_path / "program") is False
    assert not (tmp_path / "new").exists()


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
