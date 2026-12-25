from __future__ import annotations

import os
import shutil
import subprocess
import sys
from typing import Any

from .secrets import get_secret, saved_status, set_secret
from .storage import settings as settings_repository



STARTUP_CONFIG_KEYS = {"PORT", "USERS", "ENABLE_MCP", "MCP_TOKEN", "SETUP_COMPLETE"}
REMOTE_TORRENT_SOURCE_IDS = ("knaben", "bitsearch", "magnetz", "torlock", "bt4g", "torrentclaw", "torapi")

DEFAULT_UI_SETTINGS: dict[str, Any] = {
    "visualizer": True, "visualizerMaxBrightnessPct": 60, "visualizerFpsLock": 30, "visualizerRotationsPerTrack": 3,
    "visualizerFrequencyResponse": {"brightness": 1.0, "opacity": 0.0, "saturation": 0.15, "contrast": 0.10},
    "visualizerEnergyResponse": {"brightness": 0.12, "opacity": 0.0, "saturation": 0.05, "contrast": 0.05},
    "visualizerBeatResponse": {"brightness": 0.10, "opacity": 0.0, "saturation": 0.0, "contrast": 0.05},
    "videoAmbient": {"enabled": True, "sampleFps": 8, "brightness": 1.0, "saturation": 1.0, "audioEnergyBrightness": 0.12, "smoothing": 0.82},
    "textModes": {"wheelLabels": "transparent", "pathPill": "transparent", "infoPill": "transparent", "rows": "transparent", "selectedRow": "white"},
    "textTransparency": 0.4,
    "animationFps": {"selectedRow": 60, "wheelTilt": 60, "libraryList": 60, "infoPill": 60, "pathPill": 60, "rowInsertion": 60},
    "performanceOverlayText": False,
    "liquidGlassElements": {
        "libraryList": {"material": -0.20},
        "wheel": {"material": -0.20},
        "pathPill": {"material": -0.20},
        "infoPill": {"material": -0.20},
        "selectedRow": {"material": -0.50},
    },
    "glassRenderScale": 1.5, "glassRenderScaleVersion": 1, "glassFrostSamples": 8, "glassIdleFps": 30, "glassInteractionFps": 60,
    "centerBounceAmount": 0.075, "centerBounceDuration": 240.0, "centerBounceOvershoot": 0.9,
    "wheelClickTiltAmount": 0.5, "wheelTiltRampDuration": 90.0, "wheelTiltReleaseDuration": 360.0,
}

