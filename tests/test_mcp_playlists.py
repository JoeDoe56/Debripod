"""MCP playlist tools work on the same files as the app."""
import pytest

from debripod.Library import playlists as store
from debripod.MCP.library import LibraryView
from debripod.MCP.playlists import PlaylistError, Playlists, rules_text


@pytest.fixture
def lists(tmp_path, monkeypatch):
    songs = [("r1", "Bjork/01.flac", "Army of Me", "Björk", "Post", "1"), ("r1", "Bjork/02.flac", "Hyperballad", "Björk", "Post", "2"),
             ("r1", "D/1.flac", "Change", "Deftones", 'White "Pony"', "1"), ("r2", "x/1.flac", "Else", "Other", "Far", "1")]
    tracks = []
    for root, rel, title, artist, album, number in songs:
        path = tmp_path / root / rel
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(b"x")
        tracks.append({"root_id": root, "rel": rel, "title": title, "artist": artist, "album": album, "track": number})
    monkeypatch.setattr(store, "get_index", lambda root_id: {"tracks": [t for t in tracks if t["root_id"] == root_id]})

    def no_full_build(_root):
        raise AssertionError("a full index build must not run inside a request")

    monkeypatch.setattr(store, "build_index_for_root", no_full_build)
    roots = [("r2", "Small", str(tmp_path / "r2"), "metadata"), ("r1", "Sorted", str(tmp_path / "r1"), "metadata")]
    view = LibraryView({"tracks": tracks}, roots=[root[:2] for root in roots])
    return Playlists(roots, view, is_loved=lambda _artist, title, _album: title == "Change")


def _album(lists, query):
    return lists.view.albums(query=query)[0]["id"]


def test_add_an_album_then_remove_a_song(lists):
    made = lists.create("Evening")
    assert made["library_folder"] == "Sorted"
    out = lists.change("evening", [_album(lists, "post"), _album(lists, "far"), "song:nope"])
    assert (out["added"], out["songs_now"], out["unknown_ids"]) == (2, 2, ["song:nope"]) and "Sorted" in out["note"]
    assert [song["title"] for song in lists.read(made["id"])["songs"]] == ["Army of Me", "Hyperballad"]
    again = lists.change(made["id"], [_album(lists, "post")])
    assert (again["added"], again["already_there"]) == (0, 2)
    song = lists.view.songs(query="army")[0]["id"]
    assert lists.change(made["id"], [song], remove=True)["songs_now"] == 1


def test_smart_playlist_with_accents_quotes_and_nesting(lists):
    rules = {"match": "any", "rules": [{"field": "artist", "values": ["Björk"]}, {"match": "all", "rules": [
        {"field": "album", "values": ['White "Pony"']}, {"field": "liked", "values": [True]}]}]}
    out = lists.save_smart("Mix", rules)
    assert out["matching_songs"] == 3
    only = lists.save_smart("Mix", {"rules": [{"field": "artist", "op": "not", "values": ["Björk"]}]}, replace=True)
    assert [song["title"] for song in only["first_songs"]] == ["Change"]
    assert 'artist(not)=("Björk")' in lists.read("Mix")["rules"]
    with pytest.raises(PlaylistError, match="smart playlist"):
        lists.change("Mix", [_album(lists, "post")])


@pytest.mark.parametrize("rules", [None, {}, {"rules": []}, {"rules": [{"field": "mood", "values": ["x"]}]}, {"rules": [{"field": "artist", "values": []}]},
                                   {"match": "some", "rules": [{"field": "artist", "values": ["x"]}]}, {"rules": [{"field": "artist", "values": [" "]}]}])
def test_bad_rules_are_refused_before_anything_is_written(lists, rules):
    with pytest.raises(PlaylistError):
        lists.save_smart("Bad", rules)
    assert lists.list() == []


def test_values_cannot_add_rule_lines():
    assert rules_text("a]\n[b", {"rules": [{"field": "artist", "values": ['x")\nliked=("true']}]}).count("\n") == 4


def test_unknown_playlist_says_what_to_do(lists):
    with pytest.raises(PlaylistError, match="List the playlists"):
        lists.find("nope")
