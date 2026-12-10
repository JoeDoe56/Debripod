from __future__ import annotations

import sqlite3

from debripod.storage import migrations


def _v17_db() -> sqlite3.Connection:
    conn = sqlite3.connect(":memory:")
    conn.execute("CREATE TABLE users(user_id TEXT PRIMARY KEY, username TEXT, password_hash TEXT)")
    conn.execute("CREATE TABLE user_passkeys(credential_id TEXT PRIMARY KEY, user_id TEXT)")
    conn.execute("INSERT INTO users VALUES('u1','alice','pbkdf2$hash')")
    conn.execute("INSERT INTO user_passkeys VALUES('cred1','u1')")
    conn.execute("PRAGMA user_version=17")
    conn.commit()
    return conn


def test_v18_is_registered_after_v17():
    versions = [version for version, _name, _fn in migrations.MIGRATIONS]
    assert versions.index(18) == versions.index(17) + 1
    assert [n for v, n, _f in migrations.MIGRATIONS if v == 18] == ["passwordless_login_tokens"]


def test_v18_clears_passwords_and_passkeys_and_keeps_users():
    conn = _v17_db()
    migrations._v18(conn)
    conn.commit()
    assert conn.execute("SELECT username, password_hash FROM users").fetchall() == [("alice", "")]
    assert conn.execute("SELECT COUNT(*) FROM user_passkeys").fetchone()[0] == 0
    columns = {row[1] for row in conn.execute("PRAGMA table_info(login_tokens)")}
    assert columns == {"token_hash", "user_id", "created_at", "expires_at"}
    conn.close()


def test_v18_is_idempotent_when_rerun():
    conn = _v17_db()
    migrations._v18(conn)
    migrations._v18(conn)
    conn.commit()
    assert conn.execute("SELECT COUNT(*) FROM login_tokens").fetchone()[0] == 0
    conn.close()
