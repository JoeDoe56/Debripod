from __future__ import annotations

import asyncio
import gzip
import json

from aiohttp import web
from aiohttp.test_utils import TestClient, TestServer

from debripod.factory import compression_middleware


BIG = {"items": [{"n": i, "name": "track-" + str(i)} for i in range(400)]}
SMALL = {"ok": True}


def _app(file_path):
    app = web.Application(middlewares=[compression_middleware])

    async def big(request):
        return web.json_response(BIG)

    async def small(request):
        return web.json_response(SMALL)

    async def text(request):
        return web.Response(text="x" * 5000, content_type="text/plain")

    async def stream(request):
        resp = web.StreamResponse(headers={"Content-Type": "application/json"})
        await resp.prepare(request)
        await resp.write(json.dumps(BIG).encode())
        await resp.write_eof()
        return resp

    async def file_resp(request):
        return web.FileResponse(file_path, headers={"Content-Type": "application/json"})

    async def missing(request):
        raise web.HTTPNotFound(text=json.dumps({"error": "x" * 2000}), content_type="application/json")

    app.router.add_get("/big", big)
    app.router.add_get("/small", small)
    app.router.add_get("/text", text)
    app.router.add_get("/stream", stream)
    app.router.add_get("/file", file_resp)
    app.router.add_get("/missing", missing)
    return app


def _run(file_path, scenario):
    async def go():
        client = TestClient(TestServer(_app(file_path)))
        await client.start_server()
        try:
            return await scenario(client)
        finally:
            await client.close()

    return asyncio.run(go())


def test_large_json_with_gzip_is_compressed_and_decodes(tmp_path):
    async def scenario(client):
        resp = await client.get("/big", headers={"Accept-Encoding": "gzip"}, auto_decompress=False)
        assert resp.status == 200
        assert resp.headers["Content-Encoding"] == "gzip"
        assert "Accept-Encoding" in resp.headers["Vary"]
        raw = await resp.read()
        assert json.loads(gzip.decompress(raw)) == BIG

    _run(tmp_path / "unused.json", scenario)


def test_small_json_is_not_compressed(tmp_path):
    async def scenario(client):
        resp = await client.get("/small", headers={"Accept-Encoding": "gzip"})
        assert resp.status == 200
        assert "Content-Encoding" not in resp.headers
        assert await resp.json() == SMALL

    _run(tmp_path / "unused.json", scenario)


def test_no_accept_encoding_is_not_compressed(tmp_path):
    async def scenario(client):
        resp = await client.get("/big", headers={"Accept-Encoding": "identity"})
        assert resp.status == 200
        assert "Content-Encoding" not in resp.headers
        assert await resp.json() == BIG

    _run(tmp_path / "unused.json", scenario)


def test_non_json_is_untouched(tmp_path):
    async def scenario(client):
        resp = await client.get("/text", headers={"Accept-Encoding": "gzip"})
        assert resp.status == 200
        assert "Content-Encoding" not in resp.headers
        assert await resp.text() == "x" * 5000

    _run(tmp_path / "unused.json", scenario)


def test_stream_response_is_untouched(tmp_path):
    async def scenario(client):
        resp = await client.get("/stream", headers={"Accept-Encoding": "gzip"})
        assert resp.status == 200
        assert "Content-Encoding" not in resp.headers
        assert await resp.json() == BIG

    _run(tmp_path / "unused.json", scenario)


def test_file_response_is_untouched(tmp_path):
    file_path = tmp_path / "data.json"
    file_path.write_text(json.dumps(BIG), encoding="utf-8")

    async def scenario(client):
        resp = await client.get("/file", headers={"Accept-Encoding": "gzip"})
        assert resp.status == 200
        assert "Content-Encoding" not in resp.headers
        assert await resp.json() == BIG

    _run(file_path, scenario)


def test_error_response_keeps_status_and_body(tmp_path):
    async def scenario(client):
        resp = await client.get("/missing", headers={"Accept-Encoding": "gzip"})
        assert resp.status == 404
        assert (await resp.json())["error"] == "x" * 2000

    _run(tmp_path / "unused.json", scenario)
