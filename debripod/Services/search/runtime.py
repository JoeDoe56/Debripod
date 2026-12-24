from __future__ import annotations

from dataclasses import dataclass
from typing import Any

from .pipeline import SearchPipeline


@dataclass(slots=True)
class SearchRuntime:
    pipeline: SearchPipeline
    library_provider: Any
    soulseek_provider: Any
    torrent_provider: Any
    ytdlp_provider: Any
    torrent_accumulator_factory: Any
    torrent_adapters: dict[str, Any]


def build_search_runtime(
    *,
    pipeline: SearchPipeline,
    library_provider: Any,
    soulseek_provider: Any,
    torrent_provider: Any,
    ytdlp_provider: Any,
    torrent_adapters: dict[str, Any],
) -> SearchRuntime:
    return SearchRuntime(
        pipeline,
        library_provider,
        soulseek_provider,
        torrent_provider,
        ytdlp_provider,
        pipeline.torrent_accumulator_factory,
        dict(torrent_adapters),
    )






