"""HTTP handlers for phone pairing, PIN rotation and the launcher's shutdown request."""
from __future__ import annotations

import os
import re
import time
from typing import Any, Optional

from starlette.requests import Request
from starlette.responses import JSONResponse

from ..security import (
    _detect_lan_ip,
    PHONE_AUTHORITY,
    _failed_pairs,
    _is_loopback,
    _lan_cookie_valid,
    _load_lan_auth,
    _rotate_lan_auth,
    get_scope_info,
)
from ..settings import load_settings



async def api_auth_status(request: Request):
    remote = not _is_loopback(request)
    needs_pair = remote and not _lan_cookie_valid(request)
    payload = {"remote": remote, "needsPair": needs_pair}
    if not needs_pair:
        payload.update(get_scope_info(request))
    return JSONResponse(payload)


async def api_auth_pair(request: Request):
    import hmac
    try:
        body = await request.json()
    except ValueError:
        body = None
    if not isinstance(body, dict):
        return JSONResponse({"error": "Send the PIN as JSON."}, status_code=400)
    host = request.client.host if request.client else ""
    now = time.monotonic()
    # Forget failures older than the one-minute window so the tracker cannot grow without bound.
    for seen_host in [h for h, times in _failed_pairs.items() if not times or times[-1] <= now - 60]:
        del _failed_pairs[seen_host]
    recent = [t for t in _failed_pairs.get(host, []) if t > now - 60]
    if len(recent) >= 5:
        return JSONResponse({"error": "Wait one minute before trying again."}, status_code=429)
    pin = re.sub(r"[^0-9]", "", str(body.get("pin") or ""))
    auth = _load_lan_auth()
    if not hmac.compare_digest(pin, auth["pin"]):
        _failed_pairs[host] = [*recent, now]
        return JSONResponse({"error": "Incorrect PIN. Check Settings → Phone Access on your PC."}, status_code=403)
    _failed_pairs.pop(host, None)
    resp = JSONResponse({"ok": True, **get_scope_info(request)})
    resp.set_cookie(
        "verriera_notes_lan",
        auth["token"],
        max_age=60 * 60 * 24 * 30,
        httponly=True,
        secure=request.scope.get("scheme") == "https",
        samesite="lax",
        path="/",
    )
    return resp


async def api_phone_info(request: Request):
    if not _is_loopback(request):
        return JSONResponse({"error": "Phone pairing info is only visible on the host PC."}, status_code=403)
    st = load_settings()
    auth = _load_lan_auth()
    ip = _detect_lan_ip()
    port = int(os.environ.get("VERRIERA_NOTES_PORT", "4177"))
    url = f"https://{PHONE_AUTHORITY}" if PHONE_AUTHORITY else f"http://{ip}:{port}"
    return JSONResponse({
        "lanAccess": bool(st.get("lanAccess", False)),
        "ip": ip,
        "port": port,
        "url": url,
        "pin": auth["pin"],
        "pairUrl": f"{url}/#pair={auth['pin']}",
    })


async def api_phone_regenerate_pin(request: Request):
    if not _is_loopback(request):
        return JSONResponse({"error": "Only allowed from the host PC."}, status_code=403)
    auth = _rotate_lan_auth()
    ip = _detect_lan_ip()
    port = int(os.environ.get("VERRIERA_NOTES_PORT", "4177"))
    url = f"https://{PHONE_AUTHORITY}" if PHONE_AUTHORITY else f"http://{ip}:{port}"
    return JSONResponse({"pin": auth["pin"], "pairUrl": f"{url}/#pair={auth['pin']}"})

_UVICORN_SERVER: Optional[Any] = None


async def api_open_link(request: Request):
    """Open a link in Brave on the host PC (default browser if Brave is missing)."""
    from .. import browser
    if not _is_loopback(request):
        return JSONResponse({"error": "Only allowed from the host PC."}, status_code=403)
    try:
        body = await request.json()
    except ValueError:
        body = {}
    url = browser.safe_web_url(body.get("url") if isinstance(body, dict) else None)
    if not url:
        return JSONResponse({"error": "Only http and https links can be opened."}, status_code=400)
    try:
        opened = browser.open_link(url)
    except OSError as exc:
        return JSONResponse({"error": str(exc)}, status_code=500)
    return JSONResponse({"ok": True, "browser": opened})


async def api_shutdown(request: Request):
    """Graceful loopback-only shutdown endpoint used by the desktop launcher."""
    import hmac
    if not _is_loopback(request):
        return JSONResponse({"error": "Only allowed from the host PC."}, status_code=403)
    expected = os.environ.get("VERRIERA_NOTES_SHUTDOWN_TOKEN") or ""
    provided = request.headers.get("x-shutdown-token") or ""
    if not expected or not provided or not hmac.compare_digest(provided, expected):
        return JSONResponse({"error": "Shutdown token required."}, status_code=403)
    if _UVICORN_SERVER is not None:
        _UVICORN_SERVER.should_exit = True
    return JSONResponse({"ok": True})
