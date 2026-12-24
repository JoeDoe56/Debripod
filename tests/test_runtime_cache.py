from __future__ import annotations

import os
import tempfile
import unittest
from pathlib import Path

from debripod.data_dir import PACKAGE_ROOT, data_dir
from debripod.paths import cache_dir


class RuntimeCacheTests(unittest.TestCase):
    def test_cache_is_in_the_data_folder_outside_the_program(self) -> None:
        configured_download = os.path.abspath(os.path.join(tempfile.gettempdir(), "media-downloads"))
        resolved = os.path.abspath(cache_dir())
        self.assertFalse(os.path.commonpath([configured_download, resolved]) == configured_download)
        self.assertEqual(Path(resolved), data_dir() / "runtime_cache")
        self.assertFalse(Path(resolved).is_relative_to(PACKAGE_ROOT))


if __name__ == "__main__":
    unittest.main()
