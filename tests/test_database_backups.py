from __future__ import annotations

import sqlite3

import pytest

from debripod.storage import backups, database, migrations


def test_migration_creates_verified_backup_before_advancing(tmp_path, monkeypatch):
    db_path = tmp_path / "debripod.sqlite3"
    backup_dir = tmp_path / "backups"
    monkeypatch.setenv("DEBRIPOD_BACKUP_DIRECTORY", str(backup_dir))
    conn = sqlite3.connect(db_path)
    try:
        all_migrations = migrations.MIGRATIONS
        monkeypatch.setattr(migrations, "MIGRATIONS", all_migrations[:9])
        assert migrations.migrate(conn) == 9
        monkeypatch.setattr(migrations, "MIGRATIONS", all_migrations)
        assert migrations.migrate(conn) == migrations.MIGRATIONS[-1][0]
    finally:
        conn.close()

    created = backups.list_backups(db_path)
    assert len(created) == 1
    assert created[0]["automatic"] is True
    assert created[0]["schema_version"] == 9
    assert created[0]["integrity"].lower() == "ok"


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


def test_runtime_json_import_runs_once(tmp_path, monkeypatch):
    import json as _json
    from debripod.storage import legacy_import
    monkeypatch.setenv("DEBRIPOD_DATABASE", str(tmp_path / "rtjson.sqlite3"))
    database.initialize_database()
    cache = tmp_path / "cache"
    cache.mkdir()
    legacy_import.migrate_runtime_json(cache)
    (cache / "lastfm_loved.json").write_text(_json.dumps({"tracks": {"a": 1}}), encoding="utf-8")
    assert legacy_import.migrate_runtime_json(cache)["lastfm_loved"] == 0
    assert (cache / "lastfm_loved.json").exists()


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
