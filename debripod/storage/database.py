from __future__ import annotations

import os
import sqlite3
import threading
from contextlib import contextmanager
from pathlib import Path
from typing import Iterator

from ..data_dir import DATABASE_NAME, data_dir
from .backups import create_backup, restore_backup, storage_report, validate_backup
from .migrations import check_supported, migrate

_DB_LOCK = threading.RLock()
_MAINTENANCE = threading.Condition(_DB_LOCK)
_maintenance_active = False
_active_writers = 0
# Database paths already migrated by this process; migrate() only needs to run once per file.
_MIGRATED: set[str] = set()


def database_path() -> str:
    override = os.environ.get("DEBRIPOD_DATABASE")
    path = Path(override).expanduser() if override else data_dir() / DATABASE_NAME
    path.parent.mkdir(parents=True, exist_ok=True)
    return str(path)


def connect(*, initialize: bool = True) -> sqlite3.Connection:
    path = database_path()
    if not os.path.exists(path):
        # A new or deleted file starts unmigrated even if this path was migrated before.
        _MIGRATED.discard(path)
    conn = sqlite3.connect(path, timeout=30)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA busy_timeout=30000")
    conn.execute("PRAGMA foreign_keys=ON")
    conn.execute("PRAGMA journal_mode=WAL")
    conn.execute("PRAGMA journal_size_limit=67108864")
    conn.execute("PRAGMA synchronous=NORMAL")
    if initialize and path not in _MIGRATED:
        with _DB_LOCK:
            if path not in _MIGRATED:
                migrate(conn)
                _MIGRATED.add(path)
    return conn


def initialize_database() -> int:
    conn = connect(initialize=False)
    try:
        version = migrate(conn)
        _MIGRATED.add(database_path())
        return version
    finally:
        conn.close()


@contextmanager
def database(*, write: bool = True) -> Iterator[sqlite3.Connection]:
    global _active_writers
    with _MAINTENANCE:
        while write and _maintenance_active:
            _MAINTENANCE.wait()
        if write:
            _active_writers += 1
    conn = connect()
    try:
        yield conn
        if write:
            conn.commit()
    except Exception:
        if write:
            conn.rollback()
        raise
    finally:
        conn.close()
        if write:
            with _MAINTENANCE:
                _active_writers -= 1
                _MAINTENANCE.notify_all()


def checkpoint(mode: str = "PASSIVE") -> tuple[int, int, int]:
    clean = mode.upper()
    if clean not in {"PASSIVE", "FULL", "RESTART", "TRUNCATE"}:
        raise ValueError("Invalid WAL checkpoint mode")
    conn = connect()
    try:
        row = conn.execute(f"PRAGMA wal_checkpoint({clean})").fetchone()
        return tuple(int(x) for x in row)
    finally:
        conn.close()


@contextmanager
def maintenance() -> Iterator[None]:
    global _maintenance_active
    with _MAINTENANCE:
        _maintenance_active = True
        while _active_writers:
            _MAINTENANCE.wait()
    try:
        yield
    finally:
        with _MAINTENANCE:
            _maintenance_active = False
            _MAINTENANCE.notify_all()


def optimize_and_vacuum() -> dict[str, int | tuple[int, int, int]]:
    path = database_path()
    before = os.path.getsize(path) if os.path.exists(path) else 0
    with maintenance():
        check = checkpoint("TRUNCATE")
        conn = connect()
        try:
            conn.execute("PRAGMA optimize")
            conn.commit()
            conn.execute("VACUUM")
        finally:
            conn.close()
    after = os.path.getsize(path) if os.path.exists(path) else 0
    return {"before_bytes": before, "after_bytes": after, "reclaimed_bytes": max(0, before - after), "checkpoint": check}


def create_database_backup(*, reason: str = "manual backup") -> dict[str, object]:
    with maintenance():
        conn = connect()
        try:
            return create_backup(conn, reason=reason, automatic=False)
        finally:
            conn.close()


def database_storage_report() -> dict[str, object]:
    conn = connect()
    try:
        return storage_report(conn)
    finally:
        conn.close()


def restore_database_backup(source: str) -> dict[str, object]:
    # Checked before anything is replaced: a backup from before 1.0 could not be opened afterwards.
    check_supported(int(validate_backup(source)["schema_version"]))
    path = database_path()
    with maintenance():
        current = connect()
        try:
            create_backup(current, reason="before restore", automatic=True)
        finally:
            current.close()
        result = restore_backup(source, path)
        # The restored file may be an older schema; migrate it again on next connect.
        _MIGRATED.discard(path)
        # A restored database is re-opened and checked before callers resume writes.
        restored = connect(initialize=False)
        try:
            if str(restored.execute("PRAGMA integrity_check").fetchone()[0]).lower() != "ok":
                raise ValueError("Restored database integrity check failed")
        finally:
            restored.close()
    return result
