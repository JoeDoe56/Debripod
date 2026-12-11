from debripod.Library import library_db


def test_songs_and_videos_facets_are_not_capped_at_3000():
    tracks = [{"title": f"T{i:05d}", "rel": f"a/{i}.m4a"} for i in range(3500)]
    videos = [{"title": f"V{i:05d}", "rel": f"v/{i}.mp4"} for i in range(3200)]
    facets = library_db._build_metadata_facets({"tracks": tracks, "videos": videos})
    assert len(facets["songs"]) == 3500
    assert len(facets["videos"]) == 3200
    assert facets["format"] == library_db.METADATA_FACETS_FORMAT
