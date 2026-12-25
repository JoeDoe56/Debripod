from __future__ import annotations

import os
import tempfile
from pathlib import Path

import keyring
from keyring.backend import KeyringBackend
from keyring.errors import PasswordDeleteError


# Test modules import runtime configuration during collection, so isolate the
# database before any of those imports can initialize persistent settings.
_TEST_DATA_DIR = Path(tempfile.mkdtemp(prefix="debripod-pytest-"))
os.environ["DEBRIPOD_DATA_DIR"] = str(_TEST_DATA_DIR)
os.environ["DEBRIPOD_DATABASE"] = str(_TEST_DATA_DIR / "debripod.sqlite3")


class _MemoryKeyring(KeyringBackend):
    """Keeps test secrets in memory, away from the system password store."""

    priority = 1

    def __init__(self) -> None:
        super().__init__()
        self._store: dict[tuple[str, str], str] = {}

    def get_password(self, service, username):
        return self._store.get((service, username))

    def set_password(self, service, username, password):
        self._store[(service, username)] = password

    def delete_password(self, service, username):
        if self._store.pop((service, username), None) is None:
            raise PasswordDeleteError("not found")


keyring.set_keyring(_MemoryKeyring())
# Processes started by a test can't share that store, so they get an empty one.
os.environ["PYTHON_KEYRING_BACKEND"] = "keyring.backends.null.Keyring"
