"""Pausing and resuming downloads, and the progress of a whole task."""
import asyncio
import threading
import time
from types import SimpleNamespace

import pytest
from aiohttp import ClientSession, ClientTimeout, web

from debripod import runtime_debrid_downloads as debrid
from debripod import runtime_youtube_downloads as youtube
from debripod.Tasks import manager


@pytest.fixture(autouse=True)
def isolated(monkeypatch):
    monkeypatch.setattr(manager, "update_task_state", lambda task: None)
    monkeypatch.setattr(manager, "_completion_notifier", lambda task: None)
    monkeypatch.setattr(manager, "_retry_worker_provider", lambda source: None)
    yield
    for task_id in [key for key in manager.TASKS if key.startswith("resume-")]:
        manager.TASKS.pop(task_id, None)
        manager._RUNNING_WORKERS.pop(task_id, None)


def file(file_id, state="queued", done=0, total=0, **extra):
    return {"file_id": file_id, "name": file_id, "state": state, "done": done, "total": total, **extra}


def add(source, files, state="downloading", task_dir=""):
    task = manager.Task(id=f"resume-{source}", title="t", magnet="", task_dir=str(task_dir), source=source, state=state)
    setattr(task, manager._files_field(source), files)
    manager.TASKS[task.id] = task
    return task


def wait_for(check, seconds=5):
    end = time.time() + seconds
    while time.time() < end:
        if check():
            return True
        time.sleep(0.01)
    return False


def test_percent_is_the_whole_task_not_the_current_file():
    task = add("youtube", [file("a", "downloading", 50, 100), file("b"), file("c"), file("d")])
    assert manager.task_percent(task) == 12
    assert manager.task_public_dict(task)["overall_percent"] == 12
    manager.recompute_task_progress(task.id)
    assert task.overall_total is None


def test_percent_uses_bytes_when_all_sizes_are_known_and_skips_canceled():
    task = add("debrid", [file("a", "complete", 900, 900), file("b", "queued", 0, 100), file("c", "canceled", 5, 5000)])
    assert manager.task_percent(task) == 90
    task.debrid_files[1].update(done=100, state="downloading")
    assert manager.task_percent(task) == 99
    task.debrid_files[1]["state"] = "complete"
    assert manager.task_percent(task) == 100


def test_percent_is_unknown_without_files():
    assert manager.task_percent(add("debrid", [], state="waiting")) is None


def test_only_one_worker_and_a_late_resume_is_not_lost():
    task = add("youtube", [file("a", "complete")])
    assert manager.claim_worker(task.id)
    assert not manager.claim_worker(task.id)
    task.youtube_files.append(file("b"))
    assert manager.release_worker(task.id)
    task.youtube_files[1]["state"] = "complete"
    assert not manager.release_worker(task.id)
    assert manager.claim_worker(task.id)


def test_failing_worker_does_not_loop():
    task = add("youtube", [file("a")])
    assert manager.claim_worker(task.id)
    assert not manager.release_worker(task.id)


@pytest.fixture
def fake_youtube(monkeypatch):
    ran = []

    def run(task_id, entry, seq, count):
        ran.append(entry["file_id"])
        manager._update_task_file_entry(task_id, "youtube_files", entry["file_id"], state="complete", out_path=entry["file_id"])
        return entry["file_id"]

    monkeypatch.setattr(youtube, "_youtube_run_download", run)
    monkeypatch.setattr(youtube, "_emit_event", lambda *a, **k: None)
    monkeypatch.setattr(manager, "_retry_worker_provider", lambda source: youtube.youtube_download_remaining_worker)
    return ran


def test_youtube_file_resumes_after_its_worker_ended(fake_youtube):
    task = add("youtube", [file("a"), file("b")])
    manager.task_file_action(task.id, "b", "pause")
    youtube.youtube_worker(task.id)
    assert (fake_youtube, task.state) == (["a"], "paused")
    manager.task_file_action(task.id, "b", "resume")
    assert wait_for(lambda: task.state == "done")
    assert fake_youtube == ["a", "b"]


def test_resuming_a_task_resumes_files_paused_one_by_one(fake_youtube):
    task = add("youtube", [file("a"), file("b")])
    for file_id in ("a", "b"):
        manager.task_file_action(task.id, file_id, "pause")
    youtube.youtube_worker(task.id)
    assert task.state == "paused"
    manager.resume_task(task.id)
    assert wait_for(lambda: task.state == "done")
    assert fake_youtube == ["a", "b"]


