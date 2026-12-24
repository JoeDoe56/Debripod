from __future__ import annotations

import json
from pathlib import Path

from aiohttp import web

ICON_VERSION = "dev"
ASSET_VERSION = "dev"
PROJECT_ICON_DIR = Path(__file__).resolve().parents[2] / "icons"
STATIC_ICON_DIR = Path(__file__).resolve().parents[1] / "static" / "icons"
IMMUTABLE_CACHE = "public, max-age=31536000, immutable"

SVG_ICON_NAMES = frozenset(
    {
        "button2_seek-mode_liked-active.svg",
        "button2_seek-mode_liked-inactive.svg",
        "button3_next-track.svg",
        "button3_seek-mode_skip-forward.svg",
        "button4_media-paused.svg",
        "button4_media-playing.svg",
        "button5_previous-track.svg",
        "button5_seek-mode_skip-back.svg",
        "debripod-app-icon.svg",
        "shuffleactivefull-fixed.svg",
        "shuffleinactivefull-fixed.svg",
    }
)
STATIC_ICON_NAMES = frozenset(
    {"favicon.ico", "icon-16.png", "icon-32.png", "icon-180.png", "icon-192.png", "icon-512.png"}
)


def configure_asset_versions(*, asset_version: str | None = None, icon_version: str | None = None) -> None:
    global ASSET_VERSION, ICON_VERSION
    if asset_version:
        ASSET_VERSION = str(asset_version)
    if icon_version:
        ICON_VERSION = str(icon_version)


def _immutable_file(directory: Path, filename: str, *, mimetype: str | None = None, request: web.Request | None = None):
    path = directory / filename
    if not path.is_file():
        raise web.HTTPNotFound()
    response = web.FileResponse(path)
    if mimetype:
        response.content_type = mimetype
    versioned = request is not None and request.query.get("v") == ICON_VERSION
    response.headers["Cache-Control"] = IMMUTABLE_CACHE if versioned else "no-cache"
    return response


def register_icon_routes(app) -> None:
    async def icon_asset(request: web.Request):
        filename = request.match_info["filename"]
        if filename in SVG_ICON_NAMES and (PROJECT_ICON_DIR / filename).is_file():
            return _immutable_file(PROJECT_ICON_DIR, filename, mimetype="image/svg+xml", request=request)
        if filename in STATIC_ICON_NAMES and (STATIC_ICON_DIR / filename).is_file():
            return _immutable_file(STATIC_ICON_DIR, filename, request=request)
        raise web.HTTPNotFound()

    single_file_routes = {
        "/favicon.ico": ("favicon.ico", "image/x-icon"),
        "/apple-touch-icon.png": ("icon-180.png", "image/png"),
        "/apple-touch-icon-precomposed.png": ("icon-180.png", "image/png"),
        "/icon-192.png": ("icon-192.png", "image/png"),
        "/icon-512.png": ("icon-512.png", "image/png"),
    }

    def _single_file_handler(filename: str, mimetype: str):
        async def handler(request: web.Request):
            return _immutable_file(STATIC_ICON_DIR, filename, mimetype=mimetype, request=request)
        return handler

    async def site_webmanifest(_request: web.Request):
        manifest = {
            "name": "DebriPod",
            "short_name": "DebriPod",
            "start_url": "/",
            "display": "standalone",
            "background_color": "#0b0b0c",
            "theme_color": "#0b0b0c",
            "icons": [
                {
                    "src": f"/icon-192.png?v={ICON_VERSION}",
                    "sizes": "192x192",
                    "type": "image/png",
                    "purpose": "any",
                },
                {
                    "src": f"/icon-512.png?v={ICON_VERSION}",
                    "sizes": "512x512",
                    "type": "image/png",
                    "purpose": "any",
                },
            ],
        }
        return web.Response(
            text=json.dumps(manifest),
            content_type="application/manifest+json",
            headers={"Cache-Control": "no-cache"},
        )

    app.router.add_get("/icons/{filename:.*}", icon_asset)
    for path, (filename, mimetype) in single_file_routes.items():
        app.router.add_get(path, _single_file_handler(filename, mimetype))
    app.router.add_get("/site.webmanifest", site_webmanifest)
