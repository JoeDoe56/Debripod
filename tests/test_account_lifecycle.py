from __future__ import annotations

import asyncio
import time
from types import SimpleNamespace

from aiohttp import web
from aiohttp.test_utils import TestClient, TestServer

from debripod import auth
from debripod.factory import SESSION_COOKIE, session_middleware
from debripod.Library.library_db import passkeys_for_user, save_user_passkey
from debripod.storage import login_tokens
from debripod.storage import sessions
from debripod.storage import users
from debripod.storage.account_deletion import delete_user_owned_data

DAY = 24 * 60 * 60


def _use_temp_db(monkeypatch, tmp_path):
    monkeypatch.setenv("DEBRIPOD_DATABASE", str(tmp_path / "lifecycle.sqlite3"))


def _save_session(token, user_id, username, *, recent):
    values = {"user_id": user_id, "username": username, "csrf_token": "csrf-token"}
    if recent:
        values["passkey_authenticated_at"] = time.time()
    sessions.save(token, values, max_age=3600)
    return token


def _add_passkey(user_id, credential_id):
    save_user_passkey(
        user_id=user_id,
        credential_id=credential_id,
        public_key="pk",
        sign_count=0,
        transports=[],
        aaguid="",
        device_label=credential_id,
    )


def _run(app_setup):
    async def scenario():
        app = web.Application(middlewares=[session_middleware, auth.auth_middleware])
        auth.register_auth_routes(app)
        client = TestClient(TestServer(app))
        await client.start_server()
        try:
            await app_setup(client)
        finally:
            await client.close()

    asyncio.run(scenario())


def _as(client, token):
    client.session.cookie_jar.update_cookies({SESSION_COOKIE: token})


def test_session_idle_expiry_rejects_after_30_days(monkeypatch, tmp_path):
    _use_temp_db(monkeypatch, tmp_path)
    t0 = int(time.time())
    sessions.save("tok-idle", {"user_id": "u1", "csrf_token": "c"}, max_age=365 * DAY, now=t0)
    # No load in between: an intermediate load would refresh last_seen and move the idle window.
    assert sessions.load("tok-idle", now=t0 + 31 * DAY) is None


def test_session_absolute_expiry_rejects_after_180_days_even_when_active(monkeypatch, tmp_path):
    _use_temp_db(monkeypatch, tmp_path)
    t0 = int(time.time())
    sessions.save("tok-abs", {"user_id": "u1", "csrf_token": "c"}, max_age=365 * DAY, now=t0)
    # Keep the session active every 20 days so only the absolute cap can expire it.
    for step in range(1, 9):
        assert sessions.load("tok-abs", now=t0 + step * 20 * DAY) is not None
    assert sessions.load("tok-abs", now=t0 + 181 * DAY) is None


def test_session_last_seen_is_throttled_to_once_per_hour(monkeypatch, tmp_path):
    _use_temp_db(monkeypatch, tmp_path)
    t0 = int(time.time())
    sessions.save("tok-touch", {"user_id": "u1", "csrf_token": "c"}, max_age=365 * DAY, now=t0)
    first = sessions.load("tok-touch", now=t0 + 10 * 60)
    assert first["last_seen_unix"] == t0  # within an hour: no write
    later = sessions.load("tok-touch", now=t0 + 2 * 60 * 60)
    assert later["last_seen_unix"] == t0 + 2 * 60 * 60  # past an hour: updated


def test_delete_user_owned_data_removes_login_tokens(monkeypatch, tmp_path):
    _use_temp_db(monkeypatch, tmp_path)
    login_tokens.issue("u-del")
    login_tokens.issue("u-keep")
    delete_user_owned_data("u-del")
    from debripod.storage.database import database

    with database() as conn:
        rows = conn.execute("SELECT user_id FROM login_tokens").fetchall()
    assert [r[0] for r in rows] == ["u-keep"]


def test_client_ip_uses_forwarded_for_only_from_trusted_loopback_proxy():
    from debripod.security import client_ip

    trusted = SimpleNamespace(remote="127.0.0.1", headers={"X-Forwarded-For": "203.0.113.5"})
    assert client_ip(trusted) == "203.0.113.5"
    # A client-supplied first entry is ignored; the proxy-appended last entry wins.
    spoofed = SimpleNamespace(remote="127.0.0.1", headers={"X-Forwarded-For": "198.51.100.7, 203.0.113.5"})
    assert client_ip(spoofed) == "203.0.113.5"
    untrusted = SimpleNamespace(remote="10.0.0.9", headers={"X-Forwarded-For": "203.0.113.5"})
    assert client_ip(untrusted) == "10.0.0.9"
    no_header = SimpleNamespace(remote="127.0.0.1", headers={})
    assert client_ip(no_header) == "127.0.0.1"


