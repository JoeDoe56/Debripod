from __future__ import annotations

import asyncio
import json

import pytest

from debripod import settings as settings_module
from debripod.Services import lastfm
from debripod.Services.http import HttpStatusError

SIGNER = "https://signer.example/sign"
API_KEY = "a" * 32
SIG = "b" * 32


class FakeHttp:
    """Answers the signing server and Last.fm from a per-method script."""

    def __init__(self, replies=None, signer_reply=None):
        self.replies = replies or {}
        self.signer_reply = signer_reply or {"api_key": API_KEY, "api_sig": SIG}
        self.signed = []
        self.sent = []

    async def json(self, method, url, **kwargs):
        if url == SIGNER:
            self.signed.append(dict(kwargs["json_body"]["params"]))
            if isinstance(self.signer_reply, Exception):
                raise self.signer_reply
            return self.signer_reply
        payload = kwargs.get("data") or kwargs.get("params")
        self.sent.append((method, payload))
        reply = self.replies.get(payload["method"], {})
        if isinstance(reply, Exception):
            raise reply
        return reply


def _lastfm_error(code, message="nope", status=403):
    return HttpStatusError(status, "https://ws.audioscrobbler.com/2.0/", body=json.dumps({"error": code, "message": message}))


@pytest.fixture
def make_client(monkeypatch):
    store = {}
    secrets = {}
    monkeypatch.setattr(lastfm, "load_loved", lambda user_id: ({}, 0))
    monkeypatch.setattr(lastfm, "set_secret", lambda user_id, key, value: secrets.__setitem__((user_id, key), value))
    monkeypatch.setattr(lastfm.settings_repository, "load", lambda user_id: dict(store))
    monkeypatch.setattr(lastfm.settings_repository, "save", lambda values, user_id: store.update(values))

    def make(http, **settings):
        return lastfm.LastfmClient("u1", {"LASTFM_SIGNER_URL": "https://signer.example", **settings}, http)

    make.secrets = secrets
    make.store = store
    return make


@pytest.mark.parametrize("value, expected", [
    ("https://signer.example", SIGNER),
    (" https://signer.example/ ", SIGNER),
    ("https://signer.example/sign", SIGNER),
    ("http://127.0.0.1:8787", "http://127.0.0.1:8787/sign"),
    ("http://signer.example", ""),
    ("signer.example", ""),
    ("ftp://signer.example", ""),
    ("https://[bad", ""),
    ("", ""),
])
def test_signer_endpoint(monkeypatch, value, expected):
    monkeypatch.setattr(lastfm, "DEFAULT_LASTFM_SIGNER_URL", "")
    assert lastfm.signer_endpoint(value) == expected


def test_empty_setting_uses_the_built_in_signer(monkeypatch):
    monkeypatch.setattr(lastfm, "DEFAULT_LASTFM_SIGNER_URL", "https://signer.example")
    assert lastfm.signer_endpoint("") == SIGNER
    assert lastfm.signer_endpoint("https://mine.example") == "https://mine.example/sign"


def test_scrobble_is_signed_by_the_server_and_carries_no_secret(make_client):
    http = FakeHttp()
    client = make_client(http, LASTFM_SESSION_KEY="sess")
    asyncio.run(client.scrobble("Björk", "Jóga", "Homogenic", 305, 1700000000))
    signed = http.signed[0]
    assert signed == {
        "method": "track.scrobble", "artist[0]": "Björk", "track[0]": "Jóga", "album[0]": "Homogenic",
        "duration[0]": "305", "timestamp[0]": "1700000000", "sk": "sess",
    }
    # What Last.fm receives is exactly what was signed, plus the key, signature and format.
    assert http.sent == [("POST", {**signed, "api_key": API_KEY, "api_sig": SIG, "format": "json"})]


