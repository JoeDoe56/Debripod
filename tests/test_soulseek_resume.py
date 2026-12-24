"""Resuming Soulseek files, tested against the library's own transfer objects."""
import asyncio
import threading

import pytest

from debripod.Services import soulseek
from debripod.Tasks import manager

PATH = "music\\Album\\01.flac"


@pytest.fixture(autouse=True)
def isolated(monkeypatch):
    monkeypatch.setattr(manager, "update_task_state", lambda task: None)
    monkeypatch.setattr(manager, "_completion_notifier", lambda task: None)
    yield
    manager.TASKS.pop("slsk-resume", None)


def make(tmp_path, state="queued"):
    from aioslsk.client import SoulSeekClient
    from aioslsk.settings import CredentialsSettings, Settings

    settings = Settings(credentials=CredentialsSettings(username="u", password="p"))
    settings.shares.download = str(tmp_path)
    service = object.__new__(soulseek.SoulseekService)
    service._client = SoulSeekClient(settings)
    task = manager.Task(id="slsk-resume", title="t", magnet="", task_dir="", source="soulseek", state="downloading", slsk_user="peer")
    task.slsk_files = [{"file_id": "a", "user": "peer", "remote_path": PATH, "state": state, "total": 10}]
    manager.TASKS[task.id] = task
    return service, task


def value(transfer):
    return getattr(transfer.state.VALUE, "name", str(transfer.state.VALUE)).upper()


@pytest.mark.parametrize("whole_task", [True, False])
def test_resume_queues_the_paused_transfer(tmp_path, whole_task):
    async def scenario():
        service, task = make(tmp_path)
        transfer = await service._client.transfers.download("peer", PATH, paused=True)
        assert value(transfer) == "PAUSED"
        await (service._resume_task_coro(task.id) if whole_task else service._resume_file_coro(task.id, "a"))
        assert value(transfer) == "QUEUED"

    asyncio.run(scenario())


def test_resume_requests_a_file_the_client_no_longer_knows(tmp_path):
    async def scenario():
        service, task = make(tmp_path)
        await service._resume_task_coro(task.id)
        assert [value(tr) for tr in service._client.transfers.transfers] == ["QUEUED"]

    asyncio.run(scenario())


def test_resume_never_downloads_a_finished_file_again(tmp_path):
    from aioslsk.transfer.state import CompleteState

    async def scenario():
        service, task = make(tmp_path, state="complete")
        await service._resume_task_coro(task.id)
        assert not service._client.transfers.transfers
        transfer = await service._client.transfers.download("peer", PATH, paused=True)
        transfer.state = CompleteState(transfer)
        await service._resume_task_coro(task.id)
        assert value(transfer) == "COMPLETE"

    asyncio.run(scenario())


def test_retry_makes_a_finished_task_active_again():
    task = manager.Task(id="slsk-resume", title="t", magnet="", task_dir="", source="soulseek", state="error")
    task.slsk_files = [{"file_id": "a", "state": "failed", "error": "x"}]
    manager.TASKS[task.id] = task
    manager.task_file_action(task.id, "a", "retry")
    assert (task.state, task.slsk_files[0]["state"]) == ("downloading", "queued")


async def poll_once(monkeypatch, tmp_path, service, task):
    """Run the real poll loop until it has set the task's state once."""
    stop = threading.Event()

    def set_task(task_id, **fields):
        manager.set_task(task_id, **fields)
        if "state" in fields:
            stop.set()

    monkeypatch.setattr(soulseek, "set_task", set_task)
    task.owner_user_id = service.user_id = "me"
    service.incoming_dir, service.download_dir = str(tmp_path / "incoming"), str(tmp_path / "downloads")
    service._stop = stop
    await asyncio.wait_for(service._poll_transfers_loop(), 10)


@pytest.mark.parametrize("library_state, file_state, task_state", [
    ("QueuedState", "queued", "downloading"),
    ("InitializingState", "initializing", "downloading"),
    ("DownloadingState", "downloading", "downloading"),
    ("IncompleteState", "incomplete", "downloading"),
    ("PausedState", "paused", "paused"),
    ("FailedState", "failed", "error"),
    ("AbortedState", "aborted", "canceled"),
    ("CompleteState", "complete", "done"),
])
def test_every_library_state_is_shown(tmp_path, monkeypatch, library_state, file_state, task_state):
    from aioslsk.transfer import state as states

    async def scenario():
        service, task = make(tmp_path)
        task.slsk_files[0]["paused"] = True  # left over from an earlier pause
        transfer = await service._client.transfers.download("peer", PATH, paused=True)
        transfer.state = getattr(states, library_state)(transfer)
        if file_state == "failed":
            transfer.fail_reason = "File not shared."
        await poll_once(monkeypatch, tmp_path, service, task)
        entry = task.slsk_files[0]
        assert (entry["state"], task.state) == (file_state, task_state)
        assert entry["paused"] is (file_state == "paused")
        assert entry.get("error", "") == ("File not shared." if file_state == "failed" else "")

    asyncio.run(scenario())


def test_a_canceled_file_does_not_hold_the_task_open(tmp_path, monkeypatch):
    from aioslsk.transfer import state as states

    async def scenario():
        service, task = make(tmp_path)
        other = "music\\Album\\02.flac"
        task.slsk_files.append({"file_id": "b", "user": "peer", "remote_path": other, "state": "queued", "total": 10})
        for path, name in ((PATH, "CompleteState"), (other, "AbortedState")):
            transfer = await service._client.transfers.download("peer", path, paused=True)
            transfer.state = getattr(states, name)(transfer)
        await poll_once(monkeypatch, tmp_path, service, task)
        assert task.state == "done"
        assert len(task.downloaded_files) == 1

    asyncio.run(scenario())
