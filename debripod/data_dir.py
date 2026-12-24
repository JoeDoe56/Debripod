"""Where DebriPod keeps its data.

Everything private (database, backups, logs, caches) lives in a per-user folder,
so the program folder holds nothing but code.
"""
from __future__ import annotations

import os
import sys
from pathlib import Path

PACKAGE_ROOT = Path(__file__).resolve().parent.parent
DATABASE_NAME = "debripod.sqlite3"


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
