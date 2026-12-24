from __future__ import annotations

from typing import Any, Iterable, List, Optional

from .models import DebridFile, DebridPreview, DebridResolvedLink


class DebridProviderError(RuntimeError):
    pass


class DebridAuthError(DebridProviderError):
    pass


async def request_text(http: Any, method: str, url: str, *, token: str, label: str, timeout: float, **kwargs: Any) -> tuple[int, str]:
    """Shared request skeleton for the debrid providers.

    Sends the bearer token, turns HTTP error statuses into (status, body), reports other
    failures by exception type only (URLs can carry tokens), and raises DebridAuthError
    on 401/403. Each provider then parses its own payload format.
    """
    from ..http import HttpStatusError
    if not token:
        raise DebridAuthError(f"{label} token is missing.")
    try:
        body, _headers, status = await http.bytes(
            method,
            url,
            headers={"Authorization": f"Bearer {token}", "User-Agent": "DebriPod/1.0"},
            timeout=timeout,
            **kwargs,
        )
        text = body.decode("utf-8", "replace")
    except HttpStatusError as exc:
        status, text = exc.status, exc.body
    except Exception as exc:
        raise DebridProviderError(f"Debrid request failed ({type(exc).__name__})") from exc
    if status in {401, 403}:
        raise DebridAuthError(f"{label} rejected the configured token.")
    return int(status), text


class DebridProviderBase:
    id: str = ""
    label: str = ""

    async def validate_token(self) -> dict:
        raise NotImplementedError

    async def preview_magnet(self, magnet: str) -> DebridPreview:
        raise NotImplementedError

    async def refresh_preview(self, provider_task_id: str) -> DebridPreview:
        raise NotImplementedError

    async def prepare_selected_files(
        self,
        *,
        magnet: str,
        provider_task_id: str,
        selected_file_ids: Iterable[str],
        timeout_seconds: int,
        poll_interval_seconds: int,
    ) -> List[DebridFile]:
        raise NotImplementedError

    async def resolve_file_url(self, file: DebridFile) -> DebridResolvedLink:
        raise NotImplementedError

    async def delete_task_best_effort(self, provider_task_id: Optional[str]) -> None:
        return None
