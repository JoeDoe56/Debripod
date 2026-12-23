from __future__ import annotations

import asyncio
import base64
import json
from urllib.parse import unquote

from aiohttp import web

from ..factory import SERVICES_KEY
from ..runtime_state import *
from ..runtime_downloads import *
from ..runtime_route_state import *
from ..storage.tasks import save_task_metadata
from ..Services.debrid import get_active_provider
from ..Library.roots import path_allowed_for_user
from ..auth import UserContext, current_user
from ..storage import users as user_repository
from ..user_runtime import UserRuntime
from ..event_log import emit as _emit_event
from .tools import TOOLS, ToolError, Tools


async def _mcp_runtime(request: web.Request) -> UserRuntime:
    """MCP always runs as the current server owner's isolated runtime."""
    owner = next((item for item in user_repository.list_users() if str(item.get("role") or "") == "owner"), None)
    if owner is None:
        raise web.HTTPUnauthorized(text="No owner account is available")
    user = UserContext(str(owner.get("user_id") or ""), str(owner.get("username") or ""), "owner")
    registry = request.app[SERVICES_KEY].user_runtimes
    if registry is None:
        raise RuntimeError("User runtime registry is unavailable")
    return await registry.get_user_runtime(user)

def _mcp_allowed_origins(request: web.Request) -> List[str]:
    allowed = {f"http://127.0.0.1:{PORT}", f"http://localhost:{PORT}"}
    try:
        allowed.add(f"{request.scheme}://{request.host}")
    except Exception:
        pass
    return sorted(x for x in allowed if x)


def _mcp_is_loopback_host(host: str) -> bool:
    h = str(host or '').strip().lower().strip('[]')
    if not h:
        return False
    return h in {'localhost', '127.0.0.1', '::1'}


def _mcp_validate_origin(request: web.Request) -> Optional[web.Response]:
    origin = (request.headers.get('Origin') or '').strip()
    if not origin:
        return None
    if origin.lower() == 'null':
        return None
    try:
        parsed = urlparse(origin)
        norm = f"{parsed.scheme}://{parsed.netloc}"
        host = (parsed.hostname or '').strip().lower()
    except Exception:
        norm = origin
        host = ''
    if norm in _mcp_allowed_origins(request):
        return None
    if _mcp_is_loopback_host(host):
        return None
    try:
        req_host = (request.host or '').split(':', 1)[0].strip().lower()
    except Exception:
        req_host = ''
    if req_host and host and host == req_host:
        return None
    return web.Response(text='Forbidden', status=403, content_type='text/plain')


def _mcp_refuse_disallowed_download(runtime: UserRuntime, path: str) -> None:
    """Non-owners may download only into folders inside USER_ALLOWED_FOLDERS (an empty path is refused)."""
    if str(getattr(runtime, 'role', '') or '') == 'owner':
        return
    from ..settings import load_server_settings
    allowed = load_server_settings().get('USER_ALLOWED_FOLDERS') or []
    if not path_allowed_for_user(path, False, allowed):
        raise RuntimeError('That download folder is outside the folders the owner allows for users.')


async def _mcp_start_debrid_download(title: str, magnet: str, http, runtime: UserRuntime) -> dict:
    if not magnet.startswith('magnet:?'):
        raise RuntimeError('Invalid magnet')
    download_dir = str(runtime.settings.get("DOWNLOAD_DIR") or "").strip()
    if not download_dir:
        raise RuntimeError('Pick the Debrid folder in Downloads settings before downloading.')
    _mcp_refuse_disallowed_download(runtime, download_dir)
    provider = get_active_provider(runtime.settings, int(runtime.settings.get("REQUEST_TIMEOUT_SECONDS") or 25), http)
    preview = await provider.preview_magnet(magnet)
    file_ids = [item.file_id for item in preview.files]
    if not file_ids:
        raise RuntimeError('No files found in torrent')
    task_id = uuid.uuid4().hex
    task_dir = os.path.join(download_dir, sanitize_folder_name(f"{task_id[:8]}_{title}"))
    await asyncio.to_thread(os.makedirs, task_dir, exist_ok=True)
    t = Task(
        id=task_id,
        title=title or 'Torrent',
        magnet=magnet,
        task_dir=task_dir,
        owner_user_id=runtime.user_id,
        source='debrid',
        state='queued',
        message='Queued',
        debrid_provider=provider.id,
        debrid_task_id=preview.provider_task_id,
        debrid_selected_file_ids=file_ids,
    )
    with TASKS_LOCK:
        TASKS[task_id] = t
    await asyncio.to_thread(save_task_metadata, t, original_result_title=title, remote_files=preview.files, selected_file_ids=file_ids, version=str(VERSION))
    asyncio.create_task(worker(task_id), name=f"debrid-download:{task_id}")
    return {'task_id': task_id, 'task_dir': task_dir, 'provider': provider.id, 'debrid_task_id': preview.provider_task_id, 'selected_file_count': len(file_ids)}


