from __future__ import annotations

import asyncio
import secrets
import time
import json
import logging
from dataclasses import dataclass
from typing import Any
from urllib.parse import quote, urlparse

from aiohttp import web

from .config import ensure_startup_security_config, save_config
from .factory import SERVICES_KEY, json_response, session_for
from .settings import ensure_app_settings
from .event_log import emit as _emit_event
from .security import client_ip, external_scheme
from .storage import sessions as session_repository
from .storage import users as user_repository
from .storage import login_tokens
from .storage.account_deletion import delete_user_owned_data
from .secrets import delete_user_secrets
from .Tasks.manager import clear_all_tasks
from .Library.library_db import (
    passkey_by_credential_id,
    passkeys_for_user,
    pop_passkey_challenge,
    rename_passkey,
    revoke_passkey,
    save_passkey_challenge,
    save_user_passkey,
    update_passkey_sign_count,
)
from .Library.index import stop_index_watcher

try:
    from webauthn import (
        base64url_to_bytes,
        generate_authentication_options,
        generate_registration_options,
        options_to_json,
        verify_authentication_response,
        verify_registration_response,
    )
    from webauthn.helpers.structs import (
        AuthenticatorSelectionCriteria,
        PublicKeyCredentialDescriptor,
        ResidentKeyRequirement,
        UserVerificationRequirement,
    )
    from webauthn.helpers import bytes_to_base64url
except Exception:
    base64url_to_bytes = None  # type: ignore[assignment]
    bytes_to_base64url = None  # type: ignore[assignment]
    generate_authentication_options = None  # type: ignore[assignment]
    generate_registration_options = None  # type: ignore[assignment]
    options_to_json = None  # type: ignore[assignment]
    verify_authentication_response = None  # type: ignore[assignment]
    verify_registration_response = None  # type: ignore[assignment]
    AuthenticatorSelectionCriteria = None  # type: ignore[assignment]
    PublicKeyCredentialDescriptor = None  # type: ignore[assignment]
    ResidentKeyRequirement = None  # type: ignore[assignment]
    UserVerificationRequirement = None  # type: ignore[assignment]




FAILED_LOGINS: dict[str, dict[str, Any]] = {}
FAILED_LOGINS_LOCKOUT_AFTER = 5
FAILED_LOGINS_LOCKOUT_SECONDS = 120
FAILED_LOGINS_MAX_ENTRIES = 10000
PASSKEY_RECENT_PASSWORD_SECONDS = 300
PENDING_REGISTRATION_SECONDS = 900
# Pending-registration sessions may register a passkey and read only what the shell needs to show the passkey gate.
PENDING_REGISTRATION_PATHS = {"/api/auth/passkey/register/options", "/api/auth/passkey/register/verify"}
PENDING_REGISTRATION_READ_PATHS = {"/api/auth/status", "/api/auth/passkeys", "/api/bootstrap"}


@dataclass(frozen=True, slots=True)
class UserContext:
    user_id: str
    username: str
    role: str


def _now() -> float:
    return time.time()


def _csrf_token(request: web.Request) -> str:
    session = session_for(request)
    token = session.get("csrf_token")
    if not token:
        token = secrets.token_urlsafe(32)
        session["csrf_token"] = token
    return str(token)


async def _request_csrf_token(request: web.Request) -> str:
    header = (request.headers.get("X-CSRF-Token") or "").strip()
    if header:
        return header
    if request.can_read_body and request.content_type in {"application/x-www-form-urlencoded", "multipart/form-data"}:
        form = await request.post()
        return str(form.get("csrf_token") or "").strip()
    return ""


def _client_ip(request: web.Request) -> str:
    return client_ip(request)


def _login_key(request: web.Request, username: str) -> str:
    return f"{username.strip().lower()}|{_client_ip(request)}"


def _login_locked(request: web.Request, username: str) -> bool:
    rec = FAILED_LOGINS.get(_login_key(request, username))
    if not rec:
        return False
    return float(rec.get("locked_until") or 0.0) > _now()


def _prune_failed_logins(now: float) -> None:
    stale = [
        key
        for key, rec in FAILED_LOGINS.items()
        if float(rec.get("locked_until") or 0.0) <= now and float(rec.get("updated") or 0.0) <= now - FAILED_LOGINS_LOCKOUT_SECONDS
    ]
    for key in stale:
        FAILED_LOGINS.pop(key, None)
    while len(FAILED_LOGINS) > FAILED_LOGINS_MAX_ENTRIES:
        FAILED_LOGINS.pop(next(iter(FAILED_LOGINS)))


