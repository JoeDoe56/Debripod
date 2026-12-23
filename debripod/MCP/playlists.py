"""Playlists and smart playlists for MCP clients, on the app's own playlist files. Blocking: call from a thread."""
from __future__ import annotations

from typing import Any, Callable, Iterable

from ..Library import playlists as store
from .library import LibraryView, compact, fold, short_id, song_id, song_row, video_id, video_row

FIELDS = ("artist", "albumartist", "album", "genre", "folder", "liked")
MAX_DEPTH = 5


class PlaylistError(ValueError):
    """A problem the client can fix; the message says how."""


def _value(raw: Any) -> str:
    text = " ".join(str(raw if raw is not None else "").split())
    if not text:
        raise PlaylistError("Every rule needs at least one non-empty value.")
    return '"' + text.replace("\\", "\\\\").replace('"', '\\"') + '"'


def rules_text(name: str, rules: Any) -> str:
    """The app's rule file for {"match": "all"|"any", "rules": [{"field", "op", "values"} or a nested group]}."""

    def group(node: Any, depth: int) -> list[str]:
        if depth > MAX_DEPTH:
            raise PlaylistError(f"Groups can nest at most {MAX_DEPTH} deep.")
        match = str(node.get("match") or "all").lower()
        items = node.get("rules")
        if match not in {"all", "any"}:
            raise PlaylistError('"match" must be "all" or "any".')
        if not isinstance(items, list) or not items:
            raise PlaylistError('Each group needs a non-empty "rules" list.')
        lines = [f"[{match}]{{"]
        for item in items:
            if not isinstance(item, dict):
                raise PlaylistError("Each rule must be an object with field, op and values.")
            lines += group(item, depth + 1) if "rules" in item else [rule(item)]
        return lines + ["}"]

    def rule(item: dict) -> str:
        field = str(item.get("field") or "").lower()
        op = str(item.get("op") or "is").lower()
        values = item.get("values")
        values = values if isinstance(values, list) else [values]
        if field not in FIELDS:
            raise PlaylistError(f'Unknown field "{field}". Use one of: {", ".join(FIELDS)}.')
        if op not in {"is", "not"}:
            raise PlaylistError('"op" must be "is" or "not".')
        if field == "liked":
            wanted = str(values[0] if values else "").lower()
            if wanted not in {"true", "false"}:
                raise PlaylistError('"liked" takes the value true or false.')
            return f'liked=("{"true" if (wanted == "true") == (op == "is") else "false"}")'
        if not values:
            raise PlaylistError("Every rule needs at least one non-empty value.")
        return f"{field}({op})=({', '.join(_value(value) for value in values)})"

    if not isinstance(rules, dict):
        raise PlaylistError('Rules must be an object with "match" and "rules".')
    label = " ".join(str(name).replace("[", " ").replace("]", " ").split()) or "Playlist"
    return "\n".join([f"[{label}]", *group(rules, 1)]) + "\n"


