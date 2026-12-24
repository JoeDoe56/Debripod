"""The MCP endpoint over HTTP, for the current protocol version and the older ones."""
import asyncio
import base64
import json
from types import SimpleNamespace

import pytest
from aiohttp import web
from aiohttp.test_utils import TestClient, TestServer

from debripod.factory import SERVICES_KEY
from debripod.MCP import routes as server
from debripod.MCP import tools as mcp_tools
from debripod.MCP.library import LibraryView
from debripod.playback.state import PlaybackRuntime
from tests.test_mcp_library_view import DATA
from tests.test_mcp_search import _runtime

NEW = "2026-07-28"


@pytest.fixture
def talk(monkeypatch):
    runtime = _runtime()
    runtime.lastfm, runtime.playback = None, PlaybackRuntime()

    async def owner(_request):
        return runtime

    async def view(_self):
        return LibraryView(DATA, roots=[("r1", "Sorted"), ("r2", "debrid")])

    monkeypatch.setattr(server, "_mcp_runtime", owner)
    monkeypatch.setattr(mcp_tools.Tools, "_view", view)
    monkeypatch.setattr(mcp_tools.Tools, "_roots", lambda _self: [])
    monkeypatch.setattr(mcp_tools, "list_media_likes", lambda _user: [])

    def run(steps):
        async def main():
            app = web.Application()
            app[SERVICES_KEY] = SimpleNamespace(http=None)
            server.register_mcp_routes(app)
            async with TestClient(TestServer(app)) as client:
                async def send(body, **headers):
                    response = await client.post("/mcp", json=body, headers={key.replace("_", "-"): value for key, value in headers.items()})
                    text = await response.text()
                    return response.status, json.loads(text) if text else None
                await steps(send, client)
        asyncio.run(main())
    return run


def _rpc(method, params=None, number=1):
    return {"jsonrpc": "2.0", "id": number, "method": method, "params": params or {}}


def _modern(method, params=None, name=""):
    meta = {"io.modelcontextprotocol/protocolVersion": NEW, "io.modelcontextprotocol/clientCapabilities": {}}
    headers = {"MCP_Protocol_Version": NEW, "Mcp_Method": method, **({"Mcp_Name": name} if name else {})}
    return _rpc(method, {**(params or {}), "_meta": meta}), headers


def test_older_clients(talk):
    async def steps(send, client):
        for asked, given in [("2025-03-26", "2025-03-26"), ("2025-11-25", "2025-11-25"), ("2024-11-05", "2025-11-25")]:
            status, reply = await send(_rpc("initialize", {"protocolVersion": asked}))
            assert status == 200 and reply["result"]["protocolVersion"] == given
        assert await send({"jsonrpc": "2.0", "method": "notifications/initialized"}) == (202, None)
        _status, reply = await send(_rpc("tools/list"), MCP_Protocol_Version="2025-06-18", Mcp_Session_Id="from-before-the-update")
        assert len(reply["result"]["tools"]) == 11 and "resultType" not in reply["result"]
        _status, reply = await send(_rpc("tools/call", {"name": "debripod_library", "arguments": {"section": "albums"}}))
        result = reply["result"]
        assert json.loads(result["content"][0]["text"])["total"] == 2 and "structuredContent" not in result
        status, reply = await send([_rpc("ping"), _rpc("nope", number=2)])
        assert status == 200 and [item["id"] for item in reply] == [1, 2] and reply[1]["error"]["code"] == -32601
        assert (await client.get("/mcp")).status == 405 and (await client.delete("/mcp")).status == 405
    talk(steps)


def test_current_version(talk):
    async def steps(send, _client):
        body, headers = _modern("server/discover")
        status, reply = await send(body, **headers)
        assert status == 200 and NEW in reply["result"]["supportedVersions"] and reply["result"]["resultType"] == "complete"
        assert reply["result"]["ttlMs"] > 0 and reply["result"]["cacheScope"] == "private"
        body, headers = _modern("tools/call", {"name": "debripod_library", "arguments": {"section": "overview"}}, "debripod_library")
        assert (await send(body, **headers))[1]["result"]["isError"] is False
        assert (await send(body, **{**headers, "Mcp_Name": "other"}))[1]["error"]["code"] == -32020
        assert (await send(body, **{**headers, "MCP_Protocol_Version": "2025-11-25"}))[0] == 400
        for gone in ("ping", "initialize"):
            body, headers = _modern(gone)
            assert (await send(body, **headers))[0] == 404
        status, reply = await send(_rpc("tools/list"), MCP_Protocol_Version="2099-01-01")
        assert status == 400 and reply["error"]["code"] == -32022 and NEW in reply["error"]["data"]["supported"]
    talk(steps)


def test_tool_errors_reach_the_model(talk, monkeypatch):
    async def steps(send, _client):
        async def call(name, args):
            return (await send(_rpc("tools/call", {"name": name, "arguments": args})))[1]
        wrong = (await call("debripod_library", {"section": "songs", "artists": "x"}))["result"]
        assert wrong["isError"] and "Unknown argument: artists" in wrong["content"][0]["text"]
        assert (await call("debripod_torrent_search", {}))["error"]["code"] == -32602

        async def broken(_self, _name, _args):
            raise KeyError("secret detail")

        monkeypatch.setattr(mcp_tools.Tools, "call", broken)
        failed = (await call("debripod_recent", {}))["result"]
        assert failed["isError"] and "secret detail" not in failed["content"][0]["text"]
    talk(steps)


def test_resources_and_prompts(talk):
    async def steps(send, _client):
        listed = (await send(_rpc("resources/list")))[1]["result"]["resources"]
        for item in listed:
            reply = (await send(_rpc("resources/read", {"uri": item["uri"]})))[1]
            assert json.loads(reply["result"]["contents"][0]["text"])
        song = LibraryView(DATA).songs(query="passenger")[0]["id"]
        reply = (await send(_rpc("resources/read", {"uri": "debripod://items/" + song.replace(":", "%3A")})))[1]
        assert "Passenger" in reply["result"]["contents"][0]["text"]
        uri = "debripod://playlists/Björk"
        body, headers = _modern("resources/read", {"uri": uri}, "=?base64?" + base64.b64encode(uri.encode()).decode() + "?=")
        assert "No playlist" in (await send(body, **headers))[1]["error"]["message"]
        assert (await send(_rpc("resources/read", {"uri": "debripod://nope"})))[1]["error"]["code"] == -32602
        for prompt in (await send(_rpc("prompts/list")))[1]["result"]["prompts"]:
            key = prompt["arguments"][0]["name"]
            reply = (await send(_rpc("prompts/get", {"name": prompt["name"], "arguments": {key: "Dirt {x}"}})))[1]
            assert "Dirt {x}" in reply["result"]["messages"][0]["content"]["text"]
        assert "error" in (await send(_rpc("prompts/get", {"name": "find_and_download"})))[1]
    talk(steps)


def test_other_websites_are_refused(talk):
    async def steps(send, client):
        response = await client.post("/mcp", json=_rpc("ping"), headers={"Origin": "https://evil.example"})
        assert response.status == 403
    talk(steps)
