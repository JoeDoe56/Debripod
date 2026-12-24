"""Public browsing metadata shared by fresh and cached facet responses."""
from __future__ import annotations

import json

PUBLIC_AUDIO_FIELDS = ("title", "artist", "album", "album_artist", "disc", "genre", "track", "year",
                       "duration", "codec", "bit_depth", "sample_rate", "bitrate", "source", "quality", "container", "size", "file_size")


def _positive(value) -> float:
    try:
        number = float(value or 0)
    except (TypeError, ValueError):
        return 0.0
    return number if 0 < number < float("inf") else 0.0


def video_totals(records: list[dict]) -> dict:
    """Total runtime and size of a group of media records, for its side panel.

    The names differ from a single file's "duration" and "size" so that a
    collection is never mistaken for something playable.
    """
    durations = [_positive(record.get("duration")) for record in records]
    size = sum(_positive(record.get("size") or record.get("file_size")) for record in records)
    totals = {}
    if any(durations):
        totals["total_duration"] = sum(durations)
        missing = sum(1 for duration in durations if not duration)
        if missing:
            totals["unknown_duration_count"] = missing
    if size:
        totals["total_size"] = int(size)
    return totals


def collection_totals(tracks: list[dict], field: str) -> dict[str, dict]:
    """Album count, song count and runtime for each artist or genre."""
    groups: dict[str, list[dict]] = {}
    for track in tracks:
        name = str(track.get(field) or "").strip()
        if name:
            groups.setdefault(name, []).append(track)
    return {
        name: {
            "album_count": len({(t.get("artist"), t.get("album")) for t in group if t.get("album")}),
            "track_count": len(group),
            **video_totals(group),
        }
        for name, group in groups.items()
    }


def enrich_browsing_payload(payload: dict, data: dict, root_id: str) -> dict:
    tracks = data.get("tracks") or []
    by_file = {(str(t.get("root_id") or root_id), t.get("rel")): t for t in tracks}
    album_stats = {}
    album_roots = {}
    for track in tracks:
        key = (track.get("artist") or "", track.get("album") or "")
        count, duration = album_stats.get(key, (0, 0))
        album_stats[key] = (count + 1, duration + float(track.get("duration") or 0))
        album_roots.setdefault(key, set()).add(str(track.get("root_id") or root_id))
    result = dict(payload)
    if "items" in result:
        rows = []
        kinds = {row.get("kind") for row in result["items"]}
        totals = {kind: collection_totals(tracks, kind) for kind in ("artist", "genre") if kind in kinds}
        for row in result["items"]:
            item = dict(row)
            if item.get("kind") == "track":
                track = by_file.get((str(item.get("root_id") or root_id), item.get("rel")), {})
                item = {**{key: track[key] for key in PUBLIC_AUDIO_FIELDS if track.get(key) is not None}, **item, "media": "audio"}
            elif item.get("kind") == "album":
                try:
                    value = json.loads(item.get("value") or "{}")
                except (ValueError, TypeError):
                    value = {}
                if isinstance(value, dict) and value.get("album"):
                    item["album"] = value["album"]
                    item["artist"] = value.get("artist") or ""
                    item["label"] = value["album"]
                    stats = album_stats.get((item["artist"], item["album"]))
                    if stats:
                        item["track_count"], item["duration"] = stats
                        item["collection_root_ids"] = sorted(album_roots[(item["artist"], item["album"])])
            if item.get("kind") in totals:
                item.update(totals[item["kind"]].get(str(item.get("label") or "").strip(), {}))
            rows.append(item)
        result["items"] = rows
    if "categories" in result:
        counts = {
            "songs": len(tracks),
            "artists": len({t.get("artist") for t in tracks if t.get("artist")}),
            "albums": len({(t.get("artist"), t.get("album")) for t in tracks if t.get("album")}),
            "genres": len({t.get("genre") for t in tracks if t.get("genre")}),
        }
        for category in ("movies", "shows", "videos", "playlists"):
            if isinstance(data.get(category), (list, dict)):
                counts[category] = len(data[category])
        result["categories"] = [{**row, **({"count": counts[row["key"]]} if row["key"] in counts else {})}
                                for row in result["categories"]]
    return result
