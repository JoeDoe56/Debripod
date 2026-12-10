"""One-time login tokens. Only a SHA-256 digest is stored, never the token."""

from __future__ import annotations

import hashlib
import secrets
import time

from .database import database

LOGIN_TOKEN_TTL_SECONDS = 24 * 60 * 60


def _digest(raw_token: str) -> str:
    return hashlib.sha256(str(raw_token or "").encode("utf-8")).hexdigest()


def issue(user_id: str, *, now: float | None = None) -> str:
    """Create a token for a user. Older unused tokens for that user are revoked."""
    timestamp = time.time() if now is None else float(now)
    raw = secrets.token_urlsafe(32)
    with database() as conn:
        conn.execute(
            "DELETE FROM login_tokens WHERE user_id=? OR expires_at<=?",
            (str(user_id or ""), timestamp),
        )
        conn.execute(
            "INSERT INTO login_tokens(token_hash,user_id,created_at,expires_at) VALUES(?,?,?,?)",
            (_digest(raw), str(user_id or ""), timestamp, timestamp + LOGIN_TOKEN_TTL_SECONDS),
        )
    return raw


def consume(raw_token: str, *, now: float | None = None) -> str | None:
    """Return the user id for a valid token and delete it (single use). None otherwise."""
    if not raw_token:
        return None
    timestamp = time.time() if now is None else float(now)
    digest = _digest(raw_token)
    with database() as conn:
        # One statement: two concurrent requests cannot both spend the same token.
        row = conn.execute(
            "DELETE FROM login_tokens WHERE token_hash=? RETURNING user_id,expires_at",
            (digest,),
        ).fetchone()
    if row is None:
        return None
    if float(row["expires_at"]) <= timestamp:
        return None
    return str(row["user_id"])


def revoke_user(user_id: str) -> None:
    with database() as conn:
        conn.execute("DELETE FROM login_tokens WHERE user_id=?", (str(user_id or ""),))