DEFAULT_UI_APP_SETTINGS: dict[str, Any] = {
    "UI_VISUALIZER": True, "UI_VISUALIZER_MAX_BRIGHTNESS_PCT": 60, "UI_VISUALIZER_FPS_LOCK": 30, "UI_VISUALIZER_ROTATIONS_PER_TRACK": 3,
    "UI_VISUALIZER_FREQUENCY_RESPONSE": DEFAULT_UI_SETTINGS["visualizerFrequencyResponse"], "UI_VISUALIZER_ENERGY_RESPONSE": DEFAULT_UI_SETTINGS["visualizerEnergyResponse"], "UI_VISUALIZER_BEAT_RESPONSE": DEFAULT_UI_SETTINGS["visualizerBeatResponse"], "UI_VIDEO_AMBIENT": DEFAULT_UI_SETTINGS["videoAmbient"],
    "UI_TEXT_WHEEL_LABELS": "transparent", "UI_TEXT_PATH_PILL": "transparent", "UI_TEXT_INFO_PILL": "transparent", "UI_TEXT_ROWS": "transparent", "UI_TEXT_SELECTED_ROW": "white", "UI_TEXT_TRANSPARENCY": 0.4,
    "UI_ANIMATION_SELECTED_ROW_FPS": 60, "UI_ANIMATION_WHEEL_TILT_FPS": 60, "UI_ANIMATION_LIBRARY_LIST_FPS": 60, "UI_ANIMATION_INFO_PILL_FPS": 60, "UI_ANIMATION_PATH_PILL_FPS": 60, "UI_ANIMATION_ROW_INSERTION_FPS": 60,
    "UI_PERFORMANCE_OVERLAY_BUTTON": True, "UI_PERFORMANCE_OVERLAY_TEXT": False,
    "UI_GLASS_LIBRARY_LIST": DEFAULT_UI_SETTINGS["liquidGlassElements"]["libraryList"], "UI_GLASS_WHEEL": DEFAULT_UI_SETTINGS["liquidGlassElements"]["wheel"], "UI_GLASS_PATH_PILL": DEFAULT_UI_SETTINGS["liquidGlassElements"]["pathPill"], "UI_GLASS_INFO_PILL": DEFAULT_UI_SETTINGS["liquidGlassElements"]["infoPill"], "UI_GLASS_SELECTED_ROW": DEFAULT_UI_SETTINGS["liquidGlassElements"]["selectedRow"],
    "UI_GLASS_RENDER_SCALE": 1.0, "UI_GLASS_FROST_SAMPLES": 8, "UI_GLASS_IDLE_FPS": 30, "UI_GLASS_INTERACTION_FPS": 60,
    "UI_CENTER_BOUNCE_AMOUNT": 0.075, "UI_CENTER_BOUNCE_DURATION": 240.0, "UI_CENTER_BOUNCE_OVERSHOOT": 0.9, "UI_WHEEL_CLICK_TILT_AMOUNT": 0.5, "UI_WHEEL_TILT_RAMP_DURATION": 90.0, "UI_WHEEL_TILT_RELEASE_DURATION": 360.0, "UI_INFO_PILL_DARK_MULTIPLIER": 1.0, "UI_INFO_PILL_LIGHT_MULTIPLIER": 1.0,
}

DEFAULT_APP_SETTINGS: dict[str, Any] = {'APP_NAME': 'DebriPod',
 'WHEEL_ROTATION_MAX_DEGREES': 15,
 'MAX_FILES_PER_TORRENT': 50,
 'MAX_TORRENT_WAIT_SECONDS': 1800,
 'POLL_INTERVAL_SECONDS': 4,
 'REQUEST_TIMEOUT_SECONDS': 25,
 'STREAM_PROXY_ALLOWED_HOST_SUFFIXES': ['real-debrid.com',
                                        'download.real-debrid.com',
                                        'youtube.com',
                                        'googlevideo.com',
                                        'ytimg.com'],
 'SEARCH_STREAM_ROOT_ID': '__search_stream__',
 'SEARCH_STREAM_SESSION_TTL_SECONDS': 21600,
 'SEARCH_HISTORY_MAX_ITEMS': 50,
 'SEARCH_DISK_CACHE_TTL_SECONDS': 604800,
 'TASKS_POLL_MS': 1200,
 'MCP_YOUTUBE_SEARCH_LIMIT': 50,
 'MCP_SOULSEEK_SEARCH_LIMIT': 50,
 'MCP_TORRENT_SEARCH_LIMIT': 50,
 'TORRENT_SEARCH_ENABLED_SOURCES': ['knaben',
                                    'bitsearch',
                                    'magnetz',
                                    'torlock',
                                    'bt4g',
                                    'torrentclaw',
                                    'torapi'],
 'TORRENT_SEARCH_MAX_RESULTS': 200,
 'TORRENT_SEARCH_MAX_CONCURRENT': 7,
 'TORRENT_SEARCH_REQUEST_TIMEOUT_SECONDS': 20,
 'YTDLP_SEARCH_MAX_CONCURRENT': 4,
 'YTDLP_CMD': 'yt-dlp',
 'YOUTUBE_DOWNLOAD_DIR': '',
 'YOUTUBE_STREAM_CACHE_SUBDIR': 'youtube_streams',
 'YOUTUBE_WEB_BASE': 'https://www.youtube.com',
 'YOUTUBE_SEARCH_LIMIT': 200,
 'YOUTUBE_CHANNEL_BROWSE_LIMIT': 0,
 'YOUTUBE_REQUEST_HEADERS': {'Accept-Language': 'en-US,en;q=0.9',
                             'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like '
                                           'Gecko) Chrome/122.0 Safari/537.36'},
 'FFMPEG_PATH': 'ffmpeg',
 'FFPROBE_PATH': 'ffprobe',
 'PRELOAD_NEXT_FOR_GAPLESS': True,
 'ENABLE_GAPLESS_PLAYBACK': False,
 'HLS_DATA_SAVING': True,
 'REAL_DEBRID_API_KEY': '',
 'RD_BASE': 'https://api.real-debrid.com/rest/1.0',
 'DEBRID_PROVIDER': '',
 'ALLDEBRID_API_KEY': '',
 'ALLDEBRID_BASE': 'https://api.alldebrid.com',
 'PREMIUMIZE_API_KEY': '',
 'PREMIUMIZE_BASE': 'https://www.premiumize.me',
 'TORBOX_API_KEY': '',
 'TORBOX_BASE': 'https://api.torbox.app',
 'DOWNLOAD_DIR': '',
 'SOULSEEK_USERNAME': '',
 'SOULSEEK_PASSWORD': '',
 'SOULSEEK_DOWNLOAD_DIR': '',
 'SOULSEEK_LISTENING_PORT': 61000,
 'SOULSEEK_OBFUSCATED_PORT': 0,
 'SOULSEEK_SEARCH_TIMEOUT_SEC': 8,
 'SOULSEEK_SEARCH_MAX_RESULTS': 5000,
 'SOULSEEK_SEARCH_IDLE_STOP_SEC': 2.5,
 'SOULSEEK_SEARCH_HARD_MAX_SEC': 60,
 'AIOSLSK_LOGGING_ENABLED': False,
 'LASTFM_SESSION_KEY': '',
 'LASTFM_USERNAME': '',
 'LASTFM_SESSION_UPDATED': 0,
 'LASTFM_SIGNER_URL': '',
 'LASTFM_API_ROOT': 'https://ws.audioscrobbler.com/2.0/',
 'LASTFM_REQUEST_TIMEOUT_SECONDS': 12,
 'LIBRARY_FOLDERS': [],
 'USER_ALLOWED_FOLDERS': [],
 'SETUP_WIZARD_COMPLETE': False,
 'SETUP_SKIPPED_SERVICES': {}}

