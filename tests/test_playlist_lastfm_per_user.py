from debripod.Library import playlists


class FakeUserLastfm:
    def __init__(self, loved):
        self.loved = set(loved)

    def is_loved(self, artist, title, album=""):
        return (artist, title) in self.loved


def test_liked_rule_uses_each_users_own_likes(tmp_path, monkeypatch):
    (tmp_path / "a.flac").write_bytes(b"fixture")
    ok, err, created = playlists.create_root_smart_playlist(str(tmp_path), "Liked")
    assert ok, err
    rules = '[Liked]\n[all]{\nliked=("true")\n}\n'
    ok, err, _ = playlists.save_smart_playlist_rules(str(tmp_path), created["rel"], rules)
    assert ok, err
    track = {"rel": "a.flac", "artist": "Artist", "title": "Song", "album": "Album", "track": "1"}
    monkeypatch.setattr(playlists, "build_index_for_root", lambda _root: {"tracks": [track], "videos": []})
    alice = FakeUserLastfm([("Artist", "Song")])
    bob = FakeUserLastfm([])
    alice_rows = playlists.smart_playlist_tracks_for_root(str(tmp_path), created["rel"], "", is_loved=alice.is_loved)
    bob_rows = playlists.smart_playlist_tracks_for_root(str(tmp_path), created["rel"], "", is_loved=bob.is_loved)
    assert [r["rel"] for r in alice_rows] == ["a.flac"]
    assert bob_rows == []


def test_liked_rule_without_a_checker_matches_nothing_loved(tmp_path, monkeypatch):
    (tmp_path / "a.flac").write_bytes(b"fixture")
    ok, err, created = playlists.create_root_smart_playlist(str(tmp_path), "Liked2")
    assert ok, err
    ok, err, _ = playlists.save_smart_playlist_rules(str(tmp_path), created["rel"], '[Liked2]\n[all]{\nliked=("true")\n}\n')
    assert ok, err
    track = {"rel": "a.flac", "artist": "Artist", "title": "Song", "album": "Album", "track": "1"}
    monkeypatch.setattr(playlists, "build_index_for_root", lambda _root: {"tracks": [track], "videos": []})
    assert playlists.smart_playlist_tracks_for_root(str(tmp_path), created["rel"], "") == []
