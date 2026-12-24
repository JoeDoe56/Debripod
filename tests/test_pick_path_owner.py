from __future__ import annotations

import asyncio

from debripod import runtime_routes
from debripod.auth import UserContext


class _Req:
    method = "POST"

    def __init__(self, body):
        self._body = body

    async def json(self):
        return self._body


def _as(monkeypatch, role):
    monkeypatch.setattr(runtime_routes, "current_user", lambda request: UserContext("u1", "someone", role))


def _record_picker(monkeypatch):
    calls = []
    monkeypatch.setattr(runtime_routes, "pick_system_path", lambda kind: calls.append(kind) or "/srv/music")
    return calls


def test_pick_path_is_forbidden_for_non_owner(monkeypatch):
    calls = _record_picker(monkeypatch)
    _as(monkeypatch, "user")
    response = asyncio.run(runtime_routes.api_settings_pick_path(_Req({"kind": "directory"})))
    assert response.status == 403
    assert calls == []


def test_pick_path_still_opens_picker_for_owner(monkeypatch):
    calls = _record_picker(monkeypatch)
    _as(monkeypatch, "owner")
    response = asyncio.run(runtime_routes.api_settings_pick_path(_Req({"kind": "directory"})))
    assert response.status == 200
    assert calls == ["directory"]
