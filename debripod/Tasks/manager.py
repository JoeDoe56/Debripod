from __future__ import annotations

import json
import threading
import time
import os
import uuid
from dataclasses import dataclass, field
from typing import Any, Callable, Dict, List, Optional

from ..storage.tasks import update_task_state
from ..storage.database import database
from ..Services.debrid.identifiers import first_identifier, normalize_identifier


@dataclass
class Task:
    id: str
    title: str
    magnet: str
    task_dir: str
    owner: str = ""
    owner_user_id: str = ""
    source: str = "debrid"  # "debrid", "soulseek", or "youtube"

    # Pause control (set pause_event to pause; clear to resume)
    paused: bool = False
    pause_event: threading.Event = field(default_factory=threading.Event)
    pre_pause_state: str = ""
    pre_pause_message: str = ""

    # Per-file control flags (file_id -> {"paused":bool, "canceled":bool})
    file_controls: Dict[str, Dict[str, Any]] = field(default_factory=dict)

    overall_done: int = 0
    overall_total: Optional[int] = None

    # Soulseek task fields
    slsk_user: str = ""
    slsk_directory: str = ""
    slsk_files: List[Dict[str, Any]] = field(default_factory=list)

    # Provider-neutral debrid fields.
    debrid_provider: str = ""
    debrid_task_id: Optional[str] = None
    debrid_selected_file_ids: List[str] = field(default_factory=list)
    debrid_files: List[Dict[str, Any]] = field(default_factory=list)

    # YouTube format/download statuses.
    youtube_files: List[Dict[str, Any]] = field(default_factory=list)
    source_url: str = ""
    origin_client_id: str = ""
    attempt: int = 1
    previous_task_id: str = ""
    lifecycle_state: str = ""
    interrupted_at: float = 0.0

    created: float = field(default_factory=time.time)
    state: str = "queued"
    message: str = ""
    downloaded_files: List[str] = field(default_factory=list)
    current_file: str = ""
    current_done: int = 0
    current_total: Optional[int] = None

    downloads_complete: bool = False
    cancel_event: threading.Event = field(default_factory=threading.Event)

    def __post_init__(self) -> None:
        # ``owner`` was the historic username field. Keep it mirrored while
        # old task state remains readable, but make ownership authoritative by
        # immutable ID from this point forward.
        canonical = str(self.owner_user_id or self.owner or "").strip()
        self.owner_user_id = canonical
        self.owner = canonical
        self.attempt = max(1, int(self.attempt or 1))
        if not self.lifecycle_state:
            self.lifecycle_state = task_lifecycle_for_state(self.state)


TASKS: Dict[str, Task] = {}
TASKS_LOCK = threading.Lock()
_PERSIST_INTERVAL_SECONDS = 1.0
_LAST_PERSIST: Dict[str, float] = {}
_PROGRESS_ONLY_KEYS = frozenset({
    "current_done", "current_total", "message", "speed", "progress", "percent",
    "done", "total", "eta", "overall_done", "overall_total",
})
_soulseek_service_provider: Callable[[str], Any] = lambda _user_id: None
_retry_worker_provider: Callable[[str], Optional[Callable[[str], None]]] = lambda source: None
_completion_notifier: Callable[[Task], None] = lambda task: None


def task_lifecycle_for_state(state: Any) -> str:
    value = str(state or "").strip().lower()
    if value in {"done", "completed"}:
        return "completed"
    if value in {"error", "failed"}:
        return "failed"
    if value in {"canceled", "canceling"}:
        return "canceled"
    if value == "paused":
        return "paused"
    if value == "interrupted":
        return "interrupted"
    if value == "queued":
        return "queued"
    return "active"


