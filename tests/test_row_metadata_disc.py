from debripod.Library.row_metadata import enrich_browsing_payload


def test_track_rows_carry_disc_from_the_track_record():
    payload = {"items": [{"kind": "track", "root_id": "r", "rel": "a/02.flac", "label": "Two"}]}
    data = {"tracks": [{"root_id": "r", "rel": "a/02.flac", "title": "Two", "disc": "2/3"}]}
    row = enrich_browsing_payload(payload, data, "r")["items"][0]
    assert row["disc"] == "2/3"
