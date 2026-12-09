"""watch_index_root: concurrent starts register one watcher; stop_all wins over an in-flight start."""
from __future__ import annotations

import threading
import time

import pytest

import debripod.Library.fswatch as fswatch
from debripod.Library import index


@pytest.fixture
def fake_watchers(monkeypatch):
    created = []
    gate = {"delay": 0.2, "event": None}

    class FakeObserver:
        def __init__(self, root, callback):
            self.root = root
            self.stopped = False
            created.append(self)

        def start(self):
            time.sleep(gate["delay"])
            if gate["event"] is not None:
                gate["event"].wait(5)

        def stop(self):
            self.stopped = True

    monkeypatch.setattr(fswatch, "create_watcher", lambda root, callback, **kw: FakeObserver(root, callback))
    index.WATCHERS.clear()
    index.WATCHER_STARTING.clear()
    yield created, gate
    index.WATCHERS.clear()
    index.WATCHER_STARTING.clear()


def test_concurrent_starts_register_one_watcher(fake_watchers, tmp_path):
    created, _gate = fake_watchers
    barrier = threading.Barrier(2)
    results = []

    def worker():
        barrier.wait()
        results.append(index.watch_index_root("r1", str(tmp_path)))

    threads = [threading.Thread(target=worker) for _ in range(2)]
    for t in threads:
        t.start()
    for t in threads:
        t.join(10)
    assert results == [True, True]
    assert list(index.WATCHERS) == ["r1"]
    registered = index.WATCHERS["r1"]
    assert not registered.stopped
    assert len(created) == 1
    assert all(obs.stopped for obs in created if obs is not registered)


def test_stop_all_during_start_leaves_nothing_registered(fake_watchers, tmp_path):
    created, gate = fake_watchers
    gate["delay"] = 0
    gate["event"] = threading.Event()
    out = {}
    t = threading.Thread(target=lambda: out.setdefault("r", index.watch_index_root("r1", str(tmp_path))))
    t.start()
    deadline = time.monotonic() + 5
    while not created and time.monotonic() < deadline:
        time.sleep(0.01)
    index.stop_all_index_watchers()
    gate["event"].set()
    t.join(10)
    assert out["r"] is False
    assert index.WATCHERS == {}
    assert created[0].stopped


def test_stop_index_watcher_during_start_leaves_nothing_registered(fake_watchers, tmp_path):
    created, gate = fake_watchers
    gate["delay"] = 0
    gate["event"] = threading.Event()
    out = {}
    t = threading.Thread(target=lambda: out.setdefault("r", index.watch_index_root("r1", str(tmp_path))))
    t.start()
    deadline = time.monotonic() + 5
    while not created and time.monotonic() < deadline:
        time.sleep(0.01)
    index.stop_index_watcher("r1")
    gate["event"].set()
    t.join(10)
    assert out["r"] is False
    assert index.WATCHERS == {}
    assert created[0].stopped