def test_failed_logins_are_capped_and_pruned(monkeypatch):
    monkeypatch.setattr(auth, "FAILED_LOGINS", {})
    monkeypatch.setattr(auth, "FAILED_LOGINS_MAX_ENTRIES", 3)
    for index in range(6):
        req = SimpleNamespace(remote=f"10.0.0.{index}", headers={})
        auth._login_failed(req, "token")
    assert len(auth.FAILED_LOGINS) <= 3


def test_logout_is_post_only_so_get_cannot_sign_out():
    app = web.Application()
    auth.register_auth_routes(app)
    methods = {
        route.method
        for route in app.router.routes()
        if getattr(route.resource, "canonical", "") == "/logout"
    }
    assert methods == {"POST"}


def test_passkey_revoke_requires_recent_auth(monkeypatch, tmp_path):
    _use_temp_db(monkeypatch, tmp_path)
    alice = users.create_user("alice", "", role="owner")
    _add_passkey(alice["user_id"], "cred-a")
    _add_passkey(alice["user_id"], "cred-b")

    async def scenario(client):
        _as(client, _save_session("tok-stale", alice["user_id"], "alice", recent=False))
        denied = await client.post("/api/auth/passkeys/revoke", json={"credential_id": "cred-a"}, headers={"X-CSRF-Token": "csrf-token"})
        assert denied.status == 400
        assert {p["credential_id"] for p in passkeys_for_user(alice["user_id"])} == {"cred-a", "cred-b"}

    _run(scenario)


def test_passkey_revoke_refuses_to_remove_last_active_passkey(monkeypatch, tmp_path):
    _use_temp_db(monkeypatch, tmp_path)
    alice = users.create_user("alice", "", role="owner")
    _add_passkey(alice["user_id"], "cred-a")
    _add_passkey(alice["user_id"], "cred-b")

    async def scenario(client):
        _as(client, _save_session("tok-recent", alice["user_id"], "alice", recent=True))
        first = await client.post("/api/auth/passkeys/revoke", json={"credential_id": "cred-a"}, headers={"X-CSRF-Token": "csrf-token"})
        assert first.status == 200
        last = await client.post("/api/auth/passkeys/revoke", json={"credential_id": "cred-b"}, headers={"X-CSRF-Token": "csrf-token"})
        assert last.status == 400
        assert (await last.json())["error"] == "Add another passkey before removing this one."
        assert {p["credential_id"] for p in passkeys_for_user(alice["user_id"])} == {"cred-b"}

    _run(scenario)


def test_ownership_transfer_requires_recent_auth(monkeypatch, tmp_path):
    _use_temp_db(monkeypatch, tmp_path)
    alice = users.create_user("alice", "", role="owner")
    bob = users.create_user("bob", "", role="user")

    async def scenario(client):
        _as(client, _save_session("tok-owner-stale", alice["user_id"], "alice", recent=False))
        denied = await client.post("/api/auth/ownership/transfer", json={"user_id": bob["user_id"]}, headers={"X-CSRF-Token": "csrf-token"})
        assert denied.status == 400
        assert users.get_user_by_id(alice["user_id"])["role"] == "owner"
        assert users.get_user_by_id(bob["user_id"])["role"] == "user"

    _run(scenario)


def test_passkey_login_verify_is_locked_after_repeated_failures(monkeypatch, tmp_path):
    _use_temp_db(monkeypatch, tmp_path)
    monkeypatch.setattr(auth, "FAILED_LOGINS", {})
    monkeypatch.setattr(auth, "_webauthn_available", lambda: True)
    req = SimpleNamespace(remote="127.0.0.1", headers={})
    for _ in range(auth.FAILED_LOGINS_LOCKOUT_AFTER):
        auth._login_failed(req, "passkey")

    async def scenario(client):
        locked = await client.post("/api/auth/passkey/login/verify", json={"challenge_id": "missing", "credential": {}})
        assert locked.status == 429

    _run(scenario)


def test_get_logout_does_not_sign_out(monkeypatch, tmp_path):
    _use_temp_db(monkeypatch, tmp_path)
    alice = users.create_user("alice", "", role="owner")

    async def scenario(client):
        token = _save_session("tok-get-logout", alice["user_id"], "alice", recent=True)
        _as(client, token)
        resp = await client.get("/logout", allow_redirects=False)
        assert resp.status == 405
        assert sessions.load(token) is not None

    _run(scenario)
