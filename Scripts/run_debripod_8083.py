from __future__ import annotations

import sys
from pathlib import Path


ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

from debripod.data_dir import data_dir  # noqa: E402

LOG_DIR = data_dir() / "logs"
LOG_DIR.mkdir(parents=True, exist_ok=True)

sys.stdout = (LOG_DIR / "server-8083.out.log").open("a", encoding="utf-8", buffering=1)
sys.stderr = (LOG_DIR / "server-8083.err.log").open("a", encoding="utf-8", buffering=1)

from debripod.app import main  # noqa: E402


main()