def configure_task_manager(
    *,
    soulseek_service_provider: Optional[Callable[[str], Any]] = None,
    retry_worker_provider: Optional[Callable[[str], Optional[Callable[[str], None]]]] = None,
    completion_notifier: Optional[Callable[[Task], None]] = None,
) -> None:
    global _soulseek_service_provider, _retry_worker_provider, _completion_notifier
    if soulseek_service_provider is not None:
        _soulseek_service_provider = soulseek_service_provider
    if retry_worker_provider is not None:
        _retry_worker_provider = retry_worker_provider
    if completion_notifier is not None:
        _completion_notifier = completion_notifier


def _soulseek_service_for_task(task: Task) -> Any:
    return _soulseek_service_provider(str(getattr(task, "owner_user_id", "") or ""))


# Tasks whose download worker is running. The value says whether another start
# was asked for meanwhile (a resume or retry that arrived as the worker ended).
_RUNNING_WORKERS: Dict[str, bool] = {}
_CANCELED_FILE_STATES = frozenset({"canceled", "cancelled", "aborted"})


def _files_field(source: Any) -> str:
    src = str(source or "debrid").lower()
    return "slsk_files" if src == "soulseek" else ("youtube_files" if src == "youtube" else "debrid_files")


def _task_files(t: Task) -> List[Dict[str, Any]]:
    files = getattr(t, _files_field(t.source), None)
    return [f for f in files if isinstance(f, dict)] if isinstance(files, list) else []


def _file_state(entry: Dict[str, Any]) -> str:
    return str(entry.get("state") or "").lower()


def _file_control_locked(t: Task, entry: Dict[str, Any]) -> Dict[str, Any]:
    """The live control flags of a file. Call with TASKS_LOCK held."""
    if not isinstance(t.file_controls, dict):
        t.file_controls = {}
    return t.file_controls.setdefault(first_identifier(entry, "file_id", "id") or "", {})


def claim_worker(task_id: str) -> bool:
    """Allow one download worker per task; a refused start is remembered."""
    with TASKS_LOCK:
        if task_id in _RUNNING_WORKERS:
            _RUNNING_WORKERS[task_id] = True
            return False
        _RUNNING_WORKERS[task_id] = False
        return True


def release_worker(task_id: str) -> bool:
    """End a worker's claim. True means keep going: files were resumed meanwhile."""
    with TASKS_LOCK:
        wanted = _RUNNING_WORKERS.pop(task_id, False)
        t = TASKS.get(task_id)
        if not wanted or t is None or t.cancel_event.is_set():
            return False
        runnable = any(
            _file_state(f) == "queued"
            or (_file_state(f) == "paused" and not _file_control_locked(t, f).get("paused"))
            for f in _task_files(t)
        )
        if runnable:
            _RUNNING_WORKERS[task_id] = False
        return runnable


def _start_worker(task_id: str, source: str) -> None:
    target = _retry_worker_provider(source)
    if target:
        threading.Thread(target=target, args=(task_id,), daemon=True).start()


def task_percent(t: Task) -> Optional[int]:
    """Progress of the whole task (0-100), or None before its files are known.

    Bytes are only added up when every size is known. Otherwise, and always for
    YouTube (sizes appear one file at a time), each file counts equally, so the
    task never shows just the progress of the file downloading now.
    """
    if t.state == "done":
        return 100
    files = [f for f in _task_files(t) if _file_state(f) not in _CANCELED_FILE_STATES]
    if not files:
        return None
    done: List[int] = []
    totals: List[int] = []
    fractions: List[float] = []
    for f in files:
        total = max(0, int(f.get("total") or 0))
        got = max(0, int(f.get("done") or 0))
        complete = _file_state(f) == "complete"
        if total:
            got = total if complete else min(got, total)
        done.append(got)
        totals.append(total)
        fractions.append(1.0 if complete else (got / total if total else 0.0))
    if str(t.source or "").lower() != "youtube" and all(totals):
        percent = int(100 * sum(done) / sum(totals))
    else:
        percent = int(100 * sum(fractions) / len(fractions) + 1e-9)
    if percent >= 100 and any(_file_state(f) != "complete" for f in files):
        return 99
    return max(0, min(100, percent))


