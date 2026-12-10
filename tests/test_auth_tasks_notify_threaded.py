"""Auth, task-restart and notification routes run blocking DB/keyring/file calls off the loop."""
from __future__ import annotations

import asyncio
import os
import threading
from types import SimpleNamespace

from aiohttp import web
from aiohttp.test_utils import TestClient, TestServer

import debripod.auth as auth
import debripod.Routes.notifications as notifications
import debripod.Routes.tasks as tasks_routes
import debripod.runtime_youtube_downloads as yt


def _recorder(ret=None, exc=None):
    seen = []

    def fn(*args, **kwargs):
        seen.append(threading.get_ident())
        if exc is not None:
            raise exc
        return ret

    return fn, seen


def _call(app, method, path, body=None):
    async def scenario():
        async with TestClient(TestServer(app)) as client:
            resp = await client.request(method, path, json=body)
            return resp.status, await resp.json()

    return asyncio.run(scenario())


def _auth_app(monkeypatch):
    monkeypatch.setattr(auth, "_is_logged_in", lambda request: True)
    monkeypatch.setattr(auth, "_webauthn_available", lambda: True)
    monkeypatch.setattr(auth, "_webauthn_rp_id", lambda request: "localhost")
    monkeypatch.setattr(auth, "_webauthn_expected_origins", lambda request: ["http://localhost"])
    monkeypatch.setattr(auth, "_has_recent_passkey_auth", lambda request: True)
    monkeypatch.setattr(auth, "current_user", lambda request: SimpleNamespace(user_id="u1", username="alice", role="owner"))
    app = web.Application()
    auth.register_auth_routes(app)
    return app


def test_passkey_register_options_saves_challenge_off_loop(monkeypatch):
    loop_thread = threading.get_ident()
    app = _auth_app(monkeypatch)
    monkeypatch.setattr(auth, "passkeys_for_user", lambda uid, **kw: [])
    monkeypatch.setattr(auth, "generate_registration_options", lambda **kw: object())
    monkeypatch.setattr(auth, "options_to_json", lambda options: '{"challenge": "Yw"}')
    save, seen = _recorder()
    monkeypatch.setattr(auth, "save_passkey_challenge", save)
    status, payload = _call(app, "POST", "/api/auth/passkey/register/options", {"password": "x"})
    assert status == 200
    assert payload["ok"] is True and payload["available"] is True
    assert payload["publicKey"] == {"challenge": "Yw"}
    assert payload["challenge_id"]
    assert len(seen) == 1 and seen[0] != loop_thread


def test_passkey_register_verify_saves_off_loop(monkeypatch):
    loop_thread = threading.get_ident()
    app = _auth_app(monkeypatch)
    monkeypatch.setattr(auth, "pop_passkey_challenge", lambda cid, action="": {"user_id": "u1", "challenge": {"challenge": "Yw"}})
    monkeypatch.setattr(auth, "verify_registration_response", lambda **kw: SimpleNamespace(credential_id=b"c", credential_public_key=b"k", sign_count=0, aaguid=""))
    save, seen = _recorder()
    monkeypatch.setattr(auth, "save_user_passkey", save)
    monkeypatch.setattr(auth, "passkeys_for_user", lambda uid, **kw: [{"credential_id": "Yw"}])
    status, payload = _call(app, "POST", "/api/auth/passkey/register/verify", {"challenge_id": "cid", "credential": {"response": {}}, "device_label": "phone"})
    assert status == 200
    assert payload == {"ok": True, "message": "Passkey enabled for this device.", "passkey_count": 1}
    assert len(seen) == 1 and seen[0] != loop_thread


