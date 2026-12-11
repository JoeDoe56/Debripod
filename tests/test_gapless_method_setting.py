"""Gapless settings: method is regular|hls, and /api/library/config reads the user's saved settings."""
from __future__ import annotations

import asyncio
from types import SimpleNamespace

from aiohttp import web
from aiohttp.test_utils import TestClient, TestServer

import debripod.runtime_routes as rr
from debripod.runtime_routes import USER_RUNTIME_KEY
from debripod.settings import DEFAULT_APP_SETTINGS, normalize_settings


def test_gapless_method_defaults_to_regular_and_only_accepts_known_values():
    assert DEFAULT_APP_SETTINGS["GAPLESS_METHOD"] == "regular"
    assert normalize_settings({"GAPLESS_METHOD": "HLS"})["GAPLESS_METHOD"] == "hls"
    assert normalize_settings({"GAPLESS_METHOD": "regular"})["GAPLESS_METHOD"] == "regular"
    assert normalize_settings({"GAPLESS_METHOD": "bogus"})["GAPLESS_METHOD"] == "regular"


def _config_for(monkeypatch, settings):
    monkeypatch.setattr(rr, "_library_config_roots", lambda uid: ([], {}))

    @web.middleware
    async def as_user(request, handler):
        request[USER_RUNTIME_KEY] = SimpleNamespace(user_id="u1", settings_scope="u1", lastfm=None, settings=settings)
        return await handler(request)

    async def scenario():
        app = web.Application(middlewares=[as_user])
        app.router.add_get("/api/library/config", rr.api_library_config)
        async with TestClient(TestServer(app)) as client:
            resp = await client.get("/api/library/config")
            return await resp.json()

    return asyncio.run(scenario())


def test_config_uses_saved_user_settings_not_startup_globals(monkeypatch):
    monkeypatch.setattr(rr, "ENABLE_GAPLESS_PLAYBACK", False, raising=False)
    body = _config_for(monkeypatch, {"PRELOAD_NEXT_FOR_GAPLESS": True, "ENABLE_GAPLESS_PLAYBACK": True, "GAPLESS_METHOD": "hls"})
    assert body["preload_enabled"] is True
    assert body["gapless_enabled"] is True
    assert body["gapless_method"] == "hls"


def test_config_gapless_requires_preload_and_method_falls_back(monkeypatch):
    body = _config_for(monkeypatch, {"PRELOAD_NEXT_FOR_GAPLESS": False, "ENABLE_GAPLESS_PLAYBACK": True, "GAPLESS_METHOD": "weird"})
    assert body["preload_enabled"] is False
    assert body["gapless_enabled"] is False
    assert body["gapless_method"] == "regular"