def _login_failed(request: web.Request, username: str) -> None:
    key = _login_key(request, username)
    now = _now()
    rec = FAILED_LOGINS.setdefault(key, {"count": 0, "locked_until": 0.0, "updated": now})
    rec["count"] = int(rec.get("count") or 0) + 1
    rec["updated"] = now
    if rec["count"] >= FAILED_LOGINS_LOCKOUT_AFTER:
        rec["locked_until"] = now + FAILED_LOGINS_LOCKOUT_SECONDS
    _prune_failed_logins(now)


def _login_succeeded(request: web.Request, username: str) -> None:
    FAILED_LOGINS.pop(_login_key(request, username), None)


def _security_config() -> dict[str, Any]:
    return ensure_startup_security_config()


def _users() -> list[dict[str, Any]]:
    users = _security_config().get("USERS") or []
    return users if isinstance(users, list) else []


def _valid_users() -> list[dict[str, Any]]:
    stored = user_repository.list_users()
    if stored:
        return [user for user in stored if str(user.get("username") or "").strip()]
    out: list[dict[str, Any]] = []
    for user in _users():
        if not isinstance(user, dict):
            continue
        username = str(user.get("username") or "").strip()
        password_hash = str(user.get("password_hash") or "").strip()
        if username:
            out.append(user)
    return user_repository.bootstrap_legacy_users(out) if out else []


def _setup_needed() -> bool:
    cfg = _security_config()
    return not (bool(cfg.get("SETUP_COMPLETE")) and bool(_valid_users()))


def _find_user(username: str) -> dict[str, Any] | None:
    wanted = username.strip().lower()
    for user in _valid_users():
        if not isinstance(user, dict):
            continue
        if str(user.get("username") or "").strip().lower() == wanted:
            return user
    return None


def _is_logged_in(request: web.Request) -> bool:
    return current_user(request) is not None


def _public_user(user: dict[str, Any]) -> dict[str, Any]:
    return {"user_id": str(user.get("user_id") or user.get("id") or ""), "username": str(user.get("username") or "").strip(), "role": str(user.get("role") or "user")}


def current_user(request: web.Request) -> UserContext | None:
    session = session_for(request)
    user_id = str(session.get("user_id") or "").strip()
    user = user_repository.get_user_by_id(user_id) if user_id else None
    if not user:
        # Upgrade only a pre-1.0 server session; normal authorization always uses user_id.
        legacy_username = str(session.get("username") or "").strip()
        user = _find_user(legacy_username) if legacy_username else None
        if user and user.get("user_id"):
            session["user_id"] = str(user["user_id"])
    if not user:
        return None
    return UserContext(str(user.get("user_id") or user.get("id") or ""), str(user.get("username") or ""), str(user.get("role") or "user"))


def is_owner(user: UserContext | None) -> bool:
    return bool(user and user.role == "owner")


def require_owner(request: web.Request) -> UserContext:
    user = current_user(request)
    if not is_owner(user):
        raise web.HTTPForbidden(text="Forbidden")
    return user


def _set_session_user(request: web.Request, user: dict[str, Any] | UserContext) -> None:
    session = session_for(request)
    session.clear()
    if isinstance(user, UserContext):
        session["user_id"] = user.user_id
        session["username"] = user.username
    else:
        session["user_id"] = str(user.get("user_id") or user.get("id") or "")
        session["username"] = str(user.get("username") or "")


def _pending_registration_user(request: web.Request) -> UserContext | None:
    session = session_for(request)
    user_id = str(session.get("pending_registration_user_id") or "")
    try:
        until = float(session.get("pending_registration_until") or 0.0)
    except Exception:
        until = 0.0
    if not user_id or until <= _now():
        return None
    user = user_repository.get_user_by_id(user_id)
    if not user:
        return None
    return UserContext(str(user["user_id"]), str(user.get("username") or ""), str(user.get("role") or "user"))


def _registration_user(request: web.Request) -> UserContext | None:
    return current_user(request) or _pending_registration_user(request)


def _mark_recent_passkey_auth(request: web.Request) -> None:
    session = session_for(request)
    session["passkey_authenticated_at"] = _now()


def _has_recent_passkey_auth(request: web.Request) -> bool:
    session = session_for(request)
    try:
        ts = float(session.get("passkey_authenticated_at") or 0.0)
    except Exception:
        ts = 0.0
    return ts > 0 and (_now() - ts) <= PASSKEY_RECENT_PASSWORD_SECONDS