async def _mcp_start_slsk_download(user: str, directory: str, files_in: List[Dict[str, Any]], runtime: UserRuntime, title: str = '') -> dict:
    svc = runtime.soulseek_service
    if not svc or not svc.is_ready():
        raise RuntimeError('Soulseek is not configured or failed to start')
    soulseek_download_dir = str(runtime.settings.get("SOULSEEK_DOWNLOAD_DIR") or "").strip()
    _mcp_refuse_disallowed_download(runtime, soulseek_download_dir)
    task_download_dir = svc.task_download_dir(directory)
    try:
        await asyncio.to_thread(os.makedirs, task_download_dir, exist_ok=True)
    except Exception:
        task_download_dir = soulseek_download_dir
    files: List[Dict[str, Any]] = []
    remote_paths: List[str] = []
    for it in files_in or []:
        rp = _slsk_norm_remote_path(str((it or {}).get('remote_path') or '').strip())
        if not rp:
            continue
        try:
            sz = int((it or {}).get('size') or 0)
        except Exception:
            sz = 0
        remote_paths.append(rp)
        rel = _slsk_relative_under_directory(directory, rp)
        rel_parts = [x for x in _slsk_norm_remote_path(rel).split('\\') if x]
        local_path = os.path.join(task_download_dir, *rel_parts) if rel_parts else task_download_dir
        incoming_path = svc.expected_incoming_path(rp)
        files.append({
            'user': user,
            'directory': directory,
            'remote_path': rp,
            'file_id': hashlib.sha1((user + '|' + rp).encode('utf-8', 'ignore')).hexdigest()[:16],
            'name': _slsk_norm_remote_path(rp).split('\\')[-1],
            'total': sz,
            'done': 0,
            'state': 'queued',
            'state_raw': 'queued',
            'error': '',
            'paused': False,
            'canceled': False,
            'local_path': local_path,
            'incoming_path': incoming_path,
            'speed': 0.0,
        })
    if not user or not remote_paths:
        raise RuntimeError('Missing user or selected files')
    if not title:
        base = directory.split('\\')[-1] if directory else ''
        title = f"Soulseek: {user} {base}".strip()
    task_id = uuid.uuid4().hex
    t = Task(
        id=task_id,
        title=title,
        magnet='',
        task_dir=task_download_dir,
        owner_user_id=runtime.user_id,
        source='soulseek',
        state='queued',
        message='Queued',
        slsk_user=user,
        slsk_directory=directory,
        slsk_files=files,
    )
    with TASKS_LOCK:
        TASKS[task_id] = t
    await asyncio.to_thread(save_task_metadata, t, original_result_title=title, remote_files=files, selected_file_ids=[item.get('file_id') for item in files], version=str(VERSION))
    await svc.enqueue_downloads_async(task_id, user, remote_paths)
    return {'task_id': task_id, 'task_dir': task_download_dir, 'file_count': len(remote_paths), 'user': user, 'directory': directory}


# Protocol. The server keeps no sessions: every request stands alone, in every version.

