import tomllib
from pathlib import Path

from debripod import version


def test_release_number_matches_pyproject():
    pyproject = Path(__file__).resolve().parents[1] / "pyproject.toml"
    assert version.APP_VERSION == tomllib.loads(pyproject.read_text(encoding="utf-8"))["project"]["version"]


def test_commit_shown_when_version_floor_is_missing(monkeypatch):
    monkeypatch.setattr(version, "_git_version_info", lambda: None)
    monkeypatch.setattr(version, "_generated_version_info", lambda: None)
    monkeypatch.setattr(version, "_git_commit_ids", lambda: ("a" * 40, "aaaaaaa"))
    version.app_version_info.cache_clear()
    try:
        info = version.app_version_info()
        assert info["short_commit"] == "aaaaaaa"
        assert info["display_version"] == f"v{version.APP_VERSION}"
    finally:
        version.app_version_info.cache_clear()
