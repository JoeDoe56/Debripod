import os
import time
from types import SimpleNamespace

import pytest

from debripod.playback import hls

DAY = 24 * 3600
SIZE = 4000


@pytest.fixture
def cache(tmp_path, monkeypatch):
    base = tmp_path / "cache"
    base.mkdir()
    monkeypatch.setattr(hls, "_cache_dir_provider", lambda: str(base))
    monkeypatch.setattr(hls, "_cache_max_bytes_provider", lambda: 10_000, raising=False)
    monkeypatch.setattr(hls, "_LAST_SWEEP", -1e9)
    monkeypatch.setattr(hls, "_SESSIONS", {})
    return base


def _set_age(path, age):
    t = time.time() - age
    os.utime(path, (t, t))


def _folder(base, name, size, age, variant="v0"):
    d = base / name / variant
    d.mkdir(parents=True)
    seg = d / "seg.m4s"
    seg.write_bytes(b"x" * size)
    _set_age(seg, age)
    _set_age(d, age)
    _set_age(base / name, age)
    return base / name


def _live(key):
    hls._SESSIONS[key] = SimpleNamespace(touched=time.monotonic(), stop=lambda: None)


def test_over_cap_removes_least_recently_used_first(cache):
    _folder(cache, "a", SIZE, age=400)
    _folder(cache, "b", SIZE, age=300)
    _folder(cache, "c", SIZE, age=200)
    _folder(cache, "d", SIZE, age=100)
    hls._sweep()   # 16000 bytes against a 10000 cap: drop a and b only
    assert not (cache / "a").exists()
    assert not (cache / "b").exists()
    assert (cache / "c").exists()
    assert (cache / "d").exists()


def test_live_folder_is_never_removed_for_the_cap(cache):
    _folder(cache, "live", SIZE, age=500)
    _folder(cache, "b", SIZE, age=200)
    _folder(cache, "c", SIZE, age=100)
    _live("live")
    hls._sweep()   # 12000 bytes: the oldest folder is live, so b goes
    assert (cache / "live").exists()
    assert not (cache / "b").exists()
    assert (cache / "c").exists()


def test_week_old_folder_is_removed_even_under_cap(cache):
    _folder(cache, "stale", 100, age=8 * DAY)
    _folder(cache, "fresh", 100, age=60)
    hls._sweep()
    assert not (cache / "stale").exists()
    assert (cache / "fresh").exists()


def test_recent_segment_in_subfolder_keeps_old_folder(cache):
    _folder(cache, "film", 100, age=8 * DAY, variant="v0")
    variant = cache / "film" / "v1"
    variant.mkdir()
    (variant / "seg.m4s").write_bytes(b"x" * 100)   # written just now
    _set_age(cache / "film", 8 * DAY)                # creating v1 bumped the parent; put it back
    _set_age(cache / "film" / "v0", 8 * DAY)
    hls._sweep()
    assert (cache / "film").exists()
