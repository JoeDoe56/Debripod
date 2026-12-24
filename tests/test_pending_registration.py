from __future__ import annotations

import asyncio
from types import SimpleNamespace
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


def test_register_options_for_pending_registration_uses_that_user(monkeypatch, tmp_path):
    monkeypatch.setenv("DEBRIPOD_DATABASE", str(tmp_path / "pending-options.sqlite3"))
    _patch_user(monkeypatch, "u-dana", "dana")
    monkeypatch.setattr(auth, "_webauthn_available", lambda: True)
    monkeypatch.setattr(auth, "passkeys_for_user", lambda uid, **kw: [])
    raw = login_tokens.issue("u-dana")

    async def scenario():
        client = TestClient(TestServer(_app()))
        await client.start_server()
        try:
            assert (await client.post("/api/auth/token/verify", json={"token": raw})).status == 200
            csrf = (await (await client.get("/api/auth/bootstrap?mode=login")).json())["csrf_token"]
            options = await client.post("/api/auth/passkey/register/options", json={}, headers={"X-CSRF-Token": csrf})
            assert options.status == 200
            assert "dana" in await options.text()
        finally:
            await client.close()

    asyncio.run(scenario())


def test_pending_session_is_refused_on_library_and_client_state(monkeypatch, tmp_path):
    monkeypatch.setenv("DEBRIPOD_DATABASE", str(tmp_path / "pending-closed.sqlite3"))
    _patch_user(monkeypatch, "u-eve", "eve")
    raw = login_tokens.issue("u-eve")

    async def scenario():
        client = TestClient(TestServer(_app()))
        await client.start_server()
        try:
            assert (await client.post("/api/auth/token/verify", json={"token": raw})).status == 200
            for path in ("/api/library/config", "/api/client-state"):
                response = await client.get(path)
                assert response.status == 401, path
        finally:
            await client.close()

    asyncio.run(scenario())


def test_register_verify_returns_a_logged_in_session_cookie(monkeypatch, tmp_path):
    monkeypatch.setenv("DEBRIPOD_DATABASE", str(tmp_path / "pending-register-verify.sqlite3"))
    _patch_user(monkeypatch, "u-fred", "fred")
    monkeypatch.setattr(auth, "_webauthn_available", lambda: True)
    monkeypatch.setattr(auth, "passkeys_for_user", lambda uid, **kw: [])
    monkeypatch.setattr(auth, "pop_passkey_challenge", lambda cid, action="": {"user_id": "u-fred", "challenge": {"challenge": "Yw"}})
    monkeypatch.setattr(
        auth,
        "verify_registration_response",
        lambda **kw: SimpleNamespace(credential_id=b"c1", credential_public_key=b"k1", sign_count=0, aaguid=""),
    )
    monkeypatch.setattr(auth, "save_user_passkey", lambda **kw: None)
    raw = login_tokens.issue("u-fred")

    async def scenario():
        client = TestClient(TestServer(_app()))
        await client.start_server()
        try:
            verified = await client.post("/api/auth/token/verify", json={"token": raw})
            assert verified.status == 200
            cookie = verified.cookies["debripod_session"].value
            cookies = {"Cookie": f"debripod_session={cookie}"}
            csrf = (await (await client.get("/api/auth/bootstrap?mode=login", headers=cookies)).json())["csrf_token"]
            done = await client.post(
                "/api/auth/passkey/register/verify",
                json={"challenge_id": "cid", "credential": {}},
                headers={**cookies, "X-CSRF-Token": csrf},
            )
            assert done.status == 200, await done.text()
            rotated = done.cookies["debripod_session"].value
            assert rotated != cookie
            status = await (await client.get("/api/auth/status", headers={"Cookie": f"debripod_session={rotated}"})).json()
            assert status["logged_in"] is True
            assert status["username"] == "fred"
        finally:
            await client.close()

    asyncio.run(scenario())


def test_unknown_session_cookie_is_logged_out_without_deleting_the_cookie(monkeypatch, tmp_path):
    monkeypatch.setenv("DEBRIPOD_DATABASE", str(tmp_path / "unknown-cookie.sqlite3"))
    _patch_user(monkeypatch, "u-gil", "gil")

    async def scenario():
        client = TestClient(TestServer(_app()))
        await client.start_server()
        try:
            response = await client.get(
                "/api/auth/status",
                headers={"Cookie": "debripod_session=not-a-real-session"},
            )
            assert response.status == 401
            assert (await response.json())["ok"] is False
            set_cookie = response.headers.getall("Set-Cookie", [])
            assert not any(value.startswith("debripod_session=\"\"") or "expires=Thu, 01 Jan 1970" in value for value in set_cookie)
        finally:
            await client.close()

    asyncio.run(scenario())


def test_passkey_login_counts_as_recent_reauthentication(monkeypatch, tmp_path):
    # Adding another passkey (and deleting the account) needs a recent passkey sign-in.
    monkeypatch.setenv("DEBRIPOD_DATABASE", str(tmp_path / "passkey-login-recent.sqlite3"))
    _patch_user(monkeypatch, "u-hal", "hal")
    monkeypatch.setattr(auth, "_webauthn_available", lambda: True)
    monkeypatch.setattr(auth, "passkeys_for_user", lambda uid, **kw: [])
    monkeypatch.setattr(auth, "pop_passkey_challenge", lambda cid, action="": {"challenge": {"challenge": "Yw"}})
    monkeypatch.setattr(auth, "passkey_by_credential_id", lambda cid: {"user_id": "u-hal", "public_key": "AA", "sign_count": 0})
    monkeypatch.setattr(auth, "verify_authentication_response", lambda **kw: SimpleNamespace(new_sign_count=1))
    monkeypatch.setattr(auth, "update_passkey_sign_count", lambda cid, n: None)

    async def scenario():
        client = TestClient(TestServer(_app()))
        await client.start_server()
        try:
            signed_in = await client.post("/api/auth/passkey/login/verify", json={"challenge_id": "cid", "credential": {"id": "c1"}})
            assert signed_in.status == 200, await signed_in.text()
            cookies = {"Cookie": f"debripod_session={signed_in.cookies['debripod_session'].value}"}
            csrf = (await (await client.get("/api/auth/bootstrap?mode=login", headers=cookies)).json())["csrf_token"]
            options = await client.post("/api/auth/passkey/register/options", json={}, headers={**cookies, "X-CSRF-Token": csrf})
            assert options.status == 200, await options.text()
        finally:
            await client.close()

    asyncio.run(scenario())
