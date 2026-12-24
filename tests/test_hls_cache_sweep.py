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


def test_idle_session_folder_is_removed_after_its_job_stops(cache):
    folder = _folder(cache, "paused", SIZE, age=1000)
    _folder(cache, "b", SIZE, age=200)
    _folder(cache, "c", SIZE, age=100)
    events = []
    job = SimpleNamespace(thread=SimpleNamespace(join=lambda timeout: events.append(("join", folder.exists()))))
    hls._SESSIONS["paused"] = SimpleNamespace(
        touched=time.monotonic() - hls.IN_USE_SECONDS - 1,
        stop=lambda: events.append(("stop", folder.exists())),
        states={"v0": SimpleNamespace(job=job)},
    )
    hls._sweep()
    assert events == [("stop", True), ("join", True)]   # both before the folder goes
    assert not folder.exists()
    assert "paused" in hls._SESSIONS                     # resuming finds its session and makes the segments again
    assert (cache / "b").exists()
    assert (cache / "c").exists()


def test_cleanup_runs_at_startup_and_repeats(monkeypatch):
    import asyncio

    from debripod import runtime_routes

    calls = []

    def sweep():
        calls.append(1)
        if len(calls) == 1:
            raise OSError("locked")   # one failure must not end the timer

    monkeypatch.setattr(hls, "sweep_cache", sweep)
    monkeypatch.setattr(hls, "SWEEP_INTERVAL_SECONDS", -1.0)   # the loop adds 1 s: no wait

    async def run():
        task = asyncio.create_task(runtime_routes._hls_cache_loop())
        for _ in range(200):
            if len(calls) >= 2:
                break
            await asyncio.sleep(0.01)
        task.cancel()
        await asyncio.gather(task, return_exceptions=True)

    asyncio.run(run())
    assert len(calls) >= 2


def test_default_limits_stay_small():
    assert hls.CACHE_MAX_BYTES <= 2 * 1024 ** 3
    assert hls.CACHE_MAX_AGE_SECONDS <= DAY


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
