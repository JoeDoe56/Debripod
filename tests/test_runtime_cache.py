from __future__ import annotations

import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from debripod.data_dir import PACKAGE_ROOT, data_dir
from debripod.paths import cache_dir, migrate_legacy_runtime_caches
from debripod.storage.database import initialize_database


class RuntimeCacheTests(unittest.TestCase):
    def test_cache_is_in_the_data_folder_outside_the_program(self) -> None:
        configured_download = os.path.abspath(os.path.join(tempfile.gettempdir(), "media-downloads"))
        resolved = os.path.abspath(cache_dir())
        self.assertFalse(os.path.commonpath([configured_download, resolved]) == configured_download)
        self.assertEqual(Path(resolved), data_dir() / "runtime_cache")
        self.assertFalse(Path(resolved).is_relative_to(PACKAGE_ROOT))

    def test_unreadable_legacy_folder_is_skipped(self) -> None:
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp) / "downloads"
            legacy = root / "_debripod_cache"
            legacy.mkdir(parents=True)
            destination = Path(temp) / "central"
            db_path = str(Path(temp) / "state.sqlite3")
            real_scandir = os.scandir
            def scandir(path):
                if os.fspath(path) == str(legacy):
                    raise PermissionError("blocked")
                return real_scandir(path)
            with patch.dict(os.environ, {"DEBRIPOD_DATABASE": db_path}), \
                 patch("debripod.paths.cache_dir", return_value=str(destination)), \
                 patch("debripod.paths.os.scandir", side_effect=scandir):
                initialize_database()
                result = migrate_legacy_runtime_caches([str(root)])
            self.assertEqual(result, {"moved": 0, "failed": 0})
            self.assertTrue(legacy.is_dir())

    def test_failed_legacy_move_keeps_nonempty_directory(self) -> None:
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp) / "downloads"
            source = root / "_debripod_cache" / "search" / "cached.json"
            destination = Path(temp) / "central"
            source.parent.mkdir(parents=True)
            source.write_text("payload", encoding="utf-8")
            db_path = str(Path(temp) / "state.sqlite3")
            with patch.dict(os.environ, {"DEBRIPOD_DATABASE": db_path}), \
                 patch("debripod.paths.cache_dir", return_value=str(destination)), \
                 patch("debripod.paths.shutil.move", side_effect=OSError("blocked")):
                initialize_database()
                result = migrate_legacy_runtime_caches([str(root)])
            self.assertEqual(result["failed"], 1)
            self.assertTrue(source.exists())
            self.assertTrue(source.parent.exists())
            self.assertTrue(source.parent.parent.exists())


if __name__ == "__main__":
    unittest.main()