def test_resuming_one_file_of_a_paused_task_leaves_the_rest_paused(fake_youtube):
    task = add("youtube", [file("a"), file("b")])
    manager.pause_task(task.id)
    manager.task_file_action(task.id, "b", "resume")
    assert wait_for(lambda: task.state == "paused" and task.youtube_files[1]["state"] == "complete")
    assert fake_youtube == ["b"]
    assert task.youtube_files[0]["state"] == "paused"


def test_pausing_a_finished_file_does_nothing(fake_youtube):
    task = add("youtube", [file("a", "complete"), file("b", "failed", error="x")], state="error")
    for file_id in ("a", "b"):
        manager.task_file_action(task.id, file_id, "pause")
        manager.task_file_action(task.id, file_id, "resume")
    manager.task_file_action(task.id, "a", "cancel")
    assert [f["state"] for f in task.youtube_files] == ["complete", "failed"]
    assert fake_youtube == []


def test_canceling_a_paused_task_without_worker_finishes_it():
    task = add("youtube", [file("a", "paused", paused=True)], state="paused")
    manager.cancel_task(task.id)
    assert task.state == "canceled"


def test_canceling_the_last_paused_file_ends_the_task(fake_youtube):
    task = add("youtube", [file("a", "complete", out_path="a"), file("b", "paused", paused=True)], state="paused")
    manager.task_file_action(task.id, "b", "cancel")
    assert wait_for(lambda: task.state == "done")


@pytest.mark.parametrize("ranges", [True, False])
@pytest.mark.parametrize("whole_task", [True, False])
def test_debrid_pause_frees_the_queue_and_resume_continues(monkeypatch, tmp_path, ranges, whole_task):
    data = bytes(range(256)) * 4096
    seen = []

    async def scenario():
        gate = asyncio.Event()

        async def serve(request):
            name = request.match_info["name"]
            header = request.headers.get("Range", "")
            seen.append((name, header))
            start = int(header[6:-1]) if header and ranges else 0
            response = web.StreamResponse(status=206 if start else 200)
            response.content_length = len(data) - start
            if start:
                response.headers["Content-Range"] = f"bytes {start}-{len(data) - 1}/{len(data)}"
            await response.prepare(request)
            if name == "a" and not gate.is_set():
                await response.write(data[:300000])
                await gate.wait()
                await response.write(data[300000:])
            else:
                await response.write(data[start:])
            return response

        app = web.Application()
        app.router.add_get("/{name}", serve)
        runner = web.AppRunner(app)
        await runner.setup()
        site = web.TCPSite(runner, "127.0.0.1", 0)
        await site.start()
        base = f"http://127.0.0.1:{site._server.sockets[0].getsockname()[1]}/"

        class Provider:
            async def resolve_file_url(self, item):
                return SimpleNamespace(url=base + item.file_id, filename=item.file_id, requires_refresh=False)

        async def until(check):
            for _ in range(500):
                if check():
                    return
                await asyncio.sleep(0.01)
            raise AssertionError([task.state, task.debrid_files, seen])

        async with ClientSession() as session:
            monkeypatch.setattr(debrid, "_HTTP", SimpleNamespace(session=session, timeouts=SimpleNamespace(download=ClientTimeout(total=20))))
            monkeypatch.setattr(debrid, "_APP_LOOP", asyncio.get_running_loop())
            monkeypatch.setattr(debrid, "DEBRID_DOWNLOAD_SEMAPHORE", asyncio.Semaphore(2))
            monkeypatch.setattr(debrid, "_provider_for_task", lambda t: Provider())
            monkeypatch.setattr(debrid, "_emit_event", lambda *a, **k: None)
            monkeypatch.setattr(manager, "_retry_worker_provider", lambda source: debrid.schedule_debrid_download_remaining)
            task = add("debrid", [file("a", total=len(data)), file("b", total=len(data))], task_dir=tmp_path)
            first, second = task.debrid_files
            debrid.schedule_debrid_download_remaining(task.id)
            await until(lambda: first["done"] > 0)
            if whole_task:
                manager.pause_task(task.id)
            else:
                manager.task_file_action(task.id, "a", "pause")
            gate.set()
            await until(lambda: first.get("partial"))
            if whole_task:
                await asyncio.sleep(0.1)
                assert second["state"] == "queued"
                manager.resume_task(task.id)
            else:
                await until(lambda: task.state == "paused")
                assert second["state"] == "complete"
                manager.task_file_action(task.id, "a", "resume")
            await until(lambda: task.state == "done")
        await runner.cleanup()

    asyncio.run(scenario())
    assert (tmp_path / "a").read_bytes() == data
    assert (tmp_path / "b").read_bytes() == data
    asked = [header for name, header in seen if name == "a"]
    assert len(asked) == 2 and asked[0] == "" and asked[1].startswith("bytes=")
