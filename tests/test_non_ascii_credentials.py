"""Non-ASCII credentials are refused (401/403), never a 500 from compare_digest."""
from __future__ import annotations

import asyncio
import time
from types import SimpleNamespace

from aiohttp import web
from aiohttp.test_utils import TestClient, TestServer

from debripod import auth
from debripod import runtime_routes as rr


async def _statuses(app, requests):
    client = TestClient(TestServer(app))
    await client.start_server()
    try:
        out = []
        for method, path, headers in requests:
            response = await client.request(method, path, headers=headers)
            out.append(response.status)
        return out
    finally:
        await client.close()


def _ok_app(method, path, middlewares=()):
    app = web.Application(middlewares=list(middlewares))

    async def handler(request):
        return web.json_response({"ok": True})

    getattr(app.router, "add_" + method.lower())(path, handler)
    return app


def test_non_ascii_csrf_token_is_refused_with_403(monkeypatch):
    monkeypatch.setattr(auth, "_setup_needed", lambda: False)
    monkeypatch.setattr(auth, "_is_static_or_public_path", lambda request: False)
    monkeypatch.setattr(auth, "_is_logged_in", lambda request: True)
    monkeypatch.setattr(auth, "session_for", lambda request: {"csrf_token": "expected-token"})
    app = _ok_app("POST", "/api/thing", [auth.auth_middleware])
    bad, good = asyncio.run(_statuses(app, [
        ("POST", "/api/thing", {"X-CSRF-Token": "é…"}),
        ("POST", "/api/thing", {"X-CSRF-Token": "expected-token"}),
    ]))
    assert bad == 403
    assert good == 200


def test_non_ascii_mcp_bearer_is_refused_with_401(monkeypatch):
    monkeypatch.setattr(auth, "_mcp_enabled", lambda: True)
    monkeypatch.setattr(auth, "_security_config", lambda: {"MCP_TOKEN": "mcp-secret"})
    monkeypatch.setattr(auth, "user_repository", SimpleNamespace(list_users=lambda: [{"role": "owner"}]), raising=False)
    app = _ok_app("GET", "/mcp", [auth.auth_middleware])
    bad, good = asyncio.run(_statuses(app, [
        ("GET", "/mcp", {"Authorization": "Bearer é…"}),
        ("GET", "/mcp", {"Authorization": "Bearer mcp-secret"}),
    ]))
    assert bad == 401
    assert good == 200


def test_non_ascii_hls_identity_is_refused_without_crash():
    token = "hls-non-ascii-test"
    with rr._HLS_ACCESS_LOCK:
        rr._HLS_ACCESS[token] = ("owner-1", "root", "key-1", time.monotonic() + 60)
    try:
        assert rr._hls_access_allowed(token, "é…", "key-1") is False
        assert rr._hls_access_allowed(token, "owner-1", "é…") is False
    finally:
        with rr._HLS_ACCESS_LOCK:
            rr._HLS_ACCESS.pop(token, None)