def recompute_task_progress(task_id: str) -> Optional[int]:
    """Refresh a task's byte totals from its files and return its percentage."""
    with TASKS_LOCK:
        t = TASKS.get(task_id)
        if not t:
            return None
        files = [f for f in _task_files(t) if _file_state(f) not in _CANCELED_FILE_STATES]
        done = sum(max(0, int(f.get("done") or 0)) for f in files)
        totals = [max(0, int(f.get("total") or 0)) for f in files]
        percent = task_percent(t)
    set_task(task_id, overall_done=done, overall_total=sum(totals) if totals and all(totals) else None)
    return percent


def set_task(task_id: str, **kwargs: Any) -> None:
    changed = None
    completed = False
    persist = False
    with TASKS_LOCK:
        t = TASKS.get(task_id)
        if not t:
            return
        previous_state = str(getattr(t, "state", "") or "")
        previous_lifecycle = str(getattr(t, "lifecycle_state", "") or "")
        for k, v in kwargs.items():
            setattr(t, k, v)
        if "state" in kwargs:
            t.lifecycle_state = task_lifecycle_for_state(t.state)
        current_state = str(getattr(t, "state", "") or "")
        completed = previous_state != "done" and current_state == "done"
        state_changed = "state" in kwargs and current_state != previous_state
        lifecycle_changed = str(getattr(t, "lifecycle_state", "") or "") != previous_lifecycle
        durable_change = any(k not in _PROGRESS_ONLY_KEYS for k in kwargs)
        now = time.monotonic()
        last = _LAST_PERSIST.get(task_id)
        if (
            state_changed
            or lifecycle_changed
            or completed
            or durable_change
            or last is None
            or now - last >= _PERSIST_INTERVAL_SECONDS
        ):
            persist = True
            _LAST_PERSIST[task_id] = now
        changed = t
    if changed is not None and persist:
        update_task_state(changed)
        if completed:
            try:
                _completion_notifier(changed)
            except Exception:
                pass


def get_task(task_id: str) -> Optional[Task]:
    with TASKS_LOCK:
        return TASKS.get(task_id)


def list_tasks() -> List[Task]:
    with TASKS_LOCK:
        return sorted(TASKS.values(), key=lambda x: x.created, reverse=True)


def list_tasks_for_user(user_id: str) -> List[Task]:
    clean_user_id = str(user_id or "").strip()
    with TASKS_LOCK:
        return sorted(
            [t for t in TASKS.values() if str(getattr(t, "owner_user_id", "") or "").strip() == clean_user_id],
            key=lambda x: x.created,
            reverse=True,
        )


def _task_from_persisted_row(row: Any) -> Task | None:
    try:
        payload = json.loads(str(row["state_json"] or "{}"))
    except (TypeError, ValueError, KeyError):
        payload = {}
    if not isinstance(payload, dict):
        payload = {}
    task_id = str(payload.get("id") or row["task_id"] or "").strip()
    if not task_id:
        return None
    task = Task(
        id=task_id,
        title=str(payload.get("title") or row["title"] or "Task"),
        magnet=str(payload.get("magnet") or ""),
        task_dir=str(payload.get("task_dir") or row["task_dir"] or ""),
        owner_user_id=str(payload.get("owner_user_id") or row["owner_user_id"] or row["owner"] or ""),
        source=str(payload.get("source") or row["source"] or "debrid"),
        state=str(payload.get("state") or "queued"),
        message=str(payload.get("message") or ""),
    )
    for field_name in Task.__dataclass_fields__:
        if field_name in {"pause_event", "cancel_event"} or field_name not in payload:
            continue
        try:
            setattr(task, field_name, payload[field_name])
        except Exception:
            continue
    task.__post_init__()
    if task.paused or task.state == "paused":
        task.pause_event.set()
    return task


