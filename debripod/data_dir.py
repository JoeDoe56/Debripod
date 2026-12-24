"""Where DebriPod keeps its data, and the one-time move out of the program folder.

Everything private (database, backups, logs, caches, old settings files) lives in
a per-user folder, so the program folder holds nothing but code. This module only
uses the standard library and must run before anything opens the database.
"""
from __future__ import annotations

import errno
import json
import os
import shutil
import sqlite3
import sys
from contextlib import closing
from pathlib import Path
from typing import Any

PACKAGE_ROOT = Path(__file__).resolve().parent.parent
DATABASE_NAME = "debripod.sqlite3"
_MOVE_RECORD = "moved-from.json"
_PATH_COLUMNS = (
    ("tasks", "task_dir"),
    ("task_files", "local_path"),
    ("database_backup_events", "backup_path"),
    ("legacy_imports", "source_path"),
    ("legacy_imports", "backup_path"),
)


class DataMoveError(RuntimeError):
    """The old data could not be moved; it is still in the program folder."""


def data_dir() -> Path:
    override = os.environ.get("DEBRIPOD_DATA_DIR", "").strip()
    if override:
        return Path(override).expanduser().absolute()
    if sys.platform == "win32":
        base = os.environ.get("APPDATA", "").strip()
        return (Path(base) if base else Path.home() / "AppData" / "Roaming") / "DebriPod"
    if sys.platform == "darwin":
        return Path.home() / "Library" / "Application Support" / "DebriPod"
    base = os.environ.get("XDG_CONFIG_HOME", "").strip()
    return (Path(base) if base else Path.home() / ".config") / "debripod"


def _other_drive(exc: OSError) -> bool:
    return exc.errno == errno.EXDEV or getattr(exc, "winerror", None) == 17


def _free_name(path: Path) -> Path:
    number = 1
    while True:
        candidate = path.with_name(f"{path.stem}.old-{number}{path.suffix}")
        if not os.path.lexists(candidate):
            return candidate
        number += 1


def _move(source: Path, target: Path, moved: list[tuple[Path, Path]]) -> None:
    """Move one entry without overwriting anything, noting each move for undo."""
    is_folder = source.is_dir() and not source.is_symlink()
    if os.path.lexists(target) and not (is_folder and target.is_dir()):
        target = _free_name(target)
    if not os.path.lexists(target):
        try:
            os.rename(source, target)
            moved.append((source, target))
            return
        except OSError as exc:
            if not _other_drive(exc):
                raise
    if is_folder:
        target.mkdir(exist_ok=True)
        for child in sorted(source.iterdir()):
            _move(child, target / child.name, moved)
        source.rmdir()
        return
    partial = target.with_name(target.name + ".partial")
    shutil.copy2(source, partial, follow_symlinks=False)
    if not source.is_symlink() and partial.stat().st_size != source.stat().st_size:
        partial.unlink()
        raise OSError(f"Copy of {source} is incomplete")
    os.replace(partial, target)
    moved.append((source, target))
    source.unlink()


def _undo(moved: list[tuple[Path, Path]]) -> None:
    for source, target in reversed(moved):
        source.parent.mkdir(parents=True, exist_ok=True)
        if os.path.lexists(source):
            # Copied, but the original was never removed.
            target.unlink()
        else:
            shutil.move(str(target), str(source))


def _entries(folder: Path) -> list[Path]:
    """Folder entries with the database last, so an interrupted move can resume."""
    if not folder.is_dir():
        return []
    return sorted(folder.iterdir(), key=lambda p: (p.name == DATABASE_NAME, p.name.startswith(DATABASE_NAME), p.name))


def _check_space(folders: list[Path], target: Path) -> None:
    device = target.stat().st_dev
    needed = 0
    for folder in folders:
        if not folder.is_dir() or folder.stat().st_dev == device:
            continue
        for root, _dirs, files in os.walk(folder):
            needed += sum(os.lstat(os.path.join(root, name)).st_size for name in files)
    if needed and shutil.disk_usage(target).free < needed * 1.02:
        raise DataMoveError(f"{target} needs {needed / 1e9:.1f} GB of free space for DebriPod's data.")


def _settle_database(path: Path) -> None:
    """Fold the write-ahead log into the database, and refuse if it is in use."""
    if not path.is_file():
        return
    try:
        with closing(sqlite3.connect(path, timeout=2)) as conn:
            busy = conn.execute("PRAGMA wal_checkpoint(TRUNCATE)").fetchone()[0]
    except sqlite3.OperationalError as exc:
        raise DataMoveError(f"The database {path} is in use or cannot be opened: {exc}") from exc
    if busy:
        raise DataMoveError(f"The database {path} is in use. Close the running DebriPod and start again.")


