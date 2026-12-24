from __future__ import annotations

import os

from .data_dir import data_dir

RUNTIME_CACHE_SUBDIRS = (
    "search",
    "debrid",
    "ytdlp",
    "hls",
    "thumbnails",
    "palettes",
    "visualizer_art",
    "incoming",
)


def cache_dir() -> str:
    return str(data_dir() / "runtime_cache")


def art_cache_dir() -> str:
    return os.path.join(cache_dir(), "thumbnails")


def visualizer_art_cache_dir() -> str:
    """Rebuildable artwork fields used by the visualizer, never database data."""
    return os.path.join(cache_dir(), "visualizer_art")


def ensure_runtime_cache_dirs() -> None:
    os.makedirs(cache_dir(), exist_ok=True)
    for name in RUNTIME_CACHE_SUBDIRS:
        os.makedirs(os.path.join(cache_dir(), name), exist_ok=True)