def restore_persisted_tasks() -> list[Task]:
    """Load prior attempts and explicitly interrupt work that died with the process."""
    with database(write=False) as conn:
        rows = conn.execute("SELECT * FROM tasks ORDER BY created_at, task_id").fetchall()
    restored: list[Task] = []
    for row in rows:
        task = _task_from_persisted_row(row)
        if task is None:
            continue
        if task_lifecycle_for_state(task.state) == "active":
            task.state = "interrupted"
            task.lifecycle_state = "interrupted"
            task.interrupted_at = time.time()
            task.message = "Interrupted when DebriPod last stopped. Restart to begin a new attempt."
            update_task_state(task)
        with TASKS_LOCK:
            TASKS[task.id] = task
        restored.append(task)
    return restored


def restart_task_attempt(task_id: str) -> Task | None:
    """Clone a non-active task into a new attempt without touching old artifacts."""
    with TASKS_LOCK:
        previous = TASKS.get(str(task_id or ""))
        if previous is None or task_lifecycle_for_state(previous.state) == "active":
            return None
        new_id = uuid.uuid4().hex
        old_dir = str(previous.task_dir or "").strip()
        if old_dir:
            parent = os.path.dirname(old_dir)
            base = os.path.basename(old_dir.rstrip("\\/")) or "task"
            task_dir = os.path.join(parent, f"{base}-attempt-{int(previous.attempt or 1) + 1}-{new_id[:6]}")
        else:
            task_dir = ""
        clone = Task(
            id=new_id,
            title=previous.title,
            magnet=previous.magnet,
            task_dir=task_dir,
            owner_user_id=previous.owner_user_id,
            source=previous.source,
            state="queued",
            message=f"Restart queued (attempt {int(previous.attempt or 1) + 1})",
            debrid_provider=previous.debrid_provider,
            debrid_task_id=previous.debrid_task_id,
            debrid_selected_file_ids=list(previous.debrid_selected_file_ids or []),
            source_url=previous.source_url,
            origin_client_id=previous.origin_client_id,
            attempt=int(previous.attempt or 1) + 1,
            previous_task_id=previous.id,
            slsk_user=previous.slsk_user,
            slsk_directory=previous.slsk_directory,
        )
        clone.debrid_files = [
            {**dict(item), "done": 0, "speed": 0.0, "state": "queued", "error": "", "paused": False, "canceled": False, "out_path": ""}
            for item in list(previous.debrid_files or []) if isinstance(item, dict)
        ]
        clone.youtube_files = [
            {**dict(item), "done": 0, "speed": 0.0, "state": "queued", "error": "", "paused": False, "canceled": False, "out_path": ""}
            for item in list(previous.youtube_files or []) if isinstance(item, dict)
        ]
        clone.slsk_files = []
        for item in list(previous.slsk_files or []):
            if not isinstance(item, dict):
                continue
            copied = {**dict(item), "done": 0, "speed": 0.0, "state": "queued", "error": "", "paused": False, "canceled": False}
            old_local = str(copied.get("local_path") or "")
            if old_dir and old_local and old_local.startswith(old_dir):
                copied["local_path"] = task_dir + old_local[len(old_dir):]
            clone.slsk_files.append(copied)
        TASKS[clone.id] = clone
    return clone


def task_belongs_to_user(task_id: str, user_id: str) -> bool:
    clean_user_id = str(user_id or "").strip()
    with TASKS_LOCK:
        t = TASKS.get(task_id)
        return bool(t and str(getattr(t, "owner_user_id", "") or "").strip() == clean_user_id)


def cancel_task(task_id: str) -> bool:
    with TASKS_LOCK:
        t = TASKS.get(task_id)
        if not t:
            return False
        if t.state in {"done", "error", "canceled"}:
            return True
        t.cancel_event.set()
        src = (t.source or "debrid").lower()
        if src != "soulseek" and t.state == "paused" and task_id not in _RUNNING_WORKERS:
            # Every file left was paused, so no worker is around to finish this.
            t.state = "canceled"
            t.message = "Canceled"
            t.lifecycle_state = "canceled"
        else:
            t.state = "canceling"
            t.message = "Cancel requested"

    if src == "soulseek":
        svc = _soulseek_service_for_task(t)
        if svc:
            try:
                svc.abort_task(task_id)
            except Exception:
                pass
    return True


