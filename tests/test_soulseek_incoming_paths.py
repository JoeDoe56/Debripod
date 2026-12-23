"""Two albums that both contain cover.jpg must never get each other's file."""
import asyncio
import os
import threading
from types import SimpleNamespace

from debripod.Services import soulseek


def test_same_named_files_get_their_own_incoming_folder(tmp_path):
    from aioslsk.client import SoulSeekClient
    from aioslsk.settings import CredentialsSettings, Settings

    settings = Settings(credentials=CredentialsSettings(username="u", password="p"))
    settings.shares.download = str(tmp_path)
    client = SoulSeekClient(settings)
    client.shares.naming_strategies = [soulseek._SlskOwnFolderNaming()]
    first = os.path.join(*client.shares.calculate_download_path("music\\Floor\\cover.jpg"))
    second = os.path.join(*client.shares.calculate_download_path("music\\Nemo\\cover.jpg"))
    assert first != second
    for path in (first, second):
        assert os.path.basename(path) == "cover.jpg"
        assert soulseek._slsk_in_own_folder(path, str(tmp_path))


def test_incoming_path_is_never_guessed_from_the_name(tmp_path):
    shared = str(tmp_path / "cover.jpg")
    own = str(tmp_path / "abc" / "cover.jpg")
    waiting = SimpleNamespace(local_path=None)
    assert soulseek._slsk_incoming_path(waiting, shared, str(tmp_path)) == ""
    assert soulseek._slsk_incoming_path(None, shared, str(tmp_path)) == ""
    assert soulseek._slsk_incoming_path(None, own, str(tmp_path)) == own
    assert soulseek._slsk_incoming_path(SimpleNamespace(local_path=own), shared, str(tmp_path)) == own


def test_poll_does_not_take_another_albums_cover(tmp_path, monkeypatch):
    incoming, downloads = tmp_path / "incoming", tmp_path / "downloads"
    nemo_file = incoming / "abc" / "cover.jpg"
    nemo_file.parent.mkdir(parents=True)
    nemo_file.write_bytes(b"n" * 20)
    (incoming / "cover.jpg").write_bytes(b"x" * 30)  # left by an older version

    def task(name, size):
        return SimpleNamespace(
            id=name, source="soulseek", owner_user_id="me", state="downloading", paused=False,
            cancel_event=threading.Event(), pause_event=threading.Event(), slsk_user="peer",
            slsk_directory="music\\" + name,
            slsk_files=[{"file_id": name, "user": "peer", "remote_path": f"music\\{name}\\cover.jpg",
                         "size": size, "incoming_path": str(incoming / "cover.jpg")}])

    def transfer(name, state, local_path, size):
        return SimpleNamespace(
            username="peer", remote_path=f"music\\{name}\\cover.jpg", local_path=local_path, filesize=size,
            direction=SimpleNamespace(name="DOWNLOAD"), state=SimpleNamespace(name=state))

    tasks = {"Floor": task("Floor", 30), "Nemo": task("Nemo", 20)}
    stop = threading.Event()

    def set_task(task_id, **fields):
        for key, value in fields.items():
            setattr(tasks[task_id], key, value)
        if "state" in fields:
            stop.set()

    monkeypatch.setattr(soulseek, "TASKS", tasks)
    monkeypatch.setattr(soulseek, "set_task", set_task)
    monkeypatch.setattr(soulseek, "_get_file_control", lambda *_: {})
    service = object.__new__(soulseek.SoulseekService)
    service.user_id = "me"
    service.incoming_dir, service.download_dir = str(incoming), str(downloads)
    service._stop = stop
    service._client = SimpleNamespace(transfers=SimpleNamespace(transfers=[
        transfer("Floor", "QUEUED", None, 30),
        transfer("Nemo", "COMPLETE", str(nemo_file), 20),
    ]))
    asyncio.run(asyncio.wait_for(service._poll_transfers_loop(), 10))

    floor, nemo = tasks["Floor"].slsk_files[0], tasks["Nemo"].slsk_files[0]
    assert (floor["state"], floor["done"]) == ("queued", 0)
    assert not os.path.exists(floor["local_path"])
    assert nemo["state"] == "complete"
    assert os.path.getsize(nemo["local_path"]) == 20
    assert tasks["Nemo"].state == "done"
    assert not nemo_file.parent.exists()
