from __future__ import annotations

import asyncio
import json
import logging
import re
import time
from dataclasses import dataclass, field
from typing import Any, Dict, Optional
from urllib.parse import quote, urlsplit

from ..secrets import set_secret
from ..storage.lastfm import load_loved, save_loved
from ..storage import settings as settings_repository
from .http import HttpClient, HttpStatusError

# Address of the server that signs Last.fm requests with DebriPod's shared
# secret, so the secret never ships with the app. Used when the owner leaves
# the LASTFM_SIGNER_URL setting empty.
DEFAULT_LASTFM_SIGNER_URL = "https://debripod-lastfm.debripod.workers.dev"

LASTFM_ERROR_INVALID_SESSION = 9
LASTFM_ERROR_NOT_AUTHORIZED_YET = 14

_HEX32 = re.compile(r"[0-9a-f]{32}")


class LastfmError(RuntimeError):
    def __init__(self, message: str, code: int = 0):
        self.code = int(code or 0)
        super().__init__(message)


class LastfmSignerError(LastfmError):
    """The signing server is missing, unreachable or misconfigured."""


def signer_endpoint(value: str) -> str:
    """Return the full signing URL, or "" when the address cannot be used.

    Session keys pass through the signing server, so plain http is only
    accepted for a server on this machine.
    """
    url = str(value or "").strip() or DEFAULT_LASTFM_SIGNER_URL
    try:
        parts = urlsplit(url)
        host = parts.hostname or ""
    except ValueError:
        return ""
    local = host in {"localhost", "127.0.0.1", "::1"}
    if not host or not (parts.scheme == "https" or (parts.scheme == "http" and local)):
        return ""
    path = parts.path.rstrip("/")
    return f"{parts.scheme}://{parts.netloc}{path if path.endswith('/sign') else path + '/sign'}"


