from __future__ import annotations

import asyncio
import time

from aiohttp import web
from aiohttp.test_utils import TestClient, TestServer

from debripod import auth
from debripod.factory import session_middleware
from debripod.storage import login_tokens


def _patch_user(monkeypatch, user_id: str, username: str) -> None:
    user = {"user_id": user_id, "username": username, "role": "user", "password_hash": ""}
    monkeypatch.setattr(auth, "_setup_needed", lambda: False)
    monkeypatch.setattr(auth.user_repository, "get_user_by_id", lambda uid: user if uid == user_id else None)


def _app() -> web.Application:
    app = web.Application(middlewares=[session_middleware, auth.auth_middleware])
    auth.register_auth_routes(app)
    return app


def test_register_options_needs_a_session_and_accepts_pending_registration(monkeypatch, tmp_path):
    monkeypatch.setenv("DEBRIPOD_DATABASE", str(tmp_path / "pending.sqlite3"))
    _patch_user(monkeypatch, "u-bob", "bob")
    raw = login_tokens.issue("u-bob")

    async def scenario():
        client = TestClient(TestServer(_app()))
        await client.start_server()
        try:
            anonymous = await client.post("/api/auth/passkey/register/options", json={})
            assert anonymous.status == 401
            verified = await client.post("/api/auth/token/verify", json={"token": raw})
            assert verified.status == 200
            pending = await client.post("/api/auth/passkey/register/options", json={})
            assert pending.status != 401
        finally:
            await client.close()

    asyncio.run(scenario())


def test_pending_registration_expires(monkeypatch, tmp_path):
    monkeypatch.setenv("DEBRIPOD_DATABASE", str(tmp_path / "pending-expiry.sqlite3"))
    _patch_user(monkeypatch, "u-carl", "carl")
    raw = login_tokens.issue("u-carl")

    async def scenario():
        client = TestClient(TestServer(_app()))
        await client.start_server()
        try:
            assert (await client.post("/api/auth/token/verify", json={"token": raw})).status == 200
            monkeypatch.setattr(auth, "_now", lambda: time.time() + auth.PENDING_REGISTRATION_SECONDS + 5)
            expired = await client.post("/api/auth/passkey/register/options", json={})
            assert expired.status == 401
        finally:
            await client.close()

    asyncio.run(scenario())