def pause_task(task_id: str) -> bool:
    with TASKS_LOCK:
        t = TASKS.get(task_id)
        if not t:
            return False
        if t.state in {"done", "canceled"}:
            return True
        if not t.paused:
            t.paused = True
            t.pause_event.set()
            t.pre_pause_state = t.state or ""
            t.pre_pause_message = t.message or ""
            t.state = "paused"
            t.message = "Paused"
        src = (t.source or "debrid").lower()

    if src == "soulseek":
        svc = _soulseek_service_for_task(t)
        if svc:
            try:
                svc.pause_task(task_id)
            except Exception:
                pass
    return True


def resume_task(task_id: str) -> bool:
    with TASKS_LOCK:
        t = TASKS.get(task_id)
        if not t:
            return False
        if t.state in {"canceled", "canceling"}:
            return True
        was_paused = t.paused or t.state == "paused"
        t.paused = False
        t.pause_event.clear()
        # Resuming a task resumes everything in it, also files paused one by one.
        resumed = [_resume_file_locked(t, f) for f in _task_files(t)]
        if not was_paused and not any(resumed):
            return True
        prev_state = (t.pre_pause_state or "").strip()
        prev_msg = (t.pre_pause_message or "").strip()
        if t.state == "paused":
            t.state = prev_state if prev_state and prev_state != "paused" else "downloading"
            t.message = prev_msg if prev_msg and prev_msg != "Paused" else "Resumed"
            t.lifecycle_state = task_lifecycle_for_state(t.state)
        src = (t.source or "debrid").lower()

    if src == "soulseek":
        svc = _soulseek_service_for_task(t)
        if svc:
            try:
                svc.resume_task(task_id)
            except Exception:
                pass
    else:
        _start_worker(task_id, src)
    return True


def _resume_file_locked(t: Task, entry: Dict[str, Any]) -> bool:
    """Lift a file's pause; True if it was waiting. Call with TASKS_LOCK held."""
    _file_control_locked(t, entry)["paused"] = False
    entry["paused"] = False
    if _file_state(entry) != "paused":
        return False
    entry["state"] = "queued"
    return True


def _resume_one_file(t: Task, file_id: str) -> None:
    with TASKS_LOCK:
        whole_task_paused = t.paused
        for entry in _task_files(t):
            if first_identifier(entry, "file_id", "id") == file_id:
                _resume_file_locked(t, entry)
            elif whole_task_paused and _file_state(entry) not in _CANCELED_FILE_STATES | {"complete", "failed"}:
                # Only this file was asked for: the rest stay paused one by one.
                _file_control_locked(t, entry)["paused"] = True
                entry.update(paused=True, state="paused", speed=0.0)
        if whole_task_paused:
            t.paused = False
            t.pause_event.clear()
        if t.state == "paused":
            t.state = "downloading"
            t.message = "Resumed"
            t.lifecycle_state = task_lifecycle_for_state(t.state)


def _get_file_control(task_id: str, file_id: str) -> Dict[str, Any]:
    task_id = normalize_identifier(task_id) or ""
    file_id = normalize_identifier(file_id) or ""
    with TASKS_LOCK:
        t = TASKS.get(task_id)
        if not t:
            return {}
        ctl = t.file_controls.get(file_id) if isinstance(t.file_controls, dict) else None
        return dict(ctl or {})


