from __future__ import annotations

from debripod import auth, runtime


def _banner(monkeypatch, passkeys):
    users = [{"username": "alice", "id": "u1", "role": "owner"}]
    monkeypatch.setattr(runtime, "ensure_startup_security_config", lambda: {"USERS": users})
    monkeypatch.setattr(auth, "passkeys_for_user", lambda uid, **kw: passkeys)
    issued: list[str] = []
    monkeypatch.setattr(auth, "_issue_and_announce_login_token", lambda user: issued.append(user["username"]) or "tok")
    runtime._print_startup_banner("")
    return issued


def test_banner_issues_owner_token_only_when_owner_has_no_passkeys(monkeypatch, capsys):
    assert _banner(monkeypatch, []) == ["alice"]


def test_banner_gives_an_address_where_passkeys_work(monkeypatch, capsys):
    _banner(monkeypatch, [])
    out = capsys.readouterr().out
    assert "http://localhost:" in out
    assert "http://127.0.0.1" not in out


def test_banner_does_not_issue_token_when_owner_has_passkeys(monkeypatch, capsys):
    assert _banner(monkeypatch, [{"credential_id": "c1"}]) == []
    assert "debripod --issue-login-token alice" in capsys.readouterr().out
