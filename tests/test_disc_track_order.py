from debripod.Library import library_db

# A genre keeps the four track keys distinct. With an empty genre, the genre-only key and the
# artist+album key collide and every track is listed twice.
GENRE = "G"


def _labels(tracks):
    facets = library_db._build_metadata_facets({"tracks": tracks})
    key = library_db._track_key(artist="A", album="B")
    return [item["label"] for item in facets["tracks_by_key"][key]]


def _t(title, track, disc=None, folder="/"):
    row = {"title": title, "rel": f"A/B/{title}.flac", "artist": "A", "album": "B",
           "genre": GENRE, "track": track, "folder": folder}
    if disc is not None:
        row["disc"] = disc
    return row


def test_two_disc_album_plays_all_of_disc_one_then_disc_two():
    tracks = [_t("D2T1", "1", "2"), _t("D1T2", "2", "1"), _t("D2T2", "2", "2"), _t("D1T1", "1", "1")]
    assert _labels(tracks) == ["D1T1", "D1T2", "D2T1", "D2T2"]


def test_disc_tag_with_total_and_missing_disc_are_handled():
    tracks = [_t("Disc2", "1", "2/2"), _t("NoDisc", "2"), _t("Disc1", "1", "1/2")]
    # Missing disc counts as disc 1, so it sorts with disc 1 by track number.
    assert _labels(tracks) == ["Disc1", "NoDisc", "Disc2"]


def test_disc_folder_is_used_when_tags_are_missing():
    tracks = [
        _t("CD2-1", "1", folder="/Album/CD2"),
        _t("CD1-2", "2", folder="/Album/CD1"),
        _t("CD1-1", "1", folder="/Album/CD1"),
        _t("Disc3-1", "1", folder="/Album/Disc 3"),
    ]
    assert _labels(tracks) == ["CD1-1", "CD1-2", "CD2-1", "Disc3-1"]


def test_tag_wins_over_folder_and_track_number_is_numeric():
    tracks = [_t("X", "1", "2", folder="/Album/CD1"), _t("Y", "1", "1", folder="/Album/CD2"), _t("A", "10", "1")]
    assert _labels(tracks) == ["Y", "A", "X"]


def test_disc_from_folder_helper():
    assert library_db.disc_from_folder("/Album/CD1") == 1
    assert library_db.disc_from_folder("/Album/Disc 2") == 2
    assert library_db.disc_from_folder("/Album/Disk_02") == 2
    assert library_db.disc_from_folder("/Album/Discography") is None
    assert library_db.disc_from_folder("/Album/Live") is None