def test_login_waits_for_approval_then_saves_the_session(make_client):
    http = FakeHttp({"auth.getToken": {"token": "tok"}, "auth.getSession": _lastfm_error(14)})
    client = make_client(http)

    async def run():
        started = await client.auth_start()
        assert started == {"token": "tok", "auth_url": f"https://www.last.fm/api/auth/?api_key={API_KEY}&token=tok"}
        assert await client.auth_finish("tok") == {"pending": True}
        assert await client.auth_finish("tok") == {"pending": True}
        assert not client.enabled()
        http.replies["auth.getSession"] = {"session": {"key": "sess", "name": "joe"}}
        assert await client.auth_finish("tok") == {"username": "joe"}
        await asyncio.gather(*client._background_tasks, return_exceptions=True)

    asyncio.run(run())
    assert client.enabled() and client.session_username == "joe"
    assert make_client.secrets[("u1", "LASTFM_SESSION_KEY")] == "sess"
    # Polling reuses the signature instead of asking the signing server each time.
    assert [p["method"] for p in http.signed].count("auth.getSession") == 1


def test_expired_login_is_an_error_not_pending(make_client):
    client = make_client(FakeHttp({"auth.getSession": _lastfm_error(15, "expired")}))
    with pytest.raises(lastfm.LastfmError) as caught:
        asyncio.run(client.auth_finish("tok"))
    assert caught.value.code == 15


def test_revoked_session_disconnects_the_account(make_client):
    client = make_client(FakeHttp({"track.scrobble": _lastfm_error(9)}), LASTFM_SESSION_KEY="sess", LASTFM_USERNAME="joe")
    with pytest.raises(lastfm.LastfmError):
        asyncio.run(client.scrobble("A", "B"))
    assert not client.enabled() and client.session_username == ""
    assert make_client.secrets[("u1", "LASTFM_SESSION_KEY")] == ""


def test_other_errors_keep_the_session(make_client):
    # 33 is "Pro required": loved tracks stop syncing, scrobbling must go on.
    client = make_client(FakeHttp({"track.love": _lastfm_error(33)}), LASTFM_SESSION_KEY="sess")
    with pytest.raises(lastfm.LastfmError):
        asyncio.run(client.love_track("A", "B"))
    assert client.enabled()


@pytest.mark.parametrize("reply", [
    HttpStatusError(500, SIGNER),
    {"api_key": "PASTE_YOUR_API_KEY_HERE", "api_sig": SIG},
    {"error": "signer is not configured"},
])
def test_bad_signer_never_reaches_lastfm(make_client, reply):
    http = FakeHttp(signer_reply=reply)
    with pytest.raises(lastfm.LastfmSignerError):
        asyncio.run(make_client(http).auth_start())
    assert http.sent == []


def test_old_personal_credentials_are_retired(monkeypatch):
    secrets = {"LASTFM_API_KEY": "k", "LASTFM_API_SECRET": "s", "LASTFM_SESSION_KEY": "old", "SOULSEEK_USERNAME": "keep"}
    store = {"LASTFM_USERNAME": "joe", "APP_NAME": "DebriPod"}
    monkeypatch.setattr(settings_module, "saved_status", lambda user_id: {k: {"saved": bool(v)} for k, v in secrets.items()})
    monkeypatch.setattr(settings_module, "set_secret", lambda user_id, key, value: secrets.__setitem__(key, value))
    monkeypatch.setattr(settings_module.settings_repository, "load", lambda user_id: dict(store))
    monkeypatch.setattr(settings_module.settings_repository, "save", lambda values, user_id: store.update(values))

    assert settings_module.retire_user_lastfm_credentials("u1") is True
    assert secrets == {"LASTFM_API_KEY": "", "LASTFM_API_SECRET": "", "LASTFM_SESSION_KEY": "", "SOULSEEK_USERNAME": "keep"}
    assert store["LASTFM_USERNAME"] == "" and store["APP_NAME"] == "DebriPod"

    # A session made with the new sign-in is never touched.
    secrets["LASTFM_SESSION_KEY"] = "new"
    assert settings_module.retire_user_lastfm_credentials("u1") is False
    assert secrets["LASTFM_SESSION_KEY"] == "new"


def test_personal_credentials_are_no_longer_settings():
    for key in ("LASTFM_API_KEY", "LASTFM_API_SECRET", "LASTFM_CALLBACK_URL"):
        assert key not in settings_module.APP_SETTING_KEYS
    assert "LASTFM_SIGNER_URL" in settings_module.SERVER_SETTING_KEYS
