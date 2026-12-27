"""Standalone game server. No desktop, training, upload or administrative routes."""
from contextlib import asynccontextmanager
import mimetypes
import os

from fastapi import FastAPI
from fastapi.responses import FileResponse, RedirectResponse
from fastapi.staticfiles import StaticFiles

from .online import OnlineHub, mount_online
from .paths import ROOT
from .health import health_info


def accepts_gzip(header: str) -> bool:
    """Respect an explicit gzip preference even when a wildcard is present."""
    wildcard = False
    for item in header.lower().split(","):
        coding, *params = (part.strip() for part in item.split(";"))
        if coding not in ("gzip", "*"):
            continue
        quality = 1.0
        for param in params:
            name, _, value = param.partition("=")
            if name.strip() == "q":
                try:
                    quality = float(value)
                except ValueError:
                    quality = 0.0
        enabled = 0.0 < quality <= 1.0
        if coding == "gzip":
            return enabled
        wildcard = enabled
    return wildcard


class OnlineAssets(StaticFiles):
    """Prefer the packed build on hosts where CPU and egress are limited."""

    async def get_response(self, path, scope):
        headers = dict(scope["headers"])
        encoding = headers.get(b"accept-encoding", b"").decode("latin1")
        if accepts_gzip(encoding) and b"range" not in headers and not path.endswith(".gz"):
            # StaticFiles performs the same realpath/containment check on both
            # representations. Don't serve an out-of-date compressed asset.
            _, info = self.lookup_path(path + ".gz")
            _, original = self.lookup_path(path)
            if info and (not original or info.st_mtime >= original.st_mtime):
                response = await super().get_response(path + ".gz", scope)
                mime = mimetypes.guess_type(path)[0] or "application/octet-stream"
                response.headers.update({"Content-Type": mime, "Content-Encoding": "gzip",
                                         "Vary": "Accept-Encoding", "Cache-Control": "public, max-age=3600"})
                return response
        response = await super().get_response(path, scope)
        response.headers["Vary"] = "Accept-Encoding"
        response.headers["Cache-Control"] = "public, max-age=3600"
        return response


def create_online_app(*, capacity=4, duration=420, countdown=3):
    hub = OnlineHub(capacity=capacity, duration=duration, countdown=countdown)

    @asynccontextmanager
    async def lifespan(app):
        try:
            yield
        finally:
            await hub.close()

    app = FastAPI(lifespan=lifespan, docs_url=None, redoc_url=None, openapi_url=None)
    mount_online(app, hub)

    @app.get("/api/health")
    def health():
        return {**health_info(), "online": True}

    @app.get("/index.html")
    @app.get("/")
    def index():
        return RedirectResponse("/online")

    assets = ROOT / "frontend/dist"
    if assets.is_dir():
        @app.get("/online")
        @app.get("/online/")
        def online_page():
            return FileResponse(assets / "index.html", headers={"Cache-Control":"no-cache","Referrer-Policy":"no-referrer"})

        app.mount("/", OnlineAssets(directory=assets), name="online-frontend")
    return app


def serve_online(host, port, capacity):
    import uvicorn
    if not 1 <= capacity <= 64:
        raise ValueError("--max-games must be between 1 and 64")
    uvicorn.run(create_online_app(capacity=capacity), host=host, port=port,
                ws_max_size=4096, ws_max_queue=16, ws_per_message_deflate=True,
                ws_ping_interval=10, ws_ping_timeout=10)


if __name__ == "__main__":
    serve_online("0.0.0.0", int(os.environ.get("PORT", "10000")), int(os.environ.get("ARENA_MAX_GAMES", "1")))
