from __future__ import annotations

import asyncio
import time

from aiohttp import web
from aiohttp.test_utils import TestClient, TestServer

from debripod import auth
from debripod.factory import SESSION_COOKIE, session_middleware
from debripod.storage import database, login_tokens, sessions, users


def _session_token(user_id: str, username: str, csrf_token: str = "csrf-token") -> str:
    token = f"token-{user_id}"
    sessions.save(token, {"user_id": user_id, "username": username, "csrf_token": csrf_token, "passkey_authenticated_at": time.time()}, max_age=3600)
    return token


def test_owner_route_issues_token_and_only_newest_token_signs_in(tmp_path, monkeypatch):
    monkeypatch.setenv("DEBRIPOD_DATABASE", str(tmp_path / "owner-login-token.sqlite3"))
    # Keep the test off the OS keyring (not available in this container); user rows come from the DB.
    monkeypatch.setattr(auth, "_security_config", lambda: {"USERS": []})
    monkeypatch.setattr(auth, "_setup_needed", lambda: False)
    database.initialize_database()
    alice = users.create_user("alice", "", role="owner")
    bob = users.create_user("bob", "", role="user")
    carl = users.create_user("carl", "", role="user")

    async def scenario() -> None:
        app = web.Application(middlewares=[session_middleware, auth.auth_middleware])
        auth.register_auth_routes(app)
        client = TestClient(TestServer(app))
        await client.start_server()
        try:
            headers = {"X-CSRF-Token": "csrf-token"}
            bob_token = _session_token(bob["user_id"], bob["username"])
            client.session.cookie_jar.update_cookies({SESSION_COOKIE: bob_token})
            denied = await client.post("/api/auth/users/token", json={"username": "carl"}, headers=headers)
            assert denied.status == 403

            alice_token = _session_token(alice["user_id"], alice["username"])
            client.session.cookie_jar.update_cookies({SESSION_COOKIE: alice_token})
            missing = await client.post("/api/auth/users/token", json={"username": "nobody"}, headers=headers)
            assert missing.status == 404

            first = await client.post("/api/auth/users/token", json={"username": "bob"}, headers=headers)
            assert first.status == 200, await first.text()
            first_token = (await first.json())["login_token"]
            second = await client.post("/api/auth/users/token", json={"username": "bob"}, headers=headers)
            assert second.status == 200, await second.text()
            second_token = (await second.json())["login_token"]
            assert first_token and second_token and first_token != second_token

            old = await client.post("/api/auth/token/verify", json={"token": first_token})
            assert old.status == 400
            signed_in = await client.post("/api/auth/token/verify", json={"token": second_token})
            assert signed_in.status == 200, await signed_in.text()
            assert (await signed_in.json())["username"] == "bob"
            replay = await client.post("/api/auth/token/verify", json={"token": second_token})
            assert replay.status == 400
        finally:
            await client.close()

    asyncio.run(scenario())


def test_cli_and_banner_issue_path_also_revokes_older_tokens(tmp_path, monkeypatch):
    monkeypatch.setenv("DEBRIPOD_DATABASE", str(tmp_path / "cli-login-token.sqlite3"))
    database.initialize_database()
    bob = users.create_user("bob", "", role="user")
    first = auth._issue_and_announce_login_token(bob)
    second = auth._issue_and_announce_login_token(bob)
    assert login_tokens.consume(first) is None
    assert login_tokens.consume(second) == bob["user_id"]
