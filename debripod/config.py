from __future__ import annotations

import os
import secrets
from pathlib import Path
from typing import Any, MutableMapping

from .settings import APP_SETTING_KEYS, DEFAULT_APP_SETTINGS, SECRET_SETTING_KEYS, STARTUP_CONFIG_KEYS, ensure_app_settings
from .secrets import get_secret, set_secret
from .storage.database import database_path
from .storage import settings as settings_repository
from .data_dir import PACKAGE_ROOT
from .storage.users import list_users

DEFAULT_CONFIG: dict[str, Any] = {
    "PORT": 8083,
    "USERS": [],
    "ENABLE_MCP": False,
    "MCP_TOKEN": "",
    "SETUP_COMPLETE": False,
    **DEFAULT_APP_SETTINGS,
}

CONFIG_KEYS = {"PORT", "USERS", "ENABLE_MCP", "MCP_TOKEN", "SETUP_COMPLETE"} | APP_SETTING_KEYS



def load_default_app_config_overrides() -> dict[str, Any]:
    data = settings_repository.load("__defaults__")
    out: dict[str, Any] = {}
    for key, value in data.items():
        key_upper = str(key).upper()
        if key_upper in APP_SETTING_KEYS and key_upper not in SECRET_SETTING_KEYS:
            out[key_upper] = value
    return out


def save_default_app_config_overrides(data: dict[str, Any], path: str | os.PathLike[str] | None = None) -> Path:
    clean: dict[str, Any] = {}
    for key, value in (data or {}).items():
        key_upper = str(key).upper()
        if key_upper in APP_SETTING_KEYS and key_upper not in SECRET_SETTING_KEYS:
            clean[key_upper] = value
    settings_repository.save(clean, "__defaults__")
    return Path(database_path())


def _coerce_path(value: str) -> str:
    if not str(value or "").strip():
        return ""
    value = os.path.expandvars(os.path.expanduser(str(value)))
    path = Path(value)
    if not path.is_absolute() and value not in {"ffmpeg", "ffprobe", "yt-dlp"}:
        path = PACKAGE_ROOT / path
    return str(path)


def _coerce_library_folders(value: Any) -> list[dict[str, str]]:
    if value is None:
        return []
    if not isinstance(value, list):
        raise TypeError("LIBRARY_FOLDERS must be a list")
    out: list[dict[str, str]] = []
    for item in value:
        if isinstance(item, dict):
            path = _coerce_path(str(item.get("path", "")))
            if path:
                out.append({"path": path, "mode": "meta"})
    return out


def load_config() -> dict[str, Any]:
    stored = settings_repository.load("")
    data = {key: stored[key] for key in STARTUP_CONFIG_KEYS if key in stored}
    users = list_users()
    data["USERS"] = [{"username": u["username"], "id": u["user_id"], "role": u.get("role", "user")} for u in users]
    data["SETUP_COMPLETE"] = bool(users)
    data["MCP_TOKEN"] = get_secret("global", "MCP_TOKEN")
    return data




def save_config(data: dict[str, Any]) -> Path:
    current = settings_repository.load("")
    for key in ("ENABLE_MCP", "SETUP_COMPLETE"):
        if key in data:
            current[key] = data[key]
    settings_repository.save(current, "")
    if "MCP_TOKEN" in data:
        set_secret("global", "MCP_TOKEN", str(data.get("MCP_TOKEN") or ""))
    return Path(database_path())


def ensure_startup_security_config() -> dict[str, Any]:
    data = load_config()
    canonical_users = list_users()
    data["USERS"] = [{"username": user["username"], "id": user["user_id"], "role": user.get("role", "user")} for user in canonical_users]
    ensure_app_settings(data, defaults_overrides=load_default_app_config_overrides())
    changed = False
    for key in list(data.keys()):
        key_upper = str(key).upper()
        if key_upper not in STARTUP_CONFIG_KEYS and not str(key).startswith("_"):
            data.pop(key, None)
            changed = True
    if "USERS" not in data or not isinstance(data.get("USERS"), list):
        data["USERS"] = []
        changed = True
    if "ENABLE_MCP" not in data:
        data["ENABLE_MCP"] = False
        changed = True
    if bool(data.get("ENABLE_MCP")) and not str(data.get("MCP_TOKEN") or "").strip():
        data["MCP_TOKEN"] = secrets.token_urlsafe(48)
        changed = True
    elif "MCP_TOKEN" not in data:
        data["MCP_TOKEN"] = ""
        changed = True
    setup_complete = bool(canonical_users)
    if data.get("SETUP_COMPLETE") != setup_complete:
        data["SETUP_COMPLETE"] = setup_complete
        changed = True
    if changed:
        save_config(data)
    return data


def _coerce_config_value(key_upper: str, value: Any) -> Any:
    if key_upper == "LIBRARY_FOLDERS":
        return _coerce_library_folders(value)
    if key_upper.endswith("_DIR") or key_upper.endswith("_PATH") or key_upper == "DOWNLOAD_DIR":
        return _coerce_path(str(value))
    return value


def apply_config_to_module(module_globals: MutableMapping[str, Any]) -> dict[str, Any]:
    startup_config = load_config()
    default_overrides = load_default_app_config_overrides()
    app_settings = ensure_app_settings(startup_config, defaults_overrides=default_overrides)
    config = dict(DEFAULT_CONFIG)
    config.update(default_overrides)
    config.update(app_settings)
    for key in ("PORT", "USERS", "ENABLE_MCP", "MCP_TOKEN", "SETUP_COMPLETE"):
        if key in startup_config:
            config[key] = startup_config[key]
    config["PORT"] = 8083
    port_env = os.environ.get("DEBRIPOD_PORT")
    if port_env:
        try:
            config["PORT"] = int(port_env)
        except ValueError as exc:
            raise ValueError("DEBRIPOD_PORT must be an integer") from exc
    applied: dict[str, Any] = {}

    for key, value in config.items():
        key_upper = str(key).upper()
        if key_upper not in CONFIG_KEYS:
            continue
        value = _coerce_config_value(key_upper, value)
        module_globals[key_upper] = value
        applied[key_upper] = value

    return applied