class Playlists:
    def __init__(self, roots: Iterable[tuple], view: LibraryView, is_loved: Callable[[str, str, str], bool] | None = None):
        self.roots = [(str(root[0]), str(root[1]), str(root[2])) for root in roots]
        self.view = view
        self.is_loved = is_loved
        self.records = {(str(record.get("root_id") or ""), self._rel(record.get("rel"))): (kind, record) for kind, record in view._records()}

    @staticmethod
    def _rel(value: Any) -> str:
        return str(value or "").replace("\\", "/")

    def _entries(self) -> list[dict[str, Any]]:
        return [
            {"id": short_id("playlist", root_id, item["rel"]), "name": item["label"], "smart": bool(item["smart"]),
             "root": (root_id, name, path), "rel": item["rel"]}
            for root_id, name, path in self.roots for item in store.scan_root_playlists(path)
        ]

    @staticmethod
    def _row(entry: dict[str, Any]) -> dict[str, Any]:
        return {"id": entry["id"], "name": entry["name"], "smart": entry["smart"], "library_folder": entry["root"][1]}

    def list(self) -> list[dict[str, Any]]:
        return [self._row(entry) for entry in self._entries()]

    def find(self, wanted: str) -> dict[str, Any]:
        entries = self._entries()
        found = [entry for entry in entries if entry["id"] == wanted] or [entry for entry in entries if fold(entry["name"]) == fold(wanted)]
        if len(found) == 1:
            return found[0]
        if found:
            raise PlaylistError(f'More than one playlist is called "{wanted}". Use its id: {", ".join(entry["id"] for entry in found)}.')
        raise PlaylistError(f'No playlist "{wanted}". List the playlists to see their names and ids.')

    def _root(self, wanted: str = "") -> tuple[str, str, str]:
        """The named library folder, or the one with the most songs."""
        if not self.roots:
            raise PlaylistError("No library folder is set up in DebriPod.")
        if wanted:
            found = [root for root in self.roots if fold(root[1]) == fold(wanted)]
            if not found:
                raise PlaylistError(f'No library folder "{wanted}". Use one of: {", ".join(root[1] for root in self.roots)}.')
            return found[0]
        return max(self.roots, key=lambda root: sum(str(track.get("root_id") or "") == root[0] for track in self.view.tracks))

    def _rows(self, root_id: str, items: Iterable[dict]) -> list[dict[str, Any]]:
        rows = []
        for item in items:
            kind, record = self.records.get((root_id, self._rel(item.get("rel"))), ("", None))
            if record is None:
                rows.append({"title": str(item.get("label") or "Track")})
            else:
                rows.append(song_row(record) if kind == "song" else video_row(record))
        return rows

    def read(self, wanted: str) -> dict[str, Any]:
        entry = self.find(wanted)
        root_id, _name, path = entry["root"]
        out = {**self._row(entry), "songs": self._rows(root_id, store.playlist_tracks_for_root(path, entry["rel"], self.is_loved))}
        if entry["smart"]:
            _ok, _err, info = store.load_smart_playlist_rules(path, entry["rel"])
            out["rules"] = str(info.get("text") or "")
        return out

    def create(self, name: str, library_folder: str = "") -> dict[str, Any]:
        root = self._root(library_folder)
        ok, error, info = store.create_root_playlist(root[2], name)
        if not ok:
            raise PlaylistError(error)
        return self._row({"id": short_id("playlist", root[0], info["rel"]), "name": info["label"], "smart": False, "root": root})

    def _resolve(self, item_ids: Iterable[str]) -> tuple[list[tuple[str, str]], list[str]]:
        by_id = {(song_id(record) if kind == "song" else video_id(record)): key for key, (kind, record) in self.records.items()}
        keys: dict[tuple[str, str], None] = {}
        unknown = []
        for item_id in item_ids:
            tracks = self.view.tracks_for(item_id) if str(item_id).startswith("album:") else []
            found = [(str(t.get("root_id") or ""), self._rel(t.get("rel"))) for t in tracks] or ([by_id[item_id]] if item_id in by_id else [])
            keys.update(dict.fromkeys(found))
            if not found:
                unknown.append(str(item_id))
        return list(keys), unknown

    def change(self, wanted: str, item_ids: Iterable[str], *, remove: bool = False) -> dict[str, Any]:
        """Add or remove songs, videos and whole albums."""
        entry = self.find(wanted)
        if entry["smart"]:
            raise PlaylistError(f'"{entry["name"]}" is a smart playlist: its rules pick the songs. Change the rules instead.')
        root_id, root_name, path = entry["root"]
        keys, unknown = self._resolve(item_ids)
        if not keys:
            raise PlaylistError("None of these ids are in the library. Use song, video or album ids from the library or search tools.")
        rels = [rel for owner, rel in keys if owner == root_id]
        before = set(store._playlist_rel_entries(path, entry["rel"]))
        todo = [rel for rel in rels if (rel in before) == remove]
        done = 0
        if todo:
            act = store.remove_tracks_from_playlist if remove else store.add_tracks_to_playlist
            ok, error, info = act(path, entry["rel"], todo)
            done = int(info.get("removed" if remove else "added") or 0)
            if not ok:
                raise PlaylistError(error)
        out = {"playlist": self._row(entry), "removed" if remove else "added": done,
               "songs_now": len(store._playlist_rel_entries(path, entry["rel"])),
               "not_in_playlist" if remove else "already_there": len(rels) - len(todo), "unknown_ids": unknown}
        elsewhere = len(keys) - len(rels)
        if elsewhere and not remove:
            out["note"] = f'{elsewhere} not added: a playlist only holds files from its own library folder ("{root_name}").'
        return compact(out)

    def save_smart(self, name: str, rules: Any, library_folder: str = "", *, replace: bool = False) -> dict[str, Any]:
        """Create a smart playlist, or replace the rules of an existing one."""
        text = rules_text(name, rules)
        if replace:
            entry = self.find(name)
            if not entry["smart"]:
                raise PlaylistError(f'"{entry["name"]}" is a normal playlist and has no rules.')
            text = rules_text(entry["name"], rules)
        else:
            root = self._root(library_folder)
            ok, error, info = store.create_root_smart_playlist(root[2], name)
            if not ok:
                raise PlaylistError(error)
            entry = {"id": short_id("playlist", root[0], info["rel"]), "name": info["label"], "smart": True, "root": root, "rel": info["rel"]}
        root_id, _name, path = entry["root"]
        ok, error, _info = store.save_smart_playlist_rules(path, entry["rel"], text, root_id=root_id, is_loved=self.is_loved)
        if not ok:
            raise PlaylistError(error)
        songs = self._rows(root_id, store.smart_playlist_tracks_for_root(path, entry["rel"], root_id, is_loved=self.is_loved))
        return compact({"playlist": self._row(entry), "matching_songs": len(songs), "first_songs": songs[:10],
                        "note": "" if songs else "No songs match. Check the exact artist, album and genre names with the library tools."})
