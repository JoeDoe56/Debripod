from __future__ import annotations

import asyncio

import pytest
from aiohttp import web

from debripod import runtime_routes

KEY = "/cache/art/rootx/track.jpg|300"


class _Req:
    method = "POST"

    def __init__(self, body):
        self._body = body

    async def json(self):
        return self._body


def _post(body):
    return asyncio.run(runtime_routes.api_library_palette(_Req(body)))


def _record_saves(monkeypatch):
    saved = []
    monkeypatch.setattr(runtime_routes, "save_palette", lambda *a, **k: saved.append((a, k)))
    return saved


def test_palette_post_without_root_access_is_not_found(monkeypatch):
    saved = _record_saves(monkeypatch)
    monkeypatch.setattr(runtime_routes, "_request_root_by_id", lambda request, root_id: None)
    with pytest.raises(web.HTTPNotFound):
        _post({"key": KEY, "palette": {"a": 1}, "root_id": ""})
    assert saved == []


def test_palette_post_by_owner_of_root_is_saved(monkeypatch):
    saved = _record_saves(monkeypatch)
    monkeypatch.setattr(runtime_routes, "_request_root_by_id", lambda request, root_id: {"id": root_id} if root_id == "rootx" else None)
    response = _post({"key": KEY, "palette": {"a": 1}, "root_id": ""})
    assert response.status == 200
    assert len(saved) == 1


def test_palette_post_root_id_must_match_key_root(monkeypatch):
    saved = _record_saves(monkeypatch)
    monkeypatch.setattr(runtime_routes, "_request_root_by_id", lambda request, root_id: {"id": root_id})
    with pytest.raises(web.HTTPNotFound):
        _post({"key": KEY, "palette": {"a": 1}, "root_id": "other"})
    assert saved == []