def test_passkey_register_verify_failure_is_400_and_saves_nothing(monkeypatch):
    app = _auth_app(monkeypatch)
    monkeypatch.setattr(auth, "pop_passkey_challenge", lambda cid, action="": {"user_id": "u1", "challenge": {"challenge": "Yw"}})

    def bad(**kwargs):
        raise ValueError("bad signature")

    monkeypatch.setattr(auth, "verify_registration_response", bad)
    save, seen = _recorder()
    monkeypatch.setattr(auth, "save_user_passkey", save)
    status, payload = _call(app, "POST", "/api/auth/passkey/register/verify", {"challenge_id": "cid", "credential": {}})
    assert status == 400
    assert payload == {"ok": False, "error": "Passkey setup failed. Use your password and try again."}
    assert seen == []


def test_passkey_login_options_saves_challenge_off_loop(monkeypatch):
    loop_thread = threading.get_ident()
    app = _auth_app(monkeypatch)
    monkeypatch.setattr(auth, "_setup_needed", lambda: False)
    monkeypatch.setattr(auth, "_valid_users", lambda: [{"user_id": "u1"}])
    monkeypatch.setattr(auth, "passkeys_for_user", lambda uid, **kw: [{"credential_id": "Yw"}])
    monkeypatch.setattr(auth, "generate_authentication_options", lambda **kw: object())
    monkeypatch.setattr(auth, "options_to_json", lambda options: '{"challenge": "Yw"}')
    save, seen = _recorder()
    monkeypatch.setattr(auth, "save_passkey_challenge", save)
    status, payload = _call(app, "POST", "/api/auth/passkey/login/options")
    assert status == 200
    assert payload["ok"] is True and payload["available"] is True
    assert payload["publicKey"] == {"challenge": "Yw"}
    assert len(seen) == 1 and seen[0] != loop_thread


def _req():
    return SimpleNamespace(app=web.Application())


def test_delete_current_user_wrong_password_returns_mismatch(monkeypatch):
    loop_thread = threading.get_ident()
    get_user, seen = _recorder(ret={"user_id": "u1", "password_hash": "h"})
    monkeypatch.setattr(auth.user_repository, "get_user_by_id", get_user)
    monkeypatch.setattr(auth, "current_user", lambda r: SimpleNamespace(user_id="u1", username="alice", role="user"))
    monkeypatch.setattr(auth, "_has_recent_passkey_auth", lambda request: False)
    monkeypatch.setattr(auth, "_setup_needed", lambda: False)
    result = asyncio.run(auth._delete_current_user(_req(), "wrong"))
    assert result == (False, "Sign in with your passkey again before deleting this user.", False)
    assert seen and seen[0] != loop_thread


def test_delete_current_user_success_keeps_order_and_offloads_db(monkeypatch):
    loop_thread = threading.get_ident()
    order = []
    seen = []

    def rec(name, ret=None):
        def fn(*args, **kwargs):
            seen.append(threading.get_ident())
            order.append(name)
            return ret

        return fn

    monkeypatch.setattr(auth.user_repository, "get_user_by_id", rec("get_user", {"user_id": "u1", "password_hash": "h"}))
    monkeypatch.setattr(auth, "_valid_users", rec("valid_users", [{"user_id": "u1"}]))
    monkeypatch.setattr(auth.user_repository, "delete_user", rec("delete_user"))
    monkeypatch.setattr(auth, "delete_user_secrets", rec("delete_secrets"))
    monkeypatch.setattr(auth, "delete_user_owned_data", rec("owned", ["r1"]))
    monkeypatch.setattr(auth, "stop_index_watcher", lambda root_id: order.append(f"stop:{root_id}"))
    monkeypatch.setattr(auth, "clear_all_tasks", lambda user_id=None: order.append("clear_tasks"))
    monkeypatch.setattr(auth, "_has_recent_passkey_auth", lambda request: True)
    monkeypatch.setattr(auth, "_setup_needed", lambda: False)
    monkeypatch.setattr(auth, "current_user", lambda r: SimpleNamespace(user_id="u1", username="alice", role="owner"))
    cleared = []
    monkeypatch.setattr(auth, "session_for", lambda r: SimpleNamespace(clear=lambda: cleared.append(True)))
    result = asyncio.run(auth._delete_current_user(_req(), "pw"))
    assert result == (True, "", True)
    assert order == ["get_user", "valid_users", "clear_tasks", "delete_secrets", "delete_secrets", "owned", "stop:r1", "delete_user"]
    assert cleared == [True]
    assert seen and all(tid != loop_thread for tid in seen)


