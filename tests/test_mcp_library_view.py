"""The compact library sections MCP clients read."""
from debripod.MCP.library import LibraryView, page


def _track(rel, title, artist, album, track, **extra):
    return {"root_id": "r1", "rel": rel, "title": title, "artist": artist, "album": album, "track": track, "duration": 200, **extra}


def _episode(season, episode, title):
    return {"root_id": "r2", "rel": f"TWD/S{season}/E{episode}.mkv", "duration": 2580,
            "parse": {"season": season, "episode": episode, "episode_title": title, "show_title": "The Walking Dead"}}


DATA = {
    "tracks": [
        _track("Bjork/Post/02.flac", "Hyperballad", "Björk", "Post", "2/11", genre="Electronic"),
        _track("Bjork/Post/01.flac", "Army of Me", "Björk", "Post", "1/11", genre="Electronic"),
        _track("Deftones/WP/10.flac", "Passenger", "Deftones", "White Pony", "10", genre="Metal"),
        _track("Deftones/WP/09.flac", "Change", "Deftones", "White Pony", "9", genre="Metal"),
    ],
    "movies": [{"root_id": "r2", "rel": "Heat.mkv", "duration": 10200, "parse": {"title": "Heat", "year": 1995}}],
    "videos": [],
    "shows": [{"show_key": "walking dead", "label": "The Walking Dead", "episodes": [_episode(1, 1, "Days Gone Bye"), _episode(3, 5, "Say the Word")]}],
}


def _view():
    return LibraryView(DATA, roots=[("r1", "Sorted"), ("r2", "debrid")], progress=lambda _root, rel: {"completion_percent": 100 if "S1" in rel else 0})


def test_albums_and_songs_are_short_rows_in_album_order():
    view = _view()
    albums = view.albums(query="bjork")
    assert [(a["title"], a["artist"], a["songs"], a["duration"]) for a in albums] == [("Post", "Björk", 2, "6:40")]
    assert [s["title"] for s in view.songs(artist="bjork")] == ["Army of Me", "Hyperballad"]
    assert [s["track"] for s in view.songs(album="White Pony")] == [9, 10]
    assert "genre" not in view.songs()[0] and "rel" not in view.songs()[0]


def test_ids_lead_back_to_the_same_files():
    view = _view()
    album = view.albums(query="post")[0]
    assert [t["rel"] for t in view.tracks_for(album["id"])] == ["Bjork/Post/01.flac", "Bjork/Post/02.flac"]
    song = view.songs(query="passenger")[0]
    assert _view().record_for(song["id"])["rel"] == "Deftones/WP/10.flac"
    assert view.record_for(view.movie_rows()[0]["id"])["rel"] == "Heat.mkv"
    assert view.tracks_for("album:nope") == [] and view.record_for("song:nope") is None


def test_shows_and_episodes():
    view = _view()
    assert view.shows() == [{"name": "The Walking Dead", "seasons": [1, 3], "episodes": 2, "watched_percent": 50}]
    assert [e["title"] for e in view.episodes(show="walking dead", season=3)] == ["Say the Word"]
    assert view.episodes(show="Sopranos") == []


def test_folders_walk_from_the_roots_to_files():
    view = _view()
    assert view.folders() == [{"folder": "Sorted", "files": 4}, {"folder": "debrid", "files": 3}]
    assert view.folders(path="Sorted") == [{"folder": "Sorted/Bjork", "files": 2}, {"folder": "Sorted/Deftones", "files": 2}]
    assert [f["file"] for f in view.folders(path="Sorted/Bjork/Post")] == ["01.flac", "02.flac"]
    assert view.folders(path="Sorted/Nope") is None and view.folders(path="Elsewhere") is None


def test_pages_say_where_to_continue():
    rows = [{"n": n} for n in range(5)]
    assert page(rows, 2) == {"total": 5, "offset": 0, "items": rows[:2], "next_offset": 2}
    assert "next_offset" not in page(rows, 2, 4)
