from __future__ import annotations

import sqlite3

import pytest

from debripod.storage import backups, database, migrations


def test_backup_validation_restore_and_storage_report(tmp_path, monkeypatch):
    db_path = tmp_path / "debripod.sqlite3"
    backup_dir = tmp_path / "backups"
    monkeypatch.setenv("DEBRIPOD_DATABASE", str(db_path))
    monkeypatch.setenv("DEBRIPOD_BACKUP_DIRECTORY", str(backup_dir))
    database.initialize_database()
    with database.database() as conn:
        conn.execute("INSERT INTO users(user_id,username,password_hash,created_at,updated_at) VALUES(?,?,?,?,?)", ("u1", "alice", "hash", 1, 1))
    backup = database.create_database_backup(reason="test")
    assert backups.validate_backup(backup["path"])["integrity"].lower() == "ok"

    with database.database() as conn:
        conn.execute("INSERT INTO users(user_id,username,password_hash,created_at,updated_at) VALUES(?,?,?,?,?)", ("u2", "bob", "hash", 1, 1))
    database.restore_database_backup(str(backup["path"]))
    with database.database(write=False) as conn:
        assert [row[0] for row in conn.execute("SELECT username FROM users ORDER BY username")] == ["alice"]
    report = database.database_storage_report()
    assert report["tables"]["users"]["row_count"] == 1

    corrupt = tmp_path / "corrupt.sqlite3"
    corrupt.write_bytes(b"not sqlite")
    with pytest.raises(ValueError):
        backups.validate_backup(corrupt)


def test_list_backups_uses_metadata_without_opening_the_database(tmp_path, monkeypatch):
    db_path = tmp_path / "debripod.sqlite3"
    monkeypatch.setenv("DEBRIPOD_DATABASE", str(db_path))
    monkeypatch.setenv("DEBRIPOD_BACKUP_DIRECTORY", str(tmp_path / "backups"))
    database.initialize_database()
    created = database.create_database_backup(reason="listing")
    calls = []
    monkeypatch.setattr(backups, "validate_backup", lambda path: calls.append(path) or {})
    listed = backups.list_backups(db_path)
    assert calls == []
    assert [item["path"] for item in listed] == [created["path"]]
    assert listed[0]["reason"] == "listing"
    assert listed[0]["integrity"].lower() == "ok"


def test_connect_migrates_once_and_again_for_a_new_file(tmp_path, monkeypatch):
    calls = []
    real = database.migrate
    monkeypatch.setattr(database, "migrate", lambda conn: calls.append(1) or real(conn))
    db_path = tmp_path / "once.sqlite3"
    monkeypatch.setenv("DEBRIPOD_DATABASE", str(db_path))
    for _ in range(3):
        database.connect().close()
    assert len(calls) == 1
    for suffix in ("", "-wal", "-shm"):
        (tmp_path / f"once.sqlite3{suffix}").unlink(missing_ok=True)
    conn = database.connect()
    try:
        assert int(conn.execute("PRAGMA user_version").fetchone()[0]) == migrations.MIGRATIONS[-1][0]
    finally:
        conn.close()
    assert len(calls) == 2


def test_new_step_backs_up_the_database_first(tmp_path, monkeypatch):
    db_path = tmp_path / "debripod.sqlite3"
    monkeypatch.setenv("DEBRIPOD_BACKUP_DIRECTORY", str(tmp_path / "backups"))
    conn = sqlite3.connect(db_path)
    try:
        baseline = migrations.migrate(conn)
        assert baseline == migrations.BASELINE_VERSION
        step = (baseline + 1, "next", lambda c: c.execute("CREATE TABLE added(id INTEGER)"))
        monkeypatch.setattr(migrations, "MIGRATIONS", (*migrations.MIGRATIONS, step))
        assert migrations.migrate(conn) == baseline + 1
        assert conn.execute("SELECT count(*) FROM added").fetchone()[0] == 0
    finally:
        conn.close()
    created = backups.list_backups(db_path)
    assert [item["schema_version"] for item in created] == [baseline]
    assert created[0]["automatic"] is True


def test_up_to_date_database_is_left_alone(tmp_path):
    conn = sqlite3.connect(tmp_path / "current.sqlite3")
    try:
        migrations.migrate(conn)
        before = list(conn.iterdump())
        assert migrations.migrate(conn) == migrations.BASELINE_VERSION
        assert list(conn.iterdump()) == before
    finally:
        conn.close()


def test_database_from_before_the_baseline_is_refused_unchanged(tmp_path):
    conn = sqlite3.connect(tmp_path / "old.sqlite3")
    try:
        conn.execute("CREATE TABLE keep(id INTEGER)")
        conn.execute("PRAGMA user_version=18")
        with pytest.raises(migrations.UnsupportedDatabaseError):
            migrations.migrate(conn)
        assert [row[0] for row in conn.execute("SELECT name FROM sqlite_master")] == ["keep"]
        assert conn.execute("PRAGMA user_version").fetchone()[0] == 18
    finally:
        conn.close()


def test_restoring_an_old_backup_keeps_the_current_database(tmp_path, monkeypatch):
    monkeypatch.setenv("DEBRIPOD_DATABASE", str(tmp_path / "live.sqlite3"))
    monkeypatch.setenv("DEBRIPOD_BACKUP_DIRECTORY", str(tmp_path / "backups"))
    with database.database() as conn:
        conn.execute("INSERT INTO app_settings VALUES('','MARK','1',0)")
    old = tmp_path / "old.sqlite3"
    conn = sqlite3.connect(old)
    conn.execute("CREATE TABLE keep(id INTEGER)")
    conn.execute("PRAGMA user_version=18")
    conn.commit()
    conn.close()
    with pytest.raises(migrations.UnsupportedDatabaseError):
        database.restore_database_backup(str(old))
    with database.database(write=False) as conn:
        assert conn.execute("SELECT value_json FROM app_settings WHERE key='MARK'").fetchone()[0] == "1"