def _save_users(users: list[dict[str, Any]]) -> None:
    user_repository.replace_users(users)
    cfg = _security_config()
    cfg["USERS"] = [_public_user(user) | {"id": str(user.get("user_id") or "")} for user in user_repository.list_users()]
    cfg["SETUP_COMPLETE"] = bool(user_repository.list_users())
    save_config(cfg)


def _create_user(username: str) -> tuple[bool, str, dict[str, Any] | None]:
    """Create a passwordless account. Returns (ok, error, user). The caller issues its login token."""
    username = (username or "").strip()
    if len(username) < 2:
        return False, "Invalid user details", None
    users = user_repository.list_users()
    if any(str(u.get("username") or "").strip().lower() == username.lower() for u in users):
        return False, "User already exists", None
    created = user_repository.create_user(username, "", role="owner" if not users else "user")
    _initialize_new_user_settings(created)
    return True, "", created


def _issue_and_announce_login_token(user: dict[str, Any]) -> str:
    """Issue a one-time login token. The raw token goes to the terminal only, never to the event log."""
    user_id = str(user.get("user_id") or user.get("id") or "")
    username = str(user.get("username") or "")
    raw = login_tokens.issue(user_id)
    print(f"DebriPod login token for {username}: {raw}", flush=True)
    _emit_event("auth", "info", "Login token issued", source="auth", fields={"username": username}, kind="token-issued")
    return raw


def _initialize_new_user_settings(user: dict[str, Any] | str) -> None:
    """Create settings under the immutable ID, importing old JSON once."""
    if isinstance(user, str):
        # Compatibility for maintenance callers that predate immutable IDs.
        ensure_app_settings(user_id=user)
        return
    ensure_app_settings(
        user_id=str(user.get("user_id") or ""),
        legacy_username=str(user.get("username") or ""),
    )


async def _delete_current_user(request: web.Request) -> tuple[bool, str, bool]:
    active = current_user(request)
    if not active:
        return False, "Authentication required", _setup_needed()
    user = await asyncio.to_thread(user_repository.get_user_by_id, active.user_id)
    if not user or not _has_recent_passkey_auth(request):
        return False, "Sign in with your passkey again before deleting this user.", _setup_needed()
    users = await asyncio.to_thread(_valid_users)
    remaining = [u for u in users if str(u.get("user_id") or u.get("id") or "") != active.user_id]
    if active.role == "owner" and remaining:
        return False, "Transfer ownership before deleting an owner account.", False
    # Stop user-owned workers before their persisted task rows disappear.
    services = request.app.get(SERVICES_KEY)
    registry = getattr(services, "user_runtimes", None)
    if registry is not None:
        await registry.close_user_runtime(active.user_id)
    clear_all_tasks(active.user_id)
    await asyncio.to_thread(delete_user_secrets, active.user_id)
    await asyncio.to_thread(delete_user_secrets, active.username)
    for root_id in await asyncio.to_thread(delete_user_owned_data, active.user_id):
        stop_index_watcher(root_id)
    await asyncio.to_thread(user_repository.delete_user, active.user_id)
    session_for(request).clear()
    return True, "", not bool(remaining)


def _mcp_bearer_token_valid(request: web.Request) -> bool:
    cfg = _security_config()
    token = str(cfg.get("MCP_TOKEN") or "").strip()
    auth = (request.headers.get("Authorization") or "").strip()
    if not token or not auth.lower().startswith("bearer "):
        return False
    return secrets.compare_digest(auth[7:].strip().encode("utf-8", "surrogatepass"), token.encode("utf-8", "surrogatepass"))


def _mcp_enabled() -> bool:
    return bool(_security_config().get("ENABLE_MCP"))


def _is_static_or_public_path(request: web.Request) -> bool:
    path = request.path or "/"
    if path.startswith("/static/"):
        return True
    if path.startswith("/icons/"):
        return True
    if path in {"/favicon.ico", "/apple-touch-icon.png", "/apple-touch-icon-precomposed.png", "/site.webmanifest", "/debripod-sw.js"}:
        return True
    if path in {"/login", "/logout", "/setup", "/api/auth/bootstrap"}:
        return True
    if path in {"/api/auth/passkey/login/options", "/api/auth/passkey/login/verify", "/api/auth/token/verify"}:
        return True
    return False