def move_program_folder_data(package_root: Path = PACKAGE_ROOT) -> bool:
    """Move data/ and config/ from the program folder. True if anything moved."""
    target = data_dir()
    old_data, old_config = package_root / "data", package_root / "config"
    if target.resolve() == package_root.resolve() or target.resolve().is_relative_to(old_data.resolve()):
        return False
    if not _entries(old_data) and not _entries(old_config):
        return False
    if (target / DATABASE_NAME).exists() and (old_data / DATABASE_NAME).exists():
        print(f"DebriPod uses the database in {target}. An older one is still in {old_data}; it was left alone.")
        return False
    target.mkdir(parents=True, exist_ok=True)
    _check_space([old_data, old_config], target)
    _settle_database(old_data / DATABASE_NAME)
    record = target / _MOVE_RECORD
    had_record = record.exists()
    record.write_text(json.dumps([
        # Resolved, because the legacy import looks up its records by resolved path.
        [str(old_data), str(target.resolve())],
        [str(old_config), str(target.resolve() / "config")],
    ]), encoding="utf-8")
    print(f"Moving DebriPod's data to {target} ...")
    moved: list[tuple[Path, Path]] = []
    try:
        if _entries(old_config):
            (target / "config").mkdir(exist_ok=True)
        for entry in _entries(old_config):
            _move(entry, target / "config" / entry.name, moved)
        for entry in _entries(old_data):
            _move(entry, target / entry.name, moved)
    except OSError as exc:
        _undo(moved)
        if not had_record:
            record.unlink(missing_ok=True)
        raise DataMoveError(
            f"DebriPod's data could not be moved to {target}: {exc}\n"
            f"Nothing was changed. Close any running DebriPod and programs using {old_data}, then start again."
        ) from exc
    for folder in (old_data, old_config):
        try:
            folder.rmdir()
        except OSError:
            pass
    return True


def _new_path(value: str, moves: list[list[str]]) -> str:
    def plain(text: str) -> str:
        text = text.replace("\\", "/")
        return text.lower() if os.name == "nt" else text

    for old, new in moves:
        rest = value[len(old):]
        if plain(value[:len(old)]) == plain(old) and (not rest or rest[0] in "/\\"):
            return new + rest
    return value


def _new_paths_in(value: Any, moves: list[list[str]]) -> Any:
    if isinstance(value, str):
        return _new_path(value, moves)
    if isinstance(value, list):
        return [_new_paths_in(item, moves) for item in value]
    if isinstance(value, dict):
        return {_new_path(key, moves): _new_paths_in(item, moves) for key, item in value.items()}
    return value


def update_moved_paths() -> int:
    """Point saved paths at the new folder after a move. Safe to repeat."""
    record = data_dir() / _MOVE_RECORD
    if not record.is_file():
        return 0
    moves = json.loads(record.read_text(encoding="utf-8"))
    override = os.environ.get("DEBRIPOD_DATABASE")
    path = Path(override).expanduser() if override else data_dir() / DATABASE_NAME
    changed = 0
    if path.is_file():
        with closing(sqlite3.connect(path, timeout=30)) as conn, conn:
            for table, column in (*_PATH_COLUMNS, ("tasks", "state_json")):
                if column not in {row[1] for row in conn.execute(f'PRAGMA table_info("{table}")')}:
                    continue
                for rowid, value in conn.execute(f'SELECT rowid,"{column}" FROM "{table}"').fetchall():
                    if not isinstance(value, str) or not value:
                        continue
                    if column == "state_json":
                        try:
                            state = json.loads(value)
                        except ValueError:
                            continue
                        updated = _new_paths_in(state, moves)
                        if updated == state:
                            continue
                        new_value = json.dumps(updated, separators=(",", ":"), ensure_ascii=False)
                    else:
                        new_value = _new_path(value, moves)
                        if new_value == value:
                            continue
                    conn.execute(f'UPDATE OR REPLACE "{table}" SET "{column}"=? WHERE rowid=?', (new_value, rowid))
                    changed += 1
    record.unlink()
    return changed


def prepare_data_dir() -> None:
    """Run at program start, before any module that opens the database."""
    move_program_folder_data()
    update_moved_paths()