APP_SETTING_KEYS = set(DEFAULT_APP_SETTINGS)
SECRET_SETTING_KEYS = {
    "REAL_DEBRID_API_KEY",
    "ALLDEBRID_API_KEY",
    "PREMIUMIZE_API_KEY",
    "TORBOX_API_KEY",
    "SOULSEEK_USERNAME",
    "SOULSEEK_PASSWORD",
    "LASTFM_SESSION_KEY",
}

# Settings are deliberately classified at the boundary.  Device values never
# enter SQLite; server values are shared machine configuration controlled by
# the owner; all other known application settings are per-user.
SERVER_SETTING_KEYS = frozenset({
    "RD_BASE", "ALLDEBRID_BASE", "PREMIUMIZE_BASE", "TORBOX_BASE",
    "YOUTUBE_WEB_BASE", "LASTFM_API_ROOT", "LASTFM_SIGNER_URL",
    "FFMPEG_PATH", "FFPROBE_PATH", "YTDLP_CMD", "USER_ALLOWED_FOLDERS",
})
DEVICE_SETTING_KEYS = frozenset(DEFAULT_UI_APP_SETTINGS)
USER_SETTING_KEYS = frozenset(APP_SETTING_KEYS.difference(SERVER_SETTING_KEYS))
SETTING_DESCRIPTORS: dict[str, dict[str, str]] = {
    **{key: {"scope": "server"} for key in SERVER_SETTING_KEYS},
    **{key: {"scope": "user"} for key in USER_SETTING_KEYS},
    **{key: {"scope": "device"} for key in DEVICE_SETTING_KEYS},
    "PORT": {"scope": "server"},
    "ENABLE_MCP": {"scope": "server"},
    "MCP_TOKEN": {"scope": "server"},
}