def test_tasks_restart_persists_off_loop(monkeypatch, tmp_path):
    loop_thread = threading.get_ident()
    # owns_task is nested inside register_task_routes; patch its module-level dependency instead.
    monkeypatch.setattr(tasks_routes, "current_user", lambda request: SimpleNamespace(user_id="u1", username="alice", role="owner"))
    monkeypatch.setattr(tasks_routes, "task_belongs_to_user", lambda tid, uid: True, raising=False)
    attempt = SimpleNamespace(
        id="t2", attempt=1, task_dir=str(tmp_path / "attempt"), source="youtube", title="T",
        slsk_files=[], youtube_files=[], debrid_files=[], debrid_selected_file_ids=None,
    )
    monkeypatch.setattr(tasks_routes, "restart_task_attempt", lambda tid: attempt)
    monkeypatch.setattr(yt, "youtube_worker", lambda task_id: None)
    save, seen = _recorder()
    monkeypatch.setattr(tasks_routes, "save_task_metadata", save)
    app = web.Application()
    tasks_routes.register_task_routes(app)
    status, payload = _call(app, "POST", "/api/tasks/restart", {"task_id": "t1"})
    assert status == 200
    assert payload.get("ok") is True
    assert os.path.isdir(attempt.task_dir)
    assert len(seen) == 1 and seen[0] != loop_thread


def _notif_app(monkeypatch):
    monkeypatch.setattr(notifications, "current_user", lambda r: SimpleNamespace(user_id="u1"))
    app = web.Application()
    notifications.register_notification_routes(app)
    return app


def test_notifications_status_off_loop(monkeypatch):
    loop_thread = threading.get_ident()
    fn, seen = _recorder(ret=[{"endpoint": "e"}])
    monkeypatch.setattr(notifications, "subscriptions_for_client", fn)
    status, payload = _call(_notif_app(monkeypatch), "GET", "/api/notifications/status?client_id=c1")
    assert status == 200
    assert payload == {"ok": True, "enabled": True, "client_id": "c1"}
    assert len(seen) == 1 and seen[0] != loop_thread


def test_notifications_subscribe_off_loop(monkeypatch):
    loop_thread = threading.get_ident()
    fn, seen = _recorder()
    monkeypatch.setattr(notifications, "save_subscription", fn)
    status, payload = _call(_notif_app(monkeypatch), "POST", "/api/notifications/subscribe", {"client_id": "c1", "subscription": {"endpoint": "e"}})
    assert status == 200
    assert payload == {"ok": True}
    assert len(seen) == 1 and seen[0] != loop_thread


def test_notifications_subscribe_value_error_is_400(monkeypatch):
    fn, seen = _recorder(exc=ValueError("Invalid subscription"))
    monkeypatch.setattr(notifications, "save_subscription", fn)
    status, payload = _call(_notif_app(monkeypatch), "POST", "/api/notifications/subscribe", {"client_id": "c1", "subscription": {}})
    assert status == 400
    assert payload == {"ok": False, "error": "Invalid subscription"}
    assert len(seen) == 1


def test_notifications_unsubscribe_off_loop(monkeypatch):
    loop_thread = threading.get_ident()
    fn, seen = _recorder(ret=1)
    monkeypatch.setattr(notifications, "revoke_subscription", fn)
    status, payload = _call(_notif_app(monkeypatch), "POST", "/api/notifications/unsubscribe", {"client_id": "c1", "endpoint": "e"})
    assert status == 200
    assert payload == {"ok": True}
    assert len(seen) == 1 and seen[0] != loop_thread
