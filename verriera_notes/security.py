"""Phone (LAN) pairing, the host/origin/PIN middleware and the request-size limit."""
from __future__ import annotations

from collections import deque
import hashlib
import json
import secrets
import re
from pathlib import Path
from typing import Any, Dict, List

from starlette.middleware.base import BaseHTTPMiddleware
from starlette.requests import Request
from starlette.responses import JSONResponse

from .config import (
    APP_ROOT, LAN_AUTH_FILE, MAX_IMPORT_BODY_BYTES, MAX_PAIR_BODY_BYTES, MAX_REQUEST_BODY_BYTES, STORE_EDITION, VAULT_DIR, VAULT_ID_FILE,
)
from .helpers import read_json, write_text_atomic
from .settings import load_settings



def phone_authority() -> str:
    """The HTTPS host name (and port, unless 443) phones use, from phone-https.txt next to server.py,
    or next to the vault in the Store edition."""
    path = (VAULT_DIR.parent if STORE_EDITION else APP_ROOT) / "phone-https.txt"
    if not path.is_file():
        return ""
    authority = path.read_text(encoding="utf-8-sig").strip().lower().removesuffix(":443")
    label = r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?"
    if not re.fullmatch(rf"{label}(?:\.{label})+(?::[1-9][0-9]{{0,4}})?", authority):
        raise ValueError("phone-https.txt must hold one line such as my-pc.example.ts.net:8443")
    return authority


# A mistake in the file turns phone access off. It must not stop the notebook from opening,
# and must not fall back to unencrypted Wi-Fi access.
PHONE_CONFIG_ERROR = ""
try:
    PHONE_AUTHORITY = phone_authority()
except (OSError, ValueError) as exc:
    PHONE_AUTHORITY = ""
    PHONE_CONFIG_ERROR = str(exc)
PHONE_PORT = 4188
REVISION = secrets.token_hex(12)


def bump_revision() -> str:
    global REVISION
    REVISION = secrets.token_hex(12)
    return REVISION


def _read_identity(path: Path) -> Dict[str, Any]:
    """Read a pairing file. A file that exists but is locked (backup, antivirus, sync) raises:
    replacing it would unpair every phone and strand the entries waiting on them."""
    data = read_json(path, keep_damaged=False)  # a copy would leave its keys lying around
    return data if isinstance(data, dict) else {}


def get_vault_id() -> str:
    saved = _read_identity(VAULT_ID_FILE).get("vaultId")
    if isinstance(saved, str) and re.fullmatch(r"v_[a-f0-9]{24}", saved):
        return saved
    vid = f"v_{secrets.token_hex(12)}"
    VAULT_ID_FILE.parent.mkdir(parents=True, exist_ok=True)
    write_text_atomic(VAULT_ID_FILE, json.dumps({"vaultId": vid}, indent=2))
    return vid


def get_pairing_id() -> str:
    auth = _load_lan_auth()
    vid = get_vault_id()
    digest = hashlib.sha256(f"verriera-pairing-v1:{vid}:{auth['token']}".encode("utf-8")).hexdigest()
    return digest[:20]


def get_scope_info(request: Request) -> Dict[str, str]:
    vid = get_vault_id()
    if _is_loopback(request):
        return {"vaultId": vid, "pairingId": "", "scopeId": f"local:{vid}"}
    pid = get_pairing_id()
    return {"vaultId": vid, "pairingId": pid, "scopeId": f"remote:{vid}:{pid}"}


def lan_addresses() -> List[str]:
    """This PC's home-network IPv4 addresses, most likely one first. Sends nothing over the network."""
    import ipaddress
    import socket
    found: List[str] = []
    try:
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
            s.connect(("8.8.8.8", 80))  # UDP: only asks Windows which adapter it would use
            found.append(s.getsockname()[0])
    except OSError:
        pass
    try:
        found += socket.gethostbyname_ex(socket.gethostname())[2]
    except OSError:
        pass

    def usable(value: str) -> bool:
        ip = ipaddress.ip_address(value)
        return ip.is_private and not (ip.is_loopback or ip.is_link_local or ip.is_unspecified)

    # A VPN can own the default route with an address no phone on the Wi-Fi can reach.
    return [ip for ip in dict.fromkeys(found) if usable(ip)]


def _detect_lan_ip() -> str:
    return next(iter(lan_addresses()), "127.0.0.1")


def _load_lan_auth() -> Dict[str, str]:
    data = _read_identity(LAN_AUTH_FILE)
    if data.get("pin") and data.get("token"):
        return {"pin": str(data["pin"]), "token": str(data["token"])}
    return _rotate_lan_auth()


def _rotate_lan_auth() -> Dict[str, str]:
    auth = {
        "pin": f"{secrets.randbelow(900000) + 100000}",
        "token": secrets.token_urlsafe(32),
    }
    LAN_AUTH_FILE.parent.mkdir(parents=True, exist_ok=True)
    write_text_atomic(LAN_AUTH_FILE, json.dumps(auth, indent=2))
    return auth