def default_app_settings(user_id: str | None = None, defaults_overrides: dict[str, Any] | None = None) -> dict[str, Any]:
    out = dict(DEFAULT_APP_SETTINGS)
    for key, value in (defaults_overrides or {}).items():
        key_upper = str(key).upper()
        if key_upper in APP_SETTING_KEYS and key_upper not in SECRET_SETTING_KEYS:
            out[key_upper] = _coerce_setting(key_upper, value)
    if str(user_id or "").strip():
        out["LIBRARY_FOLDERS"] = []
    return out


def load_server_settings(defaults_overrides: dict[str, Any] | None = None) -> dict[str, Any]:
    """Load machine-scoped settings without inheriting legacy user values."""
    out = {
        key: _coerce_setting(key, DEFAULT_APP_SETTINGS[key])
        for key in SERVER_SETTING_KEYS
    }
    for key, value in (defaults_overrides or {}).items():
        key_upper = str(key).upper()
        if key_upper in SERVER_SETTING_KEYS:
            out[key_upper] = _coerce_setting(key_upper, value)
    for key, value in settings_repository.load("").items():
        key_upper = str(key).upper()
        if key_upper in SERVER_SETTING_KEYS:
            out[key_upper] = _coerce_setting(key_upper, value)
    return out


def save_server_settings(
    updates: dict[str, Any],
    defaults_overrides: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Persist only the server-scoped subset in the shared SQLite row set."""
    raw = settings_repository.load("")
    for key, value in (updates or {}).items():
        key_upper = str(key).upper()
        if key_upper in SERVER_SETTING_KEYS:
            raw[key_upper] = _coerce_setting(key_upper, value)
    settings_repository.save(raw, "")
    return load_server_settings(defaults_overrides)


def settings_fingerprint(user_id: str | None = None) -> tuple[int, int]:
    return settings_repository.fingerprint(str(user_id or ""))


def _coerce_setting(key: str, value: Any) -> Any:
    default = DEFAULT_APP_SETTINGS.get(key)
    if key.startswith("UI_TEXT_") and key != "UI_TEXT_TRANSPARENCY":
        clean = str(value or "").strip().lower()
        if clean in {"black", "contrast", "engraved"}:
            return "white"
        return clean if clean in {"white", "transparent"} else str(default or "transparent")
    if key == "DEBRID_PROVIDER":
        clean = str(value or "").strip().lower()
        return clean if clean in {"", "real_debrid", "alldebrid", "premiumize", "torbox"} else ""
    if key in {"SOULSEEK_LISTENING_PORT", "SOULSEEK_OBFUSCATED_PORT"}:
        try:
            return max(0, min(65535, int(value)))
        except Exception:
            return int(default or 0)
    if key in {"SOULSEEK_SEARCH_TIMEOUT_SEC", "SOULSEEK_SEARCH_HARD_MAX_SEC"}:
        try:
            return max(1, int(float(value)))
        except Exception:
            return int(default or 1)
    if key in {"YOUTUBE_SEARCH_LIMIT", "SOULSEEK_SEARCH_MAX_RESULTS", "TORRENT_SEARCH_MAX_RESULTS",
               "MCP_YOUTUBE_SEARCH_LIMIT", "MCP_SOULSEEK_SEARCH_LIMIT", "MCP_TORRENT_SEARCH_LIMIT"}:
        # 0 means no limit.
        try:
            return max(0, int(value))
        except Exception:
            return int(default or 0)
    if key == "SOULSEEK_SEARCH_IDLE_STOP_SEC":
        try:
            return max(0.1, float(value))
        except Exception:
            return float(default or 0.1)
    if key == "LIBRARY_FOLDERS":
        out = []
        if isinstance(value, list):
            for item in value:
                if isinstance(item, dict):
                    path = str(item.get("path") or "").strip()
                    if path:
                        out.append({"path": path, "mode": "meta"})
        return out
    if key == "TORRENT_SEARCH_ENABLED_SOURCES":
        values = value if isinstance(value, list) else (str(value or "").split(",") if isinstance(value, str) else [])
        normalized = (str(item).strip().casefold() for item in values)
        return list(dict.fromkeys(item for item in normalized if item in REMOTE_TORRENT_SOURCE_IDS))
    if isinstance(default, bool):
        return bool(value)
    if isinstance(default, int) and not isinstance(default, bool):
        try:
            return int(value)
        except Exception:
            return default
    if isinstance(default, float):
        try:
            return float(value)
        except Exception:
            return default
    if isinstance(default, dict):
        return value if isinstance(value, dict) else dict(default)
    if isinstance(default, list):
        if isinstance(value, list):
            return [str(x).strip() for x in value if str(x).strip()]
        if isinstance(value, str):
            return [x.strip() for x in value.split(",") if x.strip()]
        return list(default)
    return "" if value is None else str(value)


def normalize_settings(data: dict[str, Any], user_id: str | None = None, defaults_overrides: dict[str, Any] | None = None) -> dict[str, Any]:
    out = default_app_settings(user_id, defaults_overrides=defaults_overrides)
    for key, value in (data or {}).items():
        key_upper = str(key).upper()
        if key_upper in APP_SETTING_KEYS:
            out[key_upper] = _coerce_setting(key_upper, value)
    return out


def _persistable_settings(data: dict[str, Any]) -> dict[str, Any]:
    return {
        key: value for key, value in data.items()
        if key in USER_SETTING_KEYS
        and key not in SECRET_SETTING_KEYS
    }


def _secret_service(key: str, values: dict[str, Any]) -> str:
    if key in {"REAL_DEBRID_API_KEY", "ALLDEBRID_API_KEY", "PREMIUMIZE_API_KEY", "TORBOX_API_KEY"}:
        provider = key.removesuffix("_API_KEY").lower()
        return f"DEBRID_TOKEN:{provider}"
    return key


def _load_saved_secrets(values: dict[str, Any], user_id: str | None) -> None:
    user_id = str(user_id or "global")
    status = saved_status(user_id)
    for key in SECRET_SETTING_KEYS:
        service = _secret_service(key, values)
        values[key] = get_secret(user_id, service) if bool((status.get(service) or {}).get("saved")) else ""


def _save_secret_updates(updates: dict[str, Any], current: dict[str, Any], user_id: str | None) -> None:
    user_id = str(user_id or "global")
    for key, value in updates.items():
        key_upper = str(key).upper()
        if key_upper not in SECRET_SETTING_KEYS or value == "***":
            continue
        clean = _coerce_setting(key_upper, value)
        set_secret(user_id, _secret_service(key_upper, current), str(clean), provider_identity=str(current.get("DEBRID_PROVIDER") or ""))
        current[key_upper] = clean


def ensure_app_settings(
    startup_config: dict[str, Any] | None = None,
    user_id: str | None = None,
    defaults_overrides: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Load settings for a stable user ID."""
    scope = str(user_id or "").strip()
    raw = settings_repository.load(scope)
    changed = not bool(raw)
    merged = dict(raw)
    if not scope:
        for key, value in (startup_config or {}).items():
            key_upper = str(key).upper()
            if key_upper in APP_SETTING_KEYS and key_upper not in merged:
                merged[key_upper] = value
                changed = True
    normalized = normalize_settings(merged, user_id=scope, defaults_overrides=defaults_overrides)
    legacy_secrets = {key: normalized.get(key) for key in SECRET_SETTING_KEYS if normalized.get(key)}
    if legacy_secrets:
        _save_secret_updates(legacy_secrets, normalized, scope)
    if not str(normalized.get("DEBRID_PROVIDER") or "").strip():
        if str(normalized.get("REAL_DEBRID_API_KEY") or "").strip():
            normalized["DEBRID_PROVIDER"] = "real_debrid"
            changed = True
    if scope:
        normalized.update(load_server_settings(defaults_overrides))
    persisted = _persistable_settings(normalized) if scope else {
        key: value for key, value in normalized.items()
        if key not in SECRET_SETTING_KEYS and key not in DEVICE_SETTING_KEYS
    }
    if not scope:
        # config.save_config keeps these two in the same rows. Dropping them here switched MCP off on the next read.
        persisted.update({key: raw[key] for key in ("ENABLE_MCP", "SETUP_COMPLETE") if key in raw})
    if changed or persisted != raw:
        settings_repository.save(persisted, scope)
    _load_saved_secrets(normalized, scope)
    return normalized


def save_app_settings(
    updates: dict[str, Any],
    user_id: str | None = None,
    defaults_overrides: dict[str, Any] | None = None,
) -> dict[str, Any]:
    scope = str(user_id or "").strip()
    current = ensure_app_settings(user_id=scope, defaults_overrides=defaults_overrides)
    _save_secret_updates(updates, current, scope)
    for key, value in (updates or {}).items():
        key_upper = str(key).upper()
        if key_upper in USER_SETTING_KEYS and key_upper not in SECRET_SETTING_KEYS:
            current[key_upper] = _coerce_setting(key_upper, value)
    current = normalize_settings(current, user_id=scope, defaults_overrides=defaults_overrides)
    settings_repository.save(_persistable_settings(current), scope)
    _load_saved_secrets(current, scope)
    return current


def masked_settings(data: dict[str, Any]) -> dict[str, Any]:
    out = normalize_settings(data)
    for key in SECRET_SETTING_KEYS:
        if out.get(key):
            out[key] = ""
            out[f"{key}_SAVED"] = True
    return out


def executable_status(name_or_path: str) -> dict[str, Any]:
    raw = str(name_or_path or "").strip()
    found = ""
    if raw:
        found = raw if os.path.isfile(raw) else (shutil.which(raw) or "")
    install_hint = ""
    if sys.platform == "darwin":
        install_hint = "Install with Homebrew or MacPorts, then keep this as a command on PATH."
    elif sys.platform.startswith("linux"):
        install_hint = "Install with your distro package manager, then keep this as a command on PATH."
    elif sys.platform.startswith("win"):
        install_hint = "Pick ffmpeg.exe/ffprobe.exe or keep a command name if it is on PATH."
    return {
        "configured": raw,
        "found": found,
        "ok": bool(found),
        "platform": sys.platform,
        "install_hint": install_hint,
    }


def _pick_macos_path(kind: str) -> str:
    """Open the macOS dialog in its own process: Tk only works on the main thread there."""
    if kind == "file":
        choose = 'choose file with prompt "Choose path" with invisibles'
    else:
        choose = 'choose folder with prompt "Choose folder"'
    result = subprocess.run(
        ["/usr/bin/osascript", "-e", "try", "-e", "activate", "-e", "end try", "-e", f"POSIX path of ({choose})"],
        stdin=subprocess.DEVNULL,
        capture_output=True,
        encoding="utf-8",
        errors="surrogateescape",
    )
    if result.returncode != 0:
        # -128 is AppleScript's "User canceled", whatever the system language.
        if "(-128)" in result.stderr:
            return ""
        raise RuntimeError("The macOS picker could not be opened.")
    path = result.stdout.removesuffix("\n")
    return os.path.abspath(path) if path else ""


def pick_system_path(kind: str = "directory") -> str:
    kind = (kind or "directory").strip().lower()
    if sys.platform == "darwin":
        return _pick_macos_path(kind)
    try:
        import tkinter as tk
        from tkinter import filedialog
    except Exception as exc:
        raise RuntimeError("System picker is not available because Tkinter is not installed.") from exc

    root = tk.Tk()
    root.withdraw()
    try:
        root.attributes("-topmost", True)
    except Exception:
        pass
    try:
        if kind == "file":
            filetypes = []
            if sys.platform.startswith("win"):
                filetypes = [("Executable files", "*.exe"), ("All files", "*.*")]
            path = filedialog.askopenfilename(title="Choose path", filetypes=filetypes)
        else:
            path = filedialog.askdirectory(title="Choose folder", mustexist=True)
    finally:
        try:
            root.destroy()
        except Exception:
            pass
    return os.path.abspath(path) if path else ""