MODERN_VERSION = "2026-07-28"
LEGACY_VERSIONS = ("2025-11-25", "2025-06-18", "2025-03-26")
SUPPORTED_VERSIONS = [MODERN_VERSION, *LEGACY_VERSIONS]
_META = "io.modelcontextprotocol/"
_CAPABILITIES = {"tools": {}, "resources": {}, "prompts": {}}
INSTRUCTIONS = (
    "DebriPod is the person's own music and video library, with search and downloads. "
    "Use debripod_library to see what they own and debripod_search to find anything, owned or not. "
    "Every row has a short id: pass it to debripod_details, debripod_download or the playlist tools exactly as given. "
    "Lists are paged: continue with offset = next_offset. Only download when the person asked for it."
)

# Resources read the same data as the tools: uri -> (name, description, tool, arguments).
_RESOURCES = {
    "debripod://library": ("Library overview", "How many artists, albums, songs, movies and shows there are.", "library", {"section": "overview"}),
    "debripod://playlists": ("Playlists", "All playlists and smart playlists.", "library", {"section": "playlists", "limit": 100}),
    "debripod://recent": ("Recently played", "What is playing and what was played recently.", "recent", {}),
    "debripod://downloads": ("Downloads", "The newest downloads and their state.", "downloads", {}),
}
_TEMPLATES = {
    "debripod://playlists/": ("{name}", "Playlist", "The songs in one playlist.", "playlist", "playlist"),
    "debripod://items/": ("{id}", "Item details", "One song, album or video by its id.", "details", "id"),
}
_PROMPTS = {
    "find_and_download": (
        "Find and download", "Find the best copy of something and download it.", "what", "What to find, for example an artist and album.",
        "Find this for me in DebriPod and download the best copy: {value}\n\nCheck my library first and stop if I already own it. "
        "Otherwise search all sources, compare the few best results (completeness, quality, seeders) and download one. Tell me what you chose and why."),
    "make_smart_playlist": (
        "Make a smart playlist", "Turn a description into a smart playlist.", "description", "What the playlist should contain.",
        "Make a DebriPod smart playlist for this: {value}\n\nLook up the exact artist, album and genre names in my library first, because rules only match "
        "exact names. Then save the playlist and tell me the rules and how many songs match."),
    "suggest_next": (
        "Suggest what to play", "Suggest something from the library based on recent plays.", "mood", "A mood or wish, if any.",
        "Suggest what I should play or watch next from my DebriPod library. Mood or wish: {value}\n\nLook at what I played recently and what I own, "
        "then give me three suggestions with a one-line reason each."),
}


class RpcError(Exception):
    def __init__(self, code: int, message: str, status: int = 400, data: Any = None):
        super().__init__(message)
        self.code, self.message, self.status, self.data = code, message, status, data


def _mcp_text(value: Any) -> str:
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"))


def _mcp_response(payload: Any, status: int = 200) -> web.Response:
    return web.json_response(payload, status=status, headers={"Cache-Control": "no-store"})


def _mcp_error_body(msg_id: Any, exc: RpcError) -> dict:
    return {"jsonrpc": "2.0", "id": msg_id, "error": {"code": exc.code, "message": exc.message, **({"data": exc.data} if exc.data is not None else {})}}


def _mcp_header_text(value: str) -> str:
    """Names that are not plain ASCII arrive as =?base64?...?=."""
    if value.startswith("=?base64?") and value.endswith("?="):
        try:
            return base64.b64decode(value[9:-2], validate=True).decode("utf-8")
        except ValueError:
            return ""
    return value


def _mcp_is_modern(headers: Any, msg: dict) -> bool:
    """Check the version of a request. True for 2026-07-28, False for versions with an initialize handshake."""
    method, params = msg.get("method"), msg.get("params") if isinstance(msg.get("params"), dict) else {}
    meta = params.get("_meta") if isinstance(params.get("_meta"), dict) else {}
    header, body = str(headers.get("MCP-Protocol-Version") or "").strip(), meta.get(_META + "protocolVersion")
    if body is None and header != MODERN_VERSION:
        if header and header not in LEGACY_VERSIONS and method != "initialize":
            raise RpcError(-32022, "Unsupported protocol version", data={"supported": SUPPORTED_VERSIONS, "requested": header})
        return False
    if "id" not in msg and body is None:
        return True
    if header != body:
        raise RpcError(-32020, "The MCP-Protocol-Version header and the version in _meta do not match")
    if body != MODERN_VERSION:
        raise RpcError(-32022, "Unsupported protocol version", data={"supported": SUPPORTED_VERSIONS, "requested": str(body)})
    if str(headers.get("Mcp-Method") or "").strip() != method:
        raise RpcError(-32020, "The Mcp-Method header does not match the method")
    if method in {"tools/call", "prompts/get", "resources/read"}:
        name = params.get("uri" if method == "resources/read" else "name")
        if _mcp_header_text(str(headers.get("Mcp-Name") or "").strip()) != name:
            raise RpcError(-32020, "The Mcp-Name header does not match the request")
    return True