def device_connected() -> bool:
    """Whether a phone or another computer has used the current PIN. A new PIN disconnects them all."""
    try:
        return bool(_read_identity(LAN_AUTH_FILE).get("connected"))
    except OSError:
        return True  # locked for a moment: do not send the user through the setup again


def note_device_connected() -> None:
    try:
        auth = _read_identity(LAN_AUTH_FILE)
        if auth.get("token") and not auth.get("connected"):
            write_text_atomic(LAN_AUTH_FILE, json.dumps({**auth, "connected": True}, indent=2))
            bump_revision()  # The open page on the PC learns it with its next check.
    except OSError:
        pass  # The next sync of the device tries again.


def _is_loopback(request: Request) -> bool:
    if request.scope.get("verriera_phone"):
        return False
    host = (request.client.host if request.client else "") or ""
    return host in ("127.0.0.1", "::1", "localhost") or host == "::ffff:127.0.0.1"


def _host_name(request: Request) -> str:
    """The name in the Host header, or "" when it is missing, repeated or malformed.

    Not request.url.hostname: for a header it finds malformed, Starlette answers with this PC's own address. Browsers
    allow names such as a_b.example, so a website could point one at this PC and then read the notes.
    """
    values = request.headers.getlist("host")
    found = re.fullmatch(r"([a-z0-9.-]+|\[[a-f0-9:.]+\])(?::[0-9]{1,5})?", values[0], re.I) if len(values) == 1 else None
    return found[1].strip("[]").lower() if found else ""


def _lan_cookie_valid(request: Request) -> bool:
    import hmac
    cookie = request.cookies.get("verriera_notes_lan") or ""
    if not cookie or not cookie.isascii():
        return False
    auth = _load_lan_auth()
    return hmac.compare_digest(cookie, auth["token"])

_failed_pairs: Dict[str, List[float]] = {}
# Wrong PINs from every address together, so changing address does not give more guesses.
MAX_WRONG_PINS_PER_HOUR = 50
_all_failed_pairs: deque = deque(maxlen=MAX_WRONG_PINS_PER_HOUR)


class _LanAuthMiddleware(BaseHTTPMiddleware):
    async def dispatch(self, request: Request, call_next):
        server = request.scope.get("server")
        phone = bool(PHONE_AUTHORITY and server and server[1] == PHONE_PORT)
        if phone:
            # Trust only the dedicated listener. Never grant desktop access via forwarded headers.
            if request.headers.getlist("host") != [PHONE_AUTHORITY]:
                return JSONResponse({"error": "Invalid phone host"}, status_code=403)
            request.scope["verriera_phone"] = True
            request.scope["scheme"] = "https"
        path = request.url.path
        local = _is_loopback(request)
        lan_on = bool(load_settings().get("lanAccess", False))
        hosts = {"localhost", "127.0.0.1", "::1"}
        if phone:
            hosts = {PHONE_AUTHORITY.split(":")[0]}
        elif server and server[0] not in ("0.0.0.0", "::"):
            hosts.add(server[0])
        elif lan_on:
            hosts.add(_detect_lan_ip())
        if _host_name(request) not in hosts:
            return JSONResponse({"error": "Invalid host"}, status_code=403)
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
                if path in {"/api/vault/import", "/api/vault/open", "/api/open-link", "/api/screenpen/launch",
                            "/api/whisper/cloud", "/api/whisper/cloud/transcribe", "/api/voice/install", "/api/shutdown"} or (
                    path == "/api/settings" and request.method != "GET"
                ):
                    return JSONResponse({"error": "Available only on the host PC"}, status_code=403)
        response = await call_next(request)
        if request.method in {"POST", "PUT", "PATCH", "DELETE"} and response.status_code < 300 and (
            path.startswith(("/api/habits", "/api/memos", "/api/voice/memos", "/api/channels", "/api/categories", "/api/notes", "/api/daily", "/api/canvases",
                             "/api/docs", "/api/doc-trash", "/api/doc-folders"))
            or path in {"/api/share/import", "/api/share/room", "/api/vault/import", "/api/settings"}
        ):
            bump_revision()
        response.headers["Referrer-Policy"] = "no-referrer"
        response.headers["X-Frame-Options"] = "DENY"
        response.headers["X-Content-Type-Options"] = "nosniff"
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
        if scope["path"] in ("/api/share/room", "/api/share/room/preview"):
            # Not held in memory: the handler writes it to disk and has its own limit.
            await self.app(scope, receive, send)
            return
        limit = {
            "/api/share/import": MAX_IMPORT_BODY_BYTES,
            "/api/auth/pair": MAX_PAIR_BODY_BYTES,
            "/api/whisper/live": 12_000_000,  # over five minutes of sound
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