@dataclass(slots=True)
class LastfmClient:
    """Per-user Last.fm state and requests backed by one shared HTTP client."""

    user_id: str
    settings: dict[str, Any]
    http: HttpClient
    session_username: str = ""
    tracks: dict[str, int] = field(default_factory=dict)
    loved_updated: int = 0
    _background_tasks: set[asyncio.Task[Any]] = field(default_factory=set)
    # (token, api_key, signature) of the login being approved. The signature
    # never changes for a token, so polling does not ask the signer each time.
    _login_signature: tuple[str, str, str] = ("", "", "")

    def __post_init__(self) -> None:
        self.user_id = str(self.user_id or "").strip()
        self.session_username = str(self.settings.get("LASTFM_USERNAME") or "").strip()
        self.tracks, self.loved_updated = load_loved(self.user_id)

    @property
    def signer_url(self) -> str:
        return signer_endpoint(str(self.settings.get("LASTFM_SIGNER_URL") or ""))

    @property
    def session_key(self) -> str:
        return str(self.settings.get("LASTFM_SESSION_KEY") or "").strip()

    @property
    def api_root(self) -> str:
        return str(self.settings.get("LASTFM_API_ROOT") or "https://ws.audioscrobbler.com/2.0/").strip()

    @property
    def timeout(self) -> int:
        try:
            return max(1, int(self.settings.get("LASTFM_REQUEST_TIMEOUT_SECONDS") or 12))
        except Exception:
            return 12

    def available(self) -> bool:
        """True when a user can connect an account on this server."""
        return bool(self.signer_url)

    def enabled(self) -> bool:
        return bool(self.available() and self.session_key)

    async def _sign(self, params: Dict[str, str]) -> tuple[str, str]:
        """Ask the signing server for (api_key, api_sig)."""
        url = self.signer_url
        if not url:
            raise LastfmSignerError("Last.fm is not set up on this server")
        try:
            signed = await self.http.json("POST", url, json_body={"params": params}, timeout=self.timeout)
        except Exception as exc:
            raise LastfmSignerError("The Last.fm signing server could not be reached") from exc
        signed = signed if isinstance(signed, dict) else {}
        api_key = str(signed.get("api_key") or "").strip()
        api_sig = str(signed.get("api_sig") or "").strip()
        if not _HEX32.fullmatch(api_key) or not _HEX32.fullmatch(api_sig):
            raise LastfmSignerError("The Last.fm signing server has no valid API key")
        return api_key, api_sig

    async def _api(self, method: str, params: Dict[str, Any] | None = None, *, auth: bool = False, verb: str = "POST", signature: tuple[str, str] | None = None) -> Dict[str, Any]:
        payload: Dict[str, str] = {"method": method}
        payload.update({key: _lastfm_param_str(value) for key, value in (params or {}).items()})
        session_key = self.session_key if auth else ""
        if auth:
            if not session_key:
                raise LastfmError("Last.fm is not connected")
            payload["sk"] = session_key
        api_key, api_sig = signature or await self._sign(payload)
        payload.update({"api_key": api_key, "api_sig": api_sig, "format": "json"})
        try:
            response = await self.http.json(verb, self.api_root, timeout=self.timeout, **{"data" if verb == "POST" else "params": payload})
        except HttpStatusError as exc:
            # Last.fm reports its own errors in the body of a 4xx response.
            try:
                response = json.loads(exc.body)
            except ValueError:
                response = None
            if not isinstance(response, dict) or not response.get("error"):
                raise LastfmError(f"Last.fm returned HTTP {exc.status}") from exc
        if isinstance(response, dict) and response.get("error"):
            code = _int_or_zero(response.get("error"))
            if code == LASTFM_ERROR_INVALID_SESSION and session_key and session_key == self.session_key:
                # Access was revoked on Last.fm, or the API key was replaced.
                self.disconnect()
            raise LastfmError(str(response.get("message") or "Last.fm API error"), code)
        return response if isinstance(response, dict) else {}

    def _persist_session(self, session_key: str, username: str) -> None:
        clean_key = str(session_key or "").strip()
        self.settings["LASTFM_SESSION_KEY"] = clean_key
        self.settings["LASTFM_USERNAME"] = str(username or "").strip()
        self.settings["LASTFM_SESSION_UPDATED"] = int(time.time())
        set_secret(self.user_id, "LASTFM_SESSION_KEY", clean_key)
        stored = settings_repository.load(self.user_id)
        stored.update({
            "LASTFM_USERNAME": self.settings["LASTFM_USERNAME"],
            "LASTFM_SESSION_UPDATED": self.settings["LASTFM_SESSION_UPDATED"],
        })
        settings_repository.save(stored, self.user_id)
        self.session_username = self.settings["LASTFM_USERNAME"]

    def disconnect(self) -> None:
        """Forget this user's Last.fm session. Loved tracks stay saved locally."""
        self._persist_session("", "")

    async def auth_start(self) -> Dict[str, Any]:
        api_key, api_sig = await self._sign({"method": "auth.getToken"})
        response = await self._api("auth.getToken", signature=(api_key, api_sig))
        token = str((response.get("token") or {}).get("#text") if isinstance(response.get("token"), dict) else response.get("token") or "").strip()
        if not token:
            raise LastfmError("Could not get a Last.fm token")
        return {"token": token, "auth_url": f"https://www.last.fm/api/auth/?api_key={quote(api_key)}&token={quote(token, safe='')}"}

    async def auth_finish(self, token: str) -> Dict[str, Any]:
        """Exchange an approved token for a session.

        Returns ``{"pending": True}`` while the user has not approved it yet.
        """
        clean_token = str(token or "").strip()
        if not clean_token:
            raise LastfmError("Missing token")
        if self._login_signature[0] != clean_token:
            self._login_signature = (clean_token, *await self._sign({"method": "auth.getSession", "token": clean_token}))
        try:
            response = await self._api("auth.getSession", {"token": clean_token}, signature=self._login_signature[1:])
        except LastfmError as exc:
            if exc.code == LASTFM_ERROR_NOT_AUTHORIZED_YET:
                return {"pending": True}
            raise
        session = response.get("session") if isinstance(response.get("session"), dict) else {}
        key = str(session.get("key") or "").strip()
        username = str(session.get("name") or "").strip()
        if not key:
            raise LastfmError("Missing session key")
        self._login_signature = ("", "", "")
        self._persist_session(key, username)
        self.spawn(self.sync_loved_from_remote, username)
        return {"username": username}

    async def sync_loved_from_remote(self, username: str = "", max_pages: int = 20, limit: int = 200) -> int:
        account = str(username or self.session_username or "").strip()
        if not account:
            return 0
        seen = 0
        page = 1
        total_pages: int | None = None
        while page <= max(1, int(max_pages)) and (total_pages is None or page <= total_pages):
            response = await self._api("user.getLovedTracks", {"user": account, "limit": str(min(200, max(10, int(limit)))), "page": str(page)}, verb="GET")
            loved = response.get("lovedtracks") if isinstance(response.get("lovedtracks"), dict) else {}
            attr = loved.get("@attr") if isinstance(loved.get("@attr"), dict) else {}
            try:
                total_pages = int(attr.get("totalPages") or 0) or None
            except Exception:
                total_pages = None
            rows = loved.get("track")
            rows = rows if isinstance(rows, list) else ([rows] if isinstance(rows, dict) else [])
            if not rows:
                break
            for row in rows:
                artist_data = row.get("artist") if isinstance(row, dict) else {}
                artist = str(artist_data.get("name") or artist_data.get("#text") or "") if isinstance(artist_data, dict) else str(artist_data or "")
                title = str(row.get("name") or "") if isinstance(row, dict) else ""
                key = _lastfm_track_key(artist, title, "")
                if key.strip():
                    self.tracks[key] = 1
                    seen += 1
            page += 1
        if seen:
            self._save_loved()
        return seen

    def _save_loved(self) -> None:
        self.loved_updated = save_loved(self.tracks, self.user_id)

    def is_loved(self, artist: str, title: str, album: str = "") -> bool:
        return bool(self.tracks.get(_lastfm_track_key(artist, title, album)) or self.tracks.get(_lastfm_track_key(artist, title, "")))

    def set_loved_local(self, artist: str, title: str, album: str, loved: bool) -> bool:
        key = _lastfm_track_key(artist, title, album)
        broad = _lastfm_track_key(artist, title, "")
        if not key.strip():
            return False
        if loved:
            self.tracks[key] = 1
            self.tracks[broad] = 1
        else:
            self.tracks.pop(key, None)
            self.tracks.pop(broad, None)
        self._save_loved()
        return True

    async def remote_is_loved(self, artist: str, title: str, username: str = "") -> Optional[bool]:
        account = str(username or self.session_username or "").strip()
        if not artist or not title or not account:
            return None
        try:
            response = await self._api("track.getInfo", {"artist": artist, "track": title, "username": account, "autocorrect": "1"}, verb="GET")
            track = response.get("track") if isinstance(response.get("track"), dict) else {}
            return str(track.get("userloved")).strip() == "1" if track.get("userloved") is not None else None
        except Exception:
            return None

    async def love_track(self, artist: str, title: str) -> bool:
        await self._api("track.love", {"artist": artist, "track": title}, auth=True)
        return True

    async def unlove_track(self, artist: str, title: str) -> bool:
        await self._api("track.unlove", {"artist": artist, "track": title}, auth=True)
        return True

    async def update_now_playing(self, artist: str, title: str, album: str = "", duration: Optional[int] = None) -> bool:
        payload: Dict[str, Any] = {"artist": artist, "track": title}
        if album:
            payload["album"] = album
        if duration and int(duration) > 0:
            payload["duration"] = str(int(duration))
        await self._api("track.updateNowPlaying", payload, auth=True)
        return True

    async def scrobble(self, artist: str, title: str, album: str = "", duration: Optional[int] = None, start_ts: Optional[int] = None) -> bool:
        payload: Dict[str, Any] = {"artist[0]": artist, "track[0]": title, "timestamp[0]": str(int(start_ts) if start_ts else int(time.time()))}
        if album:
            payload["album[0]"] = album
        if duration and int(duration) > 0:
            payload["duration[0]"] = str(int(duration))
        await self._api("track.scrobble", payload, auth=True)
        return True

    def spawn(self, operation, *args: Any) -> None:
        if not self.enabled():
            return
        try:
            loop = asyncio.get_running_loop()
        except RuntimeError:
            return
        task = loop.create_task(operation(*args), name=f"lastfm:{self.user_id}")
        self._background_tasks.add(task)
        task.add_done_callback(self._background_done)

    def _background_done(self, task: asyncio.Task[Any]) -> None:
        self._background_tasks.discard(task)
        error = None if task.cancelled() else task.exception()
        if error is not None:
            logging.warning("Last.fm background request failed: %s", error)


def _int_or_zero(value: Any) -> int:
    try:
        return int(value)
    except (TypeError, ValueError):
        return 0


def _lastfm_param_str(v: Any) -> str:
    if v is None:
        return ""
    return str(v)


def _lastfm_track_key(artist: str, title: str, album: str = "") -> str:
    a = (artist or "").strip().lower()
    t = (title or "").strip().lower()
    b = (album or "").strip().lower()
    return a + "\n" + t + "\n" + b