async def _mcp_call_tool(params: dict, tools: Tools) -> dict:
    name, args = str(params.get("name") or ""), params.get("arguments")
    spec = next((tool for tool in TOOLS if tool["name"] == name), None)
    if spec is None:
        raise RpcError(-32602, f'Unknown tool "{name}". Use: {", ".join(tool["name"] for tool in TOOLS)}.')
    args = args if isinstance(args, dict) else {}
    _emit_event("ai", "info", f"MCP tool {name}", source="mcp", kind="tool-call")
    try:
        unknown = [key for key in args if key not in spec["inputSchema"]["properties"]]
        if unknown:
            raise ToolError(f'Unknown argument: {", ".join(unknown)}. This tool takes: {", ".join(spec["inputSchema"]["properties"])}.')
        return {"content": [{"type": "text", "text": _mcp_text(await tools.call(name, args))}], "isError": False}
    except ToolError as exc:
        message = str(exc)
    except Exception as exc:
        _emit_event("ai", "error", f"MCP tool {name} failed: {type(exc).__name__}: {exc}"[:500], source="mcp", kind="tool-error")
        message = f"DebriPod hit an unexpected error ({type(exc).__name__}). The details are in its log."
    return {"content": [{"type": "text", "text": "Error: " + message}], "isError": True}


async def _mcp_read_resource(params: dict, tools: Tools) -> dict:
    uri = str(params.get("uri") or "")
    if uri in _RESOURCES:
        _name, _about, tool, args = _RESOURCES[uri]
    else:
        prefix = next((item for item in _TEMPLATES if uri.startswith(item) and len(uri) > len(item)), "")
        if not prefix:
            raise RpcError(-32602, f"Unknown resource: {uri}", data={"uri": uri})
        tool, args = _TEMPLATES[prefix][3], {_TEMPLATES[prefix][4]: unquote(uri[len(prefix):])}
    try:
        data = await tools.call("debripod_" + tool, args)
    except ToolError as exc:
        raise RpcError(-32602, str(exc), data={"uri": uri}) from exc
    return {"contents": [{"uri": uri, "mimeType": "application/json", "text": _mcp_text(data)}]}


def _mcp_get_prompt(params: dict) -> dict:
    name, args = str(params.get("name") or ""), params.get("arguments")
    if name not in _PROMPTS:
        raise RpcError(-32602, f'Unknown prompt "{name}"')
    _title, about, key, _help, text = _PROMPTS[name]
    value = str((args if isinstance(args, dict) else {}).get(key) or "").strip()
    if not value and name != "suggest_next":
        raise RpcError(-32602, f'"{key}" is required')
    return {"description": about, "messages": [{"role": "user", "content": {"type": "text", "text": text.replace("{value}", value or "none")}}]}


