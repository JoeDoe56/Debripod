from __future__ import annotations

import pytest

from debripod.storage import database, login_tokens


@pytest.fixture
def db(tmp_path, monkeypatch):
    monkeypatch.setenv("DEBRIPOD_DATABASE", str(tmp_path / "login-tokens.sqlite3"))
    database.initialize_database()
    yield tmp_path


def test_token_is_single_use(db):
    raw = login_tokens.issue("u1", now=1000.0)
    assert login_tokens.consume(raw, now=1001.0) == "u1"
    assert login_tokens.consume(raw, now=1002.0) is None


def test_token_expires(db):
    raw = login_tokens.issue("u1", now=1000.0)
    assert login_tokens.consume(raw, now=1000.0 + login_tokens.LOGIN_TOKEN_TTL_SECONDS + 1) is None


def test_stored_value_is_a_digest_not_the_token(db):
    raw = login_tokens.issue("u1", now=1000.0)
    with database.database() as conn:
        hashes = [row[0] for row in conn.execute("SELECT token_hash FROM login_tokens")]
    assert hashes and raw not in hashes


def test_issuing_again_revokes_older_tokens_for_the_user(db):
    first = login_tokens.issue("u1", now=1000.0)
    second = login_tokens.issue("u1", now=1001.0)
    assert login_tokens.consume(first, now=1002.0) is None
    assert login_tokens.consume(second, now=1002.0) == "u1"


def test_revoke_user_removes_their_tokens(db):
    raw = login_tokens.issue("u1", now=1000.0)
    login_tokens.revoke_user("u1")
    assert login_tokens.consume(raw, now=1001.0) is None


def test_empty_token_is_rejected(db):
    assert login_tokens.consume("", now=1000.0) is None
