import os

from debripod.Library import playlists


def _smart(tmp_path, name, rules):
    (tmp_path / "a.flac").write_bytes(b"fixture")
    ok, err, created = playlists.create_root_smart_playlist(str(tmp_path), name)
    assert ok, err
    ok, err, _ = playlists.save_smart_playlist_rules(str(tmp_path), created["rel"], rules)
    assert ok, err
    return created["rel"]


def test_smart_view_does_not_build_index_inline(tmp_path, monkeypatch):
    rel = _smart(tmp_path, "Inline", '[Inline]\n[all]{\nartist(is)=("X")\n}\n')
    queued = []
    monkeypatch.setattr(playlists, "get_index", lambda _root_id: None)
    monkeypatch.setattr(playlists, "build_index_for_root", lambda _root: (_ for _ in ()).throw(AssertionError("built inline")))
    monkeypatch.setattr(playlists, "_ensure_index_provider", lambda root_id, root_abs: queued.append((root_id, root_abs)))
    assert playlists.smart_playlist_tracks_for_root(str(tmp_path), rel, "rid") == []
    assert queued == [("rid", str(tmp_path))]


def test_smart_view_does_not_rewrite_unchanged_playlist(tmp_path, monkeypatch):
    rel = _smart(tmp_path, "Stable", '[Stable]\n[all]{\nartist(is)=("X")\n}\n')
    track = {"rel": "a.flac", "artist": "X", "title": "t", "album": "", "track": "1"}
    monkeypatch.setattr(playlists, "get_index", lambda _root_id: {"tracks": [track], "videos": []})
    playlists.smart_playlist_tracks_for_root(str(tmp_path), rel, "rid")
    m3u = tmp_path / os.path.dirname(rel) / playlists.SMART_PLAYLIST_MEDIA_FILENAME
    os.utime(m3u, (1000, 1000))
    playlists.smart_playlist_tracks_for_root(str(tmp_path), rel, "rid")
    assert m3u.stat().st_mtime == 1000