def _set_file_control(task_id: str, file_id: str, **kwargs: Any) -> None:
    task_id = normalize_identifier(task_id) or ""
    file_id = normalize_identifier(file_id) or ""
    with TASKS_LOCK:
        t = TASKS.get(task_id)
        if not t:
            return
        if not isinstance(t.file_controls, dict):
            t.file_controls = {}
        cur = t.file_controls.get(file_id) or {}
        if not isinstance(cur, dict):
            cur = {}
        cur.update(kwargs)
        t.file_controls[file_id] = cur


def _update_task_file_entry(task_id: str, which: str, file_id: str, **kwargs: Any) -> None:
    task_id = normalize_identifier(task_id) or ""
    normalized_file_id = normalize_identifier(file_id)
    with TASKS_LOCK:
        t = TASKS.get(task_id)
        if not t:
            return
        lst = getattr(t, which, None)
        if not isinstance(lst, list):
            return
        for f in lst:
            try:
                if first_identifier(f, "file_id", "id") == normalized_file_id:
                    f.update(kwargs)
                    break
            except Exception:
                continue


# (control flags, entry updates) for each file action; shared by soulseek and debrid/youtube.
_FILE_ACTIONS = {
    "pause": (dict(paused=True, canceled=False), dict(paused=True, state="paused", speed=0.0)),
    "cancel": (dict(canceled=True), dict(canceled=True, state="canceled")),
    "retry": (dict(paused=False, canceled=False), dict(paused=False, canceled=False, done=0, speed=0.0, error="", state="queued")),
}


def task_file_action(task_id: str, file_id: str, action: str) -> bool:
    action = (action or "").strip().lower()
    task_id = normalize_identifier(task_id) or ""
    file_id = normalize_identifier(file_id) or ""
    if not task_id or not file_id or action not in {"pause", "resume", "cancel", "retry"}:
        return False

    with TASKS_LOCK:
        t = TASKS.get(task_id)
        if not t:
            return False
        src = (t.source or "debrid").lower()
        state = next((_file_state(f) for f in _task_files(t) if first_identifier(f, "file_id", "id") == file_id), "")

    # A finished file has nothing to stop, and resuming it would download it again.
    if (action in {"pause", "cancel"} and state == "complete") or (
        action == "pause" and state in _CANCELED_FILE_STATES | {"failed"}
    ):
        return True
    if action == "resume":
        _resume_one_file(t, file_id)
    else:
        control, update = _FILE_ACTIONS[action]
        _set_file_control(task_id, file_id, **control)
        _update_task_file_entry(task_id, _files_field(src), file_id, **update)

    if src == "soulseek":
        if action == "retry" and t.state in {"done", "error", "canceled"}:
            # Finished tasks are no longer polled, so the retry would go unseen.
            t.cancel_event.clear()
            set_task(task_id, state="downloading", message="Soulseek downloading", downloads_complete=False)
        svc = _soulseek_service_for_task(t)
        if svc:
            try:
                getattr(svc, f"{action}_file")(task_id, file_id)
            except Exception:
                pass
        return True

    if action == "retry":
        with TASKS_LOCK:
            if t.state == "canceled":
                t.cancel_event.clear()
        _start_worker(task_id, src)
    elif action == "resume":
        _start_worker(task_id, src)
    elif action == "cancel":
        with TASKS_LOCK:
            # Without a worker nothing else would notice that the task is over.
            unattended = t.state == "paused" and task_id not in _RUNNING_WORKERS
        if unattended:
            _start_worker(task_id, src)
    return True


def _json_safe(v: Any, depth: int = 0) -> Any:
    if depth > 6:
        return str(v)
    if v is None or isinstance(v, (str, int, float, bool)):
        return v
    if isinstance(v, (list, tuple, set)):
        return [_json_safe(x, depth + 1) for x in list(v)]
    if isinstance(v, dict):
        out: Dict[str, Any] = {}
        for k, val in v.items():
            try:
                ks = str(k)
            except Exception:
                ks = "key"
            out[ks] = _json_safe(val, depth + 1)
        return out
    try:
        return str(v)
    except Exception:
        return "<?>"


