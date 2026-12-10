from __future__ import annotations

from typing import Any
import argparse
from pathlib import Path

from aiohttp import web

from . import runtime_downloads as downloads
from . import runtime_route_state as route_state
from . import runtime_routes as routes
from . import runtime_state as state
from .MCP import routes as mcp_routes
from .config import CONFIG_KEYS
from .runtime_downloads import *  # noqa: F401,F403
from .runtime_state import *  # noqa: F401,F403
from .config import ensure_startup_security_config
from .logging_setup import configure_logging
from .event_log import emit as _emit_event


_RUNTIME_MODULES = (state, downloads, route_state, mcp_routes, routes)


def _sync_shared_state() -> None:
    for module in (downloads, route_state, mcp_routes, routes):
        if hasattr(module, "SOULSEEK_SERVICE"):
            setattr(module, "SOULSEEK_SERVICE", state.SOULSEEK_SERVICE)


def _sync_config_overrides() -> None:
    for key in CONFIG_KEYS:
        if key in globals():
            value = globals()[key]
            for module in _RUNTIME_MODULES:
                if hasattr(module, key):
                    setattr(module, key, value)


async def create_app() -> web.Application:
    _sync_config_overrides()
    _sync_shared_state()
    return await routes.create_app()


def _print_startup_banner(_aiohttp_message: str) -> None:
    version = str(state.VERSION_INFO.get("display_version") or state.VERSION or "dev")
    local_url = f"http://127.0.0.1:{state.PORT}"
    users = ensure_startup_security_config().get("USERS") or []
    usable_users = [user for user in users if isinstance(user, dict) and str(user.get("username") or "").strip()]
    print()
    print(f"DebriPod {version} is running.")
    _emit_event("backend", "ok", f"DebriPod {version} is running", source="runtime", kind="startup")
    print(f"Local URL: {local_url}")
    _emit_event("backend", "info", f"Local URL: {local_url}", source="runtime", kind="startup")
    print("Phone access: use the HTTPS address configured by Tailscale Serve.")
    _emit_event("backend", "info", "Phone access: use the HTTPS address configured by Tailscale Serve.", source="runtime", kind="startup")
    if usable_users:
        from .auth import _issue_and_announce_login_token, passkeys_for_user
        owner = next((u for u in usable_users if str(u.get("role") or "") == "owner"), usable_users[0])
        owner_id = str(owner.get("user_id") or owner.get("id") or "")
        if passkeys_for_user(owner_id):
            print(f"Lost your passkey? Run: debripod --issue-login-token {owner.get('username')}")
        else:
            _issue_and_announce_login_token(owner)
    if not usable_users:
        print(f"Account setup/recovery: {local_url}/setup")
        _emit_event("backend", "warn", f"Account setup/recovery: {local_url}/setup", source="runtime", kind="startup")
    print("Press Ctrl+C to stop.")
    _emit_event("backend", "info", "Press Ctrl+C to stop.", source="runtime", kind="startup")
    print()


def main() -> None:
    parser = argparse.ArgumentParser(prog="debripod")
    parser.add_argument("--port", type=int, default=None)
    parser.add_argument("--issue-login-token", metavar="USERNAME", default=None, help="print a one-time login token for USERNAME and exit")
    args = parser.parse_args()
    if args.port is not None:
        state.PORT = args.port
        globals()["PORT"] = args.port
    _sync_config_overrides()
    state.ensure_dirs()
    if args.issue_login_token:
        from .auth import _find_user, _issue_and_announce_login_token
        user = _find_user(args.issue_login_token)
        if not user:
            raise SystemExit(f"No DebriPod user named {args.issue_login_token!r}.")
        _issue_and_announce_login_token(user)
        return
    configure_logging(Path(__file__).resolve().parent.parent / "data" / "logs")
    state.load_playback_state()
    try:
        state.configure_aioslsk_logging(bool(state.AIOSLSK_LOGGING_ENABLED))
    except Exception:
        pass
    state.SOULSEEK_SERVICE = None

    _sync_shared_state()
    web.run_app(create_app(), host="127.0.0.1", port=state.PORT, print=_print_startup_banner)


def __getattr__(name: str) -> Any:
    for module in _RUNTIME_MODULES:
        if hasattr(module, name):
            return getattr(module, name)
    raise AttributeError(f"module {__name__!r} has no attribute {name!r}")


for _key in CONFIG_KEYS:
    if hasattr(state, _key):
        globals()[_key] = getattr(state, _key)

del _key


if __name__ == "__main__":
    main()
