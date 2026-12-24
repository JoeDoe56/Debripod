import asyncio
import json

import pytest

from debripod.Services import ytdlp_runner


class _FakeProcess:
    def __init__(self, stdout: bytes = b"", stderr: bytes = b"", returncode: int = 0):
        self._stdout = stdout
        self._stderr = stderr
        self.returncode = returncode

    async def communicate(self):
        return self._stdout, self._stderr

    def kill(self):
        pass


def test_base_args_and_flat_json(monkeypatch):
    captured = {}

    async def fake_exec(*args, **kwargs):
        captured["args"] = list(args)
        return _FakeProcess(json.dumps({"entries": [{"id": "1"}]}).encode())

    monkeypatch.setattr(ytdlp_runner.asyncio, "create_subprocess_exec", fake_exec)
    ytdlp_runner.configure_ytdlp_runner(ytdlp_cmd_provider=lambda: "custom-ytdlp")
    assert asyncio.run(ytdlp_runner.run_flat_entries_async("https://example.test")) == [{"id": "1"}]
    assert captured["args"][0] == "custom-ytdlp"
    assert captured["args"][1:8] == ["--no-warnings", "--ignore-config", "--encoding", "utf-8", "--plugin-dirs", ytdlp_runner.plugin_root(), "--flat-playlist"]
    assert "--playlist-end" not in captured["args"] and "--max-downloads" not in captured["args"]


@pytest.mark.parametrize(("message", "category"), [("DRM protected", "drm"), ("geo restricted", "geo_restricted"), ("This video is private", "private_or_deleted")])
def test_error_classification(monkeypatch, message, category):
    async def fake_exec(*args, **kwargs):
        return _FakeProcess(b"", message.encode(), returncode=1)

    monkeypatch.setattr(ytdlp_runner.asyncio, "create_subprocess_exec", fake_exec)
    with pytest.raises(ytdlp_runner.YtdlpError) as raised:
        asyncio.run(ytdlp_runner.run_json_async("x"))
    assert raised.value.category == category
