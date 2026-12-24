from __future__ import annotations

import sqlite3
from contextlib import closing

import pytest

from debripod.storage import database


class _RecordingConnection:
    def __init__(self, conn: sqlite3.Connection, *, fail: bool = False) -> None:
        self._conn = conn
        self._fail = fail
        self.closed = False

    def execute(self, *args, **kwargs):
        if self._fail:
            raise sqlite3.OperationalError("boom")
        return self._conn.execute(*args, **kwargs)

    def close(self) -> None:
        self.closed = True
        self._conn.close()

    def __getattr__(self, name):
        return getattr(self._conn, name)


@pytest.fixture
def db(tmp_path, monkeypatch):
    monkeypatch.setenv("DEBRIPOD_DATABASE", str(tmp_path / "close.sqlite3"))
    monkeypatch.setenv("DEBRIPOD_BACKUP_DIRECTORY", str(tmp_path / "backups"))
    database.initialize_database()
    return tmp_path


def _track(monkeypatch, *, fail: bool = False) -> list[_RecordingConnection]:
    created: list[_RecordingConnection] = []
    real_connect = database.connect

    def factory(*args, **kwargs):
        wrapper = _RecordingConnection(real_connect(*args, **kwargs), fail=fail)
        created.append(wrapper)
        return wrapper

    monkeypatch.setattr(database, "connect", factory)
    return created


def test_checkpoint_closes_connection(db, monkeypatch):
    created = _track(monkeypatch)
    result = database.checkpoint()
    assert isinstance(result, tuple) and len(result) == 3
    assert len(created) == 1 and created[0].closed


def test_checkpoint_closes_connection_when_execute_raises(db, monkeypatch):
    created = _track(monkeypatch, fail=True)
    with pytest.raises(sqlite3.OperationalError):
        database.checkpoint()
    assert len(created) == 1 and created[0].closed


def test_database_storage_report_closes_connection(db, monkeypatch):
    created = _track(monkeypatch)
    report = database.database_storage_report()
    assert isinstance(report, dict)
    assert len(created) == 1 and created[0].closed


def test_database_storage_report_closes_connection_when_report_raises(db, monkeypatch):
    created = _track(monkeypatch)

    def failing_report(conn):
        raise RuntimeError("report failed")

    monkeypatch.setattr(database, "storage_report", failing_report)
    with pytest.raises(RuntimeError):
        database.database_storage_report()
    assert len(created) == 1 and created[0].closed


def test_restore_backup_closes_source_when_destination_open_fails(tmp_path, monkeypatch):
    from debripod.storage import backups

    source = tmp_path / "source.sqlite3"
    with closing(sqlite3.connect(source)) as conn:
        conn.execute("CREATE TABLE t(x INTEGER)")
        conn.commit()
    monkeypatch.setenv("DEBRIPOD_BACKUP_DIRECTORY", str(tmp_path / "backups"))
    opened: list[_RecordingConnection] = []
    real_connect = sqlite3.connect
    calls = {"n": 0}

    def factory(target, *args, **kwargs):
        calls["n"] += 1
        if calls["n"] == 2:
            raise sqlite3.OperationalError("cannot open destination")
        wrapper = _RecordingConnection(real_connect(target, *args, **kwargs))
        opened.append(wrapper)
        return wrapper

    monkeypatch.setattr(backups.sqlite3, "connect", factory)
    monkeypatch.setattr(backups, "validate_backup", lambda path: {"integrity": "ok"})
    with pytest.raises(sqlite3.OperationalError):
        backups.restore_backup(source, tmp_path / "restored.sqlite3")
    assert len(opened) == 1 and opened[0].closed