async def _mcp_dispatch(method: str, params: dict, tools: Tools, modern: bool) -> dict:
    server_info = {"name": "debripod", "title": "DebriPod", "version": str(VERSION)}
    ttl = None
    if method == "server/discover" and modern:
        out, ttl = {"supportedVersions": SUPPORTED_VERSIONS, "capabilities": _CAPABILITIES, "instructions": INSTRUCTIONS}, 3_600_000
    elif method == "initialize" and not modern:
        wanted = params.get("protocolVersion")
        return {"protocolVersion": wanted if wanted in LEGACY_VERSIONS else LEGACY_VERSIONS[0], "capabilities": _CAPABILITIES,
                "serverInfo": server_info, "instructions": INSTRUCTIONS}
    elif method == "ping" and not modern:
        return {}
    elif method == "tools/list":
        out, ttl = {"tools": TOOLS}, 3_600_000
    elif method == "tools/call":
        out = await _mcp_call_tool(params, tools)
    elif method == "resources/list":
        out, ttl = {"resources": [{"uri": uri, "name": name, "description": about, "mimeType": "application/json"}
                                  for uri, (name, about, _tool, _args) in _RESOURCES.items()]}, 3_600_000
    elif method == "resources/templates/list":
        out, ttl = {"resourceTemplates": [{"uriTemplate": prefix + variable, "name": name, "description": about, "mimeType": "application/json"}
                                          for prefix, (variable, name, about, _tool, _key) in _TEMPLATES.items()]}, 3_600_000
    elif method == "resources/read":
        out, ttl = await _mcp_read_resource(params, tools), 0
    elif method == "prompts/list":
        out, ttl = {"prompts": [{"name": name, "title": title, "description": about,
                                 "arguments": [{"name": key, "description": note, "required": name != "suggest_next"}]}
                                for name, (title, about, key, note, _text) in _PROMPTS.items()]}, 3_600_000
    elif method == "prompts/get":
        out = _mcp_get_prompt(params)
    else:
        raise RpcError(-32601, "Method not found", status=404)
    if modern:
        out = {**out, "resultType": "complete", "_meta": {_META + "serverInfo": server_info}}
        if ttl is not None:
            out.update(ttlMs=ttl, cacheScope="private")
    return out


async def _mcp_handle_message(msg: Any, headers: Any, tools: Tools) -> Tuple[Optional[dict], int]:
    """(reply, HTTP status); no reply for notifications."""
    msg_id = msg.get("id") if isinstance(msg, dict) else None
    modern = False
    try:
        if not isinstance(msg, dict) or not isinstance(msg.get("method"), str):
            raise RpcError(-32600, "Invalid Request")
        modern = _mcp_is_modern(headers, msg)
        if msg_id is None:
            return None, 202
        _emit_event("ai", "info", f"MCP {msg['method']}", source="mcp", kind="mcp-request")
        params = msg.get("params") if isinstance(msg.get("params"), dict) else {}
        return {"jsonrpc": "2.0", "id": msg_id, "result": await _mcp_dispatch(msg["method"], params, tools, modern)}, 200
    except RpcError as exc:
        # Older clients read an HTTP 404 as "session expired", so their method and parameter errors come with 200.
        status = 200 if not modern and exc.code in {-32601, -32602} else exc.status
        return _mcp_error_body(msg_id, exc), status


async def mcp_post(request: web.Request):
    bad = _mcp_validate_origin(request)
    if bad is not None:
        return bad
    try:
        body = await request.json()
    except ValueError:
        return _mcp_response(_mcp_error_body(None, RpcError(-32700, "Parse error")), 400)
    tools = Tools(await _mcp_runtime(request), request.app[SERVICES_KEY].http)
    if not isinstance(body, list):
        reply, status = await _mcp_handle_message(body, request.headers, tools)
        return web.Response(status=status) if reply is None else _mcp_response(reply, status)
    # Only 2025-03-26 clients may send several messages at once.
    if not body:
        return _mcp_response(_mcp_error_body(None, RpcError(-32600, "Invalid Request")), 400)
    replies = [reply for reply, _status in [await _mcp_handle_message(msg, request.headers, tools) for msg in body] if reply is not None]
    return _mcp_response(replies) if replies else web.Response(status=202)


async def mcp_no_stream(request: web.Request):
    """There are no sessions to end and no server-sent stream to open."""
    return _mcp_validate_origin(request) or web.Response(status=405, headers={"Allow": "POST"})


def register_mcp_routes(app: web.Application) -> None:
    app.router.add_get("/mcp", mcp_no_stream)
    app.router.add_delete("/mcp", mcp_no_stream)
    app.router.add_post("/mcp", mcp_post)


__all__ = [name for name in globals() if not name.startswith("__")]