def _wants_json(request: web.Request) -> bool:
    if request.path.startswith("/api/") or request.path == "/mcp":
        return True
    return "application/json" in (request.headers.get("Accept") or "")


def _forbidden(request: web.Request, message: str = "Forbidden") -> web.Response:
    if _wants_json(request):
        return json_response(ok=False, error=message, status=403)
    return web.Response(text=message, status=403, content_type="text/plain")


def _auth_required_response(request: web.Request) -> web.Response:
    if _wants_json(request):
        return json_response(ok=False, error="Authentication required", status=401)
    next_url = request.path_qs if request.query_string else request.path
    raise web.HTTPFound(location="/login?next=" + next_url)


def _safe_next_url(request: web.Request, default: str = "/") -> str:
    next_url = (request.query.get("next") or default).strip() or default
    if not next_url.startswith("/") or next_url.startswith("//"):
        return default
    return next_url


def _webauthn_available() -> bool:
    return bool(
        generate_registration_options
        and generate_authentication_options
        and verify_registration_response
        and verify_authentication_response
        and options_to_json
        and base64url_to_bytes
        and bytes_to_base64url
    )


def _passkey_login_available() -> bool:
    if not _webauthn_available():
        return False
    return any(passkeys_for_user(str(user.get("user_id") or user.get("id") or "")) for user in _valid_users())


def _webauthn_rp_id(request: web.Request) -> str:
    host = (request.host or "localhost").split(":", 1)[0].strip().lower()
    return host or "localhost"


def _external_scheme(request: web.Request) -> str:
    return external_scheme(request)


def _webauthn_origin(request: web.Request) -> str:
    return f"{_external_scheme(request)}://{request.host}"


def _same_host_origin_from_header(request: web.Request) -> str:
    origin = (request.headers.get("Origin") or "").strip()
    if not origin:
        return ""
    try:
        parsed_origin = urlparse(origin)
        parsed_host = (parsed_origin.netloc or "").lower()
        request_host = (request.host or "").lower()
        if parsed_origin.scheme in {"http", "https"} and parsed_host == request_host:
            return f"{parsed_origin.scheme}://{parsed_origin.netloc}"
    except Exception:
        return ""
    return ""


def _webauthn_expected_origins(request: web.Request) -> list[str]:
    origin = _webauthn_origin(request)
    host = (request.host or "").strip()
    out = [origin]
    header_origin = _same_host_origin_from_header(request)
    if header_origin and header_origin not in out:
        out.append(header_origin)
    if ":" in host:
        _name, port = host.rsplit(":", 1)
        if port:
            for loopback in ("localhost", "127.0.0.1"):
                candidate = f"{_external_scheme(request)}://{loopback}:{port}"
                if candidate not in out:
                    out.append(candidate)
    return out


def _public_passkey(item: dict[str, Any]) -> dict[str, Any]:
    return {
        "credential_id": str(item.get("credential_id") or ""),
        "device_label": str(item.get("device_label") or "This device"),
        "created_at": item.get("created_at"),
        "last_used_at": item.get("last_used_at"),
        "transports": item.get("transports") or "[]",
    }


def _passkey_error(status: int = 501) -> web.Response:
    return json_response({
        "ok": False,
        "error": "Passkey support requires the optional WebAuthn server package. Password login remains available.",
        "available": False,
    }, status=status)


def _auth_page() -> web.FileResponse:
    from pathlib import Path

    return web.FileResponse(Path(__file__).resolve().parent / "static" / "auth.html")


@web.middleware
async def auth_middleware(request: web.Request, handler):
    if request.method == "POST" and request.path in {"/login", "/setup"} and _is_logged_in(request):
        raise web.HTTPFound(location=_safe_next_url(request, "/"))

    if request.path == "/mcp":
        has_owner = any(str(item.get("role") or "") == "owner" for item in user_repository.list_users())
        if not _mcp_enabled() or not has_owner:
            raise web.HTTPNotFound()
        if not _mcp_bearer_token_valid(request):
            return _auth_required_response(request)
    elif _setup_needed():
        if not _is_static_or_public_path(request):
            raise web.HTTPFound(location="/setup")
    elif not (_is_static_or_public_path(request) or _is_logged_in(request) or (request.path in (PENDING_REGISTRATION_PATHS | PENDING_REGISTRATION_READ_PATHS | {"/"}) and _pending_registration_user(request))):
        return _auth_required_response(request)

    if request.method in {"POST", "PUT", "PATCH", "DELETE"}:
        if request.path == "/mcp" and _mcp_bearer_token_valid(request):
            return await handler(request)
        if request.path in {"/api/auth/passkey/login/options", "/api/auth/passkey/login/verify", "/api/auth/token/verify"}:
            return await handler(request)
        expected = session_for(request).get("csrf_token")
        supplied = await _request_csrf_token(request)
        if not expected or not secrets.compare_digest(str(expected).encode("utf-8", "surrogatepass"), supplied.encode("utf-8", "surrogatepass")):
            return _forbidden(request, "Invalid CSRF token")
    return await handler(request)