_PATH_FIELD_NAMES = {"task_dir", "local_path", "incoming_path", "out_path", "path", "abs_path"}


def _display_path(value: Any) -> str:
    s = str(value or "")
    if not s:
        return ""
    return os.path.basename(s.rstrip("\\/")) or s


def _redact_paths(v: Any, depth: int = 0) -> Any:
    if depth > 6:
        return _json_safe(v, depth)
    if isinstance(v, list):
        return [_redact_paths(x, depth + 1) for x in v]
    if isinstance(v, dict):
        out: Dict[str, Any] = {}
        for k, val in v.items():
            key = str(k)
            if key in _PATH_FIELD_NAMES:
                out[key] = _display_path(val)
            else:
                out[key] = _redact_paths(val, depth + 1)
        return out
    return _json_safe(v, depth)


def task_public_dict(t: Task) -> dict:
    return {
        "id": t.id,
        "title": t.title,
        "task_dir": _display_path(t.task_dir),
        "created": t.created,
        "paused": bool(getattr(t, "paused", False)),
        "state": t.state,
        "lifecycle_state": getattr(t, "lifecycle_state", task_lifecycle_for_state(t.state)),
        "attempt": int(getattr(t, "attempt", 1) or 1),
        "previous_task_id": str(getattr(t, "previous_task_id", "") or ""),
        "message": t.message,
        "debrid_provider": getattr(t, "debrid_provider", ""),
        "debrid_task_id": getattr(t, "debrid_task_id", None),
        "source": t.source,
        "origin_client_id": getattr(t, "origin_client_id", ""),
        "overall_percent": task_percent(t),
        "overall_done": int(t.overall_done or 0),
        "overall_total": (int(t.overall_total) if t.overall_total is not None else None),
        "slsk_user": t.slsk_user,
        "slsk_directory": t.slsk_directory,
        "slsk_files": _redact_paths(list(t.slsk_files or [])),
        "debrid_files": _redact_paths(list(getattr(t, "debrid_files", []) or [])),
        "youtube_files": _redact_paths(list(getattr(t, "youtube_files", []) or [])),
        "downloaded_files": [_display_path(p) for p in list(t.downloaded_files or [])],
        "current_file": _display_path(t.current_file),
        "current_done": int(t.current_done or 0),
        "current_total": (int(t.current_total) if t.current_total is not None else None),
        "downloads_complete": bool(t.downloads_complete),
    }


def clear_task(task_id: str) -> bool:
    task_id = (task_id or "").strip()
    if not task_id:
        return False

    src = "debrid"
    with TASKS_LOCK:
        t = TASKS.get(task_id)
        if not t:
            return False
        src = (t.source or "debrid").lower()
        if t.state not in ("done", "error", "canceled"):
            try:
                t.cancel_event.set()
            except Exception:
                pass
        TASKS.pop(task_id, None)
        _LAST_PERSIST.pop(task_id, None)

    if src == "soulseek":
        svc = _soulseek_service_for_task(t)
        if svc:
            try:
                svc.abort_task(task_id)
            except Exception:
                pass

    return True


def clear_all_tasks(user_id: str | None = None) -> None:
    slsk_tasks: List[Task] = []
    clean_user_id = str(user_id or "").strip()
    with TASKS_LOCK:
        for t in list(TASKS.values()):
            if user_id is not None and str(getattr(t, "owner_user_id", "") or "").strip() != clean_user_id:
                continue
            if t.state not in ("done", "error", "canceled"):
                try:
                    t.cancel_event.set()
                except Exception:
                    pass
            if (t.source or "").lower() == "soulseek":
                slsk_tasks.append(t)
            TASKS.pop(t.id, None)
            _LAST_PERSIST.pop(t.id, None)

    if slsk_tasks:
        for task in slsk_tasks:
            svc = _soulseek_service_for_task(task)
            if svc:
                try:
                    svc.abort_task(task.id)
                except Exception:
                    pass
