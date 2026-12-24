from __future__ import annotations

import asyncio
import contextlib
import threading
import time

import pytest

import debripod.runtime_routes as rr


class _Stop(Exception):
    pass


class _RequestMustNotBeTouched:
    def __getattr__(self, name):
        raise AssertionError(f"worker thread touched request.{name}")


def test_reconciliation_body_runs_off_the_event_loop(tmp_path, monkeypatch):
    seen = {}
    monkeypatch.setattr(rr.state_module, "roots", lambda: [("r1", "Root", str(tmp_path), "music")])

    def ensure(root_id, root_abs, mode, force):
        seen["ensure"] = threading.current_thread()

    def watch(root_id, root_abs, mode):
        seen["watch"] = threading.current_thread()

    monkeypatch.setattr(rr.state_module, "ensure_index_async", ensure)
    monkeypatch.setattr(rr.state_module, "library_watch_root", watch)

    async def stop_after_one_pass(seconds):
        raise _Stop()

    monkeypatch.setattr(rr.asyncio, "sleep", stop_after_one_pass)
    loop_thread = {}

    async def go():
        loop_thread["loop"] = threading.current_thread()
        await rr._library_reconciliation_loop()

    with pytest.raises(_Stop):
        asyncio.run(go())
    assert seen["ensure"] is not loop_thread["loop"]
    assert seen["watch"] is not loop_thread["loop"]


def test_full_reindex_uses_user_resolved_on_loop_and_never_touches_request(monkeypatch):
    calls = []
    monkeypatch.setattr(rr, "_current_user_id", lambda request: "user-7")

    def fake_roots(user_id=None):
        calls.append((user_id, threading.current_thread()))
        return []

    monkeypatch.setattr(rr, "roots", fake_roots)
    monkeypatch.setattr(rr, "clear_index_cache", lambda: None)
    monkeypatch.setattr(rr, "finish_full_reindex", lambda: None)
    monkeypatch.setattr(rr, "pause_enrichment_writes", contextlib.nullcontext)
    monkeypatch.setattr(rr, "_FULL_REINDEX_STATUS", {"running": False})

    async def go():
        return await rr.api_library_reindex(_RequestMustNotBeTouched())

    asyncio.run(go())
    deadline = time.time() + 5
    while rr._FULL_REINDEX_STATUS.get("running") and time.time() < deadline:
        time.sleep(0.01)
    assert rr._FULL_REINDEX_STATUS["phase"] == "complete"
    assert calls[0][0] == "user-7"
    assert calls[0][1] is not threading.main_thread()