def register_auth_routes(app: web.Application) -> None:
    async def api_auth_bootstrap(request: web.Request) -> web.Response:
        mode = str(request.query.get("mode") or "login").strip().lower()
        if _setup_needed():
            mode = "setup"
        elif mode == "setup":
            mode = "login"
        if mode not in {"login", "setup", "create"}:
            mode = "login"
        next_url = _safe_next_url(request, "/")
        descriptions = {
            "login": ("Log In", "Use your local DebriPod account.", "Log In", "/login"),
            "setup": ("Set Up DebriPod", "Create the first local admin account.", "Create Account", "/setup"),
            "create": ("Create Account", "Create another local DebriPod user.", "Create Account", "/account/create"),
        }
        title, subtitle, button, action = descriptions[mode]
        if mode == "login" and next_url != "/":
            action += "?next=" + quote(next_url, safe="/")
        return json_response(
            ok=True,
            title=title,
            subtitle=subtitle,
            button=button,
            action=action,
            setup=mode in {"setup", "create"},
            passkey=mode == "login" and _passkey_login_available(),
            next_url=next_url,
            csrf_token=_csrf_token(request),
            error="Sign in with a passkey or a login token." if request.query.get("error") else "",
        )

    async def setup(request: web.Request) -> web.Response:
        if not _setup_needed():
            raise web.HTTPFound(location="/login")
        session = session_for(request)
        if request.method == "POST":
            form = await request.post()
            username = str(form.get("username") or "").strip()
            ok, _err, first_user = _create_user(username)
            if not ok or first_user is None:
                raise web.HTTPFound(location="/setup?error=1")
            _issue_and_announce_login_token(first_user)
            raise web.HTTPFound(location="/login")
        return _auth_page()

    async def login(request: web.Request) -> web.Response:
        if _setup_needed():
            raise web.HTTPFound(location="/setup")
        session = session_for(request)
        if request.method == "POST":
            form = await request.post()
            # Passwords are removed: sign in with a passkey, or with a one-time token at /api/auth/token/verify.
            raise web.HTTPFound(location="/login")
        return _auth_page()

    async def api_auth_token_verify(request: web.Request) -> web.Response:
        """Spend a one-time login token. It opens a short pending-registration session so the user can add a passkey."""
        data = await request.json()
        raw = str(data.get("token") or "").strip()
        if _login_locked(request, "token"):
            return json_response(ok=False, error="Too many attempts. Wait a few minutes and try again.", status=429)
        user_id = await asyncio.to_thread(login_tokens.consume, raw)
        user = await asyncio.to_thread(user_repository.get_user_by_id, user_id) if user_id else None
        if not user:
            _login_failed(request, "token")
            _emit_event("auth", "warn", "Login token rejected", source="auth", kind="login-fail")
            return json_response(ok=False, error="That token is not valid.", status=400)
        _login_succeeded(request, "token")
        session = session_for(request)
        session.clear()
        session["pending_registration_user_id"] = str(user["user_id"])
        session["pending_registration_until"] = _now() + PENDING_REGISTRATION_SECONDS
        _csrf_token(request)
        return json_response(ok=True, username=str(user.get("username") or ""), next_url="/")

    async def logout(request: web.Request) -> web.Response:
        session_for(request).clear()
        _emit_event("auth", "info", "Logged out", source="auth", kind="logout")
        raise web.HTTPFound(location="/login")

    async def account_create(request: web.Request) -> web.Response:
        if _setup_needed():
            raise web.HTTPFound(location="/setup")
        require_owner(request)
        session = session_for(request)
        if request.method == "POST":
            form = await request.post()
            username = str(form.get("username") or "").strip()
            ok, _err, created = _create_user(username)
            if not ok or created is None:
                raise web.HTTPFound(location="/account/create?error=1")
            _issue_and_announce_login_token(created)
            raise web.HTTPFound(location="/?account=created")
        return _auth_page()

    async def api_auth_passkeys(request: web.Request) -> web.Response:
        user = _registration_user(request)
        if not user:
            return json_response(ok=False, error="Authentication required", status=401)
        return json_response(ok=True, passkeys=[_public_passkey(p) for p in passkeys_for_user(user.user_id)])

    async def api_auth_passkey_revoke(request: web.Request) -> web.Response:
        if not _is_logged_in(request):
            return json_response(ok=False, error="Authentication required", status=401)
        data = await request.json()
        credential_id = str(data.get("credential_id") or "").strip()
        if not credential_id:
            return json_response(ok=False, error="Missing credential id", status=400)
        if not _has_recent_passkey_auth(request):
            return json_response(ok=False, error="Sign in with your passkey again before removing a passkey.", status=400)
        user = current_user(request)
        remaining = [item for item in passkeys_for_user(user.user_id) if str(item.get("credential_id") or "") != credential_id]
        if not remaining:
            return json_response(ok=False, error="Add another passkey before removing this one.", status=400)
        revoke_passkey(user.user_id, credential_id)
        return json_response(ok=True)

    async def api_auth_passkey_rename(request: web.Request) -> web.Response:
        if not _is_logged_in(request):
            return json_response(ok=False, error="Authentication required", status=401)
        data = await request.json()
        credential_id = str(data.get("credential_id") or "").strip()
        device_label = str(data.get("device_label") or "").strip()
        if not credential_id:
            return json_response(ok=False, error="Missing credential id", status=400)
        if not device_label:
            return json_response(ok=False, error="Missing passkey label", status=400)
        user = current_user(request)
        rename_passkey(user.user_id, credential_id, device_label)
        return json_response(ok=True)

    async def api_auth_passkey_register_options(request: web.Request) -> web.Response:
        if not _registration_user(request):
            return json_response(ok=False, error="Authentication required", status=401)
        if not _webauthn_available():
            return _passkey_error()
        data = await request.json()
        if not _has_recent_passkey_auth(request) and not session_for(request).get("pending_registration_user_id"):
            return json_response(ok=False, error="Sign in again before adding a passkey.", status=403)
        user = _registration_user(request)
        username = user.username
        existing = []
        for item in passkeys_for_user(user.user_id):
            try:
                existing.append(PublicKeyCredentialDescriptor(id=base64url_to_bytes(str(item.get("credential_id") or ""))))  # type: ignore[misc]
            except Exception:
                pass
        options = generate_registration_options(  # type: ignore[misc]
            rp_id=_webauthn_rp_id(request),
            rp_name="DebriPod",
            user_name=username,
            user_display_name=username,
            authenticator_selection=AuthenticatorSelectionCriteria(  # type: ignore[misc]
                resident_key=ResidentKeyRequirement.PREFERRED,  # type: ignore[union-attr]
                user_verification=UserVerificationRequirement.PREFERRED,  # type: ignore[union-attr]
            ),
            exclude_credentials=existing,
        )
        public_key = json.loads(options_to_json(options))  # type: ignore[misc]
        challenge_id = secrets.token_urlsafe(24)
        await asyncio.to_thread(save_passkey_challenge, challenge_id, user_id=user.user_id, action="register", challenge=public_key)
        return json_response(ok=True, available=True, challenge_id=challenge_id, publicKey=public_key)

    async def api_auth_passkey_register_verify(request: web.Request) -> web.Response:
        if not _registration_user(request):
            return json_response(ok=False, error="Authentication required", status=401)
        if not _webauthn_available():
            return _passkey_error()
        data = await request.json()
        pending = await asyncio.to_thread(pop_passkey_challenge, str(data.get("challenge_id") or ""), action="register")
        if not pending:
            return json_response(ok=False, error="Passkey setup expired. Try again.", status=400)
        user = _registration_user(request)
        if str(pending.get("user_id") or "") != user.user_id:
            return json_response(ok=False, error="Passkey setup user changed. Try again.", status=400)
        public_key = pending.get("challenge") if isinstance(pending.get("challenge"), dict) else {}
        credential = data.get("credential")
        try:
            verified = verify_registration_response(  # type: ignore[misc]
                credential=credential,
                expected_challenge=base64url_to_bytes(str(public_key.get("challenge") or "")),  # type: ignore[misc]
                expected_rp_id=_webauthn_rp_id(request),
                expected_origin=_webauthn_expected_origins(request),
                require_user_verification=False,
            )
            credential_id = bytes_to_base64url(verified.credential_id)  # type: ignore[misc]
            public_key_b64 = bytes_to_base64url(verified.credential_public_key)  # type: ignore[misc]
            transports = list((credential or {}).get("response", {}).get("transports") or [])
            await asyncio.to_thread(
                save_user_passkey,
                user_id=user.user_id,
                credential_id=credential_id,
                public_key=public_key_b64,
                sign_count=int(getattr(verified, "sign_count", 0) or 0),
                transports=[str(value) for value in transports],
                aaguid=str(getattr(verified, "aaguid", "") or ""),
                device_label=str(data.get("device_label") or "This device"),
            )
            saved = passkeys_for_user(user.user_id)
            logging.info("Passkey registered for user %s; active passkeys: %s", user.user_id, len(saved))
            _emit_event("auth", "ok", "Passkey registered", source="auth", kind="passkey-registered")
            if not _is_logged_in(request):
                _set_session_user(request, user)
                _mark_recent_passkey_auth(request)
                _csrf_token(request)
            return json_response(ok=True, message="Passkey enabled for this device.", passkey_count=len(saved))
        except Exception as exc:
            logging.warning("Passkey registration verification failed (%s)", type(exc).__name__)
            return json_response(ok=False, error="Passkey setup failed. Try again.", status=400)

    async def api_auth_passkey_login_options(request: web.Request) -> web.Response:
        if _setup_needed():
            return json_response(ok=False, available=False, error="Set up DebriPod before adding passkeys.", status=400)
        if not _webauthn_available():
            return _passkey_error()
        allow = []
        for user in _valid_users():
            user_id = str(user.get("user_id") or user.get("id") or "")
            user_passkeys = passkeys_for_user(user_id)
            for item in user_passkeys:
                try:
                    allow.append(PublicKeyCredentialDescriptor(id=base64url_to_bytes(str(item.get("credential_id") or ""))))  # type: ignore[misc]
                except Exception:
                    pass
        if not allow:
            return json_response(ok=True, available=False, error="No passkeys are registered for this account.")
        options = generate_authentication_options(  # type: ignore[misc]
            rp_id=_webauthn_rp_id(request),
            allow_credentials=allow,
            user_verification=UserVerificationRequirement.PREFERRED,  # type: ignore[union-attr]
        )
        public_key = json.loads(options_to_json(options))  # type: ignore[misc]
        challenge_id = secrets.token_urlsafe(24)
        await asyncio.to_thread(save_passkey_challenge, challenge_id, user_id="", action="login", challenge=public_key)
        return json_response(ok=True, available=True, challenge_id=challenge_id, publicKey=public_key)

    async def api_auth_passkey_login_verify(request: web.Request) -> web.Response:
        if not _webauthn_available():
            return _passkey_error()
        if _login_locked(request, "passkey"):
            return json_response(ok=False, error="Too many attempts. Wait a few minutes and try again.", status=429)
        data = await request.json()
        pending = await asyncio.to_thread(pop_passkey_challenge, str(data.get("challenge_id") or ""), action="login")
        if not pending:
            return json_response(ok=False, error="Passkey sign in expired. Try again.", status=400)
        credential = data.get("credential") or {}
        credential_id = str(credential.get("id") or credential.get("rawId") or "")
        item = passkey_by_credential_id(credential_id)
        if not item:
            return json_response(ok=False, error="Passkey is not registered for this DebriPod server.", status=400)
        public_key = pending.get("challenge") if isinstance(pending.get("challenge"), dict) else {}
        try:
            verified = verify_authentication_response(  # type: ignore[misc]
                credential=credential,
                expected_challenge=base64url_to_bytes(str(public_key.get("challenge") or "")),  # type: ignore[misc]
                expected_rp_id=_webauthn_rp_id(request),
                expected_origin=_webauthn_expected_origins(request),
                credential_public_key=base64url_to_bytes(str(item.get("public_key") or "")),  # type: ignore[misc]
                credential_current_sign_count=int(item.get("sign_count") or 0),
                require_user_verification=False,
            )
            update_passkey_sign_count(credential_id, int(getattr(verified, "new_sign_count", 0) or 0))
            user = await asyncio.to_thread(user_repository.get_user_by_id, str(item.get("user_id") or "")) or await asyncio.to_thread(_find_user, str(item.get("username") or ""))
            if not user:
                return json_response(ok=False, error="Passkey is not registered for this DebriPod server.", status=400)
            _login_succeeded(request, "passkey")
            _set_session_user(request, user)
            # A passkey sign-in counts as recent re-authentication (adding a passkey, deleting the account).
            _mark_recent_passkey_auth(request)
            _csrf_token(request)
            return json_response(ok=True, username=str(user.get("username") or ""))
        except Exception as exc:
            _login_failed(request, "passkey")
            logging.warning("Passkey login verification failed (%s)", type(exc).__name__)
            _emit_event("auth", "warn", "Passkey login failed", source="auth", kind="login-fail")
            return json_response(ok=False, error="Passkey sign in failed. Try again.", status=400)

    async def api_auth_status(request: web.Request) -> web.Response:
        return json_response(
            ok=True,
            setup_required=_setup_needed(),
            logged_in=_is_logged_in(request),
            pending_registration=bool(not _is_logged_in(request) and _pending_registration_user(request)),
            username=(current_user(request).username if current_user(request) else (_pending_registration_user(request).username if _pending_registration_user(request) else "")),
            user_id=(current_user(request).user_id if current_user(request) else ""),
            role=(current_user(request).role if current_user(request) else ""),
            users=[_public_user(user) for user in _valid_users()],
        )

    async def api_auth_create_user(request: web.Request) -> web.Response:
        require_owner(request)
        data = await request.json()
        username = str(data.get("username") or "").strip()
        ok, _err, created = _create_user(username)
        if not ok or created is None:
            return json_response(ok=False, error="Could not create user", status=400)
        token = _issue_and_announce_login_token(created)
        return json_response(ok=True, login_token=token, users=[_public_user(user) for user in _valid_users()], setup_required=False)

    async def api_auth_issue_login_token(request: web.Request) -> web.Response:
        """Owner-only: issue a new one-time login token for an existing user. Older unused tokens for that user stop working."""
        require_owner(request)
        data = await request.json()
        username = str(data.get("username") or "").strip()
        user = _find_user(username) if username else None
        if not user:
            return json_response(ok=False, error="User not found", status=404)
        token = _issue_and_announce_login_token(user)
        return json_response(ok=True, username=str(user.get("username") or ""), login_token=token)

    async def api_auth_transfer_ownership(request: web.Request) -> web.Response:
        owner = require_owner(request)
        if not _has_recent_passkey_auth(request):
            return json_response(ok=False, error="Sign in with your passkey again before transferring ownership.", status=400)
        data = await request.json()
        recipient_user_id = str(data.get("user_id") or "").strip()
        try:
            user_repository.transfer_ownership(owner.user_id, recipient_user_id)
        except ValueError:
            return json_response(ok=False, error="Could not transfer ownership", status=400)
        return json_response(ok=True)

    async def api_auth_delete_current_user(request: web.Request) -> web.Response:
        if not _is_logged_in(request):
            return json_response(ok=False, error="Authentication required", status=401)
        data = await request.json()
        ok, error, setup_required = await _delete_current_user(request)
        if not ok:
            return json_response(ok=False, error=error or "Could not delete user", status=400)
        return json_response(ok=True, setup_required=bool(setup_required))

    app.router.add_get("/api/auth/bootstrap", api_auth_bootstrap)
    app.router.add_route("*", "/setup", setup)
    app.router.add_route("*", "/login", login)
    app.router.add_post("/logout", logout)
    app.router.add_route("*", "/account/create", account_create)
    app.router.add_get("/api/auth/passkeys", api_auth_passkeys)
    app.router.add_post("/api/auth/passkeys/revoke", api_auth_passkey_revoke)
    app.router.add_post("/api/auth/passkeys/rename", api_auth_passkey_rename)
    app.router.add_post("/api/auth/passkey/register/options", api_auth_passkey_register_options)
    app.router.add_post("/api/auth/passkey/register/verify", api_auth_passkey_register_verify)
    app.router.add_post("/api/auth/passkey/login/options", api_auth_passkey_login_options)
    app.router.add_post("/api/auth/passkey/login/verify", api_auth_passkey_login_verify)
    app.router.add_get("/api/auth/status", api_auth_status)
    app.router.add_post("/api/auth/token/verify", api_auth_token_verify)
    app.router.add_post("/api/auth/users", api_auth_create_user)
    app.router.add_post("/api/auth/ownership/transfer", api_auth_transfer_ownership)
    app.router.add_post("/api/auth/users/delete_current", api_auth_delete_current_user)
    app.router.add_post("/api/auth/users/token", api_auth_issue_login_token)


__all__ = ["UserContext", "auth_middleware", "current_user", "is_owner", "register_auth_routes", "require_owner"]
