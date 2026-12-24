from __future__ import annotations

import pytest

from debripod.Tasks import manager


@pytest.fixture
def persisted(monkeypatch):
    writes = []
    monkeypatch.setattr(manager, "update_task_state", lambda task: writes.append(task.state))
    clock = {"now": 1000.0}
    monkeypatch.setattr(manager.time, "monotonic", lambda: clock["now"])
    previous_tasks = dict(manager.TASKS)
    previous_persist = dict(manager._LAST_PERSIST)
    manager.TASKS.clear()
    manager._LAST_PERSIST.clear()
    task = manager.Task("throttle-task", "Throttle", "", "", state="downloading")
    manager.TASKS[task.id] = task
    yield task, writes, clock
    manager.TASKS.clear()
    manager.TASKS.update(previous_tasks)
    manager._LAST_PERSIST.clear()
    manager._LAST_PERSIST.update(previous_persist)


def test_progress_burst_persists_once(persisted):
    task, writes, _clock = persisted
    for i in range(10):
        manager.set_task(task.id, current_done=i, current_total=10, message=f"step {i}")
    assert writes == ["downloading"]
    assert task.current_done == 9
    assert task.message == "step 9"


def test_state_change_persists_immediately(persisted):
    task, writes, _clock = persisted
    manager.set_task(task.id, current_done=1)
    manager.set_task(task.id, current_done=2)
    assert len(writes) == 1
    manager.set_task(task.id, state="processing")
    assert writes == ["downloading", "processing"]


def test_progress_persists_again_after_one_second(persisted):
    task, writes, clock = persisted
    manager.set_task(task.id, current_done=1)
    clock["now"] += 0.5
    manager.set_task(task.id, current_done=2)
    assert len(writes) == 1
    clock["now"] += 0.5
    manager.set_task(task.id, current_done=3)
    assert len(writes) == 2


def test_non_progress_key_and_completion_persist_immediately(persisted):
    task, writes, _clock = persisted
    manager.set_task(task.id, current_done=1)
    manager.set_task(task.id, slsk_user="someone")
    assert len(writes) == 2
    manager.set_task(task.id, state="done")
    assert writes[-1] == "done"
    assert len(writes) == 3
