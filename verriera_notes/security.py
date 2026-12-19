"""Phone (LAN) pairing, the host/origin/PIN middleware and the request-size limit."""
from __future__ import annotations

from collections import deque
import json
import secrets
from typing import Dict, List

from starlette.middleware.base import BaseHTTPMiddleware
from starlette.requests import Request
from starlette.responses import JSONResponse

from .config import LAN_AUTH_FILE, MAX_IMPORT_BODY_BYTES, MAX_PAIR_BODY_BYTES, MAX_REQUEST_BODY_BYTES
from .helpers import write_text_atomic
from .settings import load_settings



def _detect_lan_ip() -> str:
    import socket
    try:
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        s.connect(("8.8.8.8", 80))
        ip = s.getsockname()[0]
        s.close()
        return ip
    except Exception:
        return "127.0.0.1"


def _load_lan_auth() -> Dict[str, str]:
    if LAN_AUTH_FILE.is_file():
        try:
            data = json.loads(LAN_AUTH_FILE.read_text(encoding="utf-8"))
            if isinstance(data, dict) and data.get("pin") and data.get("token"):
                return {"pin": str(data["pin"]), "token": str(data["token"])}
        except (OSError, ValueError):
            pass
    return _rotate_lan_auth()


def _rotate_lan_auth() -> Dict[str, str]:
    auth = {
        "pin": f"{secrets.randbelow(900000) + 100000}",
        "token": secrets.token_urlsafe(32),
    }
    LAN_AUTH_FILE.parent.mkdir(parents=True, exist_ok=True)
    write_text_atomic(LAN_AUTH_FILE, json.dumps(auth, indent=2))
    return auth


def _is_loopback(request: Request) -> bool:
    host = (request.client.host if request.client else "") or ""
    return host in ("127.0.0.1", "::1", "localhost") or host == "::ffff:127.0.0.1"


def _lan_cookie_valid(request: Request) -> bool:
    import hmac
    cookie = request.cookies.get("verriera_notes_lan") or ""
    if not cookie or not cookie.isascii():
        return False
    auth = _load_lan_auth()
    return hmac.compare_digest(cookie, auth["token"])

_failed_pairs: Dict[str, List[float]] = {}


class _LanAuthMiddleware(BaseHTTPMiddleware):
    async def dispatch(self, request: Request, call_next):
        path = request.url.path
        local = _is_loopback(request)
        server = request.scope.get("server")
        lan_on = bool(load_settings().get("lanAccess", False))
        hosts = {"localhost", "127.0.0.1", "::1"}
        if server and server[0] not in ("0.0.0.0", "::"):
            hosts.add(server[0])
        elif lan_on:
            hosts.add(_detect_lan_ip())
        try:
            if request.url.hostname not in hosts:
                return JSONResponse({"error": "Invalid host"}, status_code=403)
        except ValueError:
            return JSONResponse({"error": "Invalid host"}, status_code=400)
        if path.startswith("/api/"):
            origin = request.headers.get("origin")
            expected = f"{request.url.scheme}://{request.headers.get('host')}"
            if (origin and origin != expected) or request.headers.get("sec-fetch-site") == "cross-site":
                return JSONResponse({"error": "Use the app on this host"}, status_code=403)
            if not local:
                if not lan_on:
                    return JSONResponse({"error": "Phone access disabled"}, status_code=403)
                if path not in {"/api/auth/status", "/api/auth/pair"} and not _lan_cookie_valid(request):
                    return JSONResponse({"error": "Pairing PIN required", "needsPair": True}, status_code=401)
                if path in {"/api/vault/import", "/api/vault/open", "/api/screenpen/launch",
                            "/api/whisper/cloud", "/api/whisper/cloud/transcribe", "/api/shutdown"} or (
                    path == "/api/settings" and request.method != "GET"
                ):
                    return JSONResponse({"error": "Available only on the host PC"}, status_code=403)
        response = await call_next(request)
        response.headers["Referrer-Policy"] = "no-referrer"
        response.headers["X-Frame-Options"] = "DENY"
        if path.startswith("/api/"):
            response.headers["Cache-Control"] = "no-store"
        elif response.headers.get("content-type", "").startswith("text/html"):
            response.headers["Content-Security-Policy"] = (
                "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https: http:; "
                "media-src 'self' blob:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'"
            )
        return response


class _BodyLimitMiddleware:
    """Reject request bodies over the size limit before any endpoint parses them."""

    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http" or scope["method"] in ("GET", "HEAD", "OPTIONS"):
            await self.app(scope, receive, send)
            return
        limit = {
            "/api/share/import": MAX_IMPORT_BODY_BYTES,
            "/api/auth/pair": MAX_PAIR_BODY_BYTES,
        }.get(scope["path"], MAX_REQUEST_BODY_BYTES)
        too_large = JSONResponse({"error": "Request is too large."}, status_code=413)
        declared = dict(scope.get("headers") or []).get(b"content-length", b"")
        if declared.isdigit() and int(declared) > limit:
            await too_large(scope, receive, send)
            return
        chunks: deque = deque()
        size = 0
        more = True
        while more:
            message = await receive()
            if message["type"] == "http.disconnect":
                # The client left mid-upload. Reply anyway (nobody will read it): the outer
                # BaseHTTPMiddleware treats an app that sends no response as a crash.
                await JSONResponse({"error": "Client disconnected."}, status_code=400)(scope, receive, send)
                return
            chunk = message.get("body", b"")
            size += len(chunk)
            if size > limit:
                await too_large(scope, receive, send)
                return
            chunks.append(chunk)
            more = message.get("more_body", False)

        async def replay():
            # Hand the buffered chunks on one at a time and let go of each, rather than joining
            # them into a second full copy of the body.
            if chunks:
                chunk = chunks.popleft()
                return {"type": "http.request", "body": chunk, "more_body": bool(chunks)}
            return await receive()

        await self.app(scope, replay, send)
