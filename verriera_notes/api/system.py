"""HTTP handlers for phone pairing, PIN rotation and the launcher's shutdown request."""
from __future__ import annotations

import asyncio
import base64
import hashlib
import json
import os
import re
import time
from typing import Any, Optional

from starlette.requests import Request
from starlette.responses import HTMLResponse, JSONResponse

from ..config import LATEST_RELEASE_URL, STORE_EDITION
from ..report import build_report
from ..security import (
    _detect_lan_ip,
    MAX_WRONG_PINS_PER_HOUR,
    PHONE_AUTHORITY,
    PHONE_CONFIG_ERROR,
    _all_failed_pairs,
    _failed_pairs,
    _is_loopback,
    _lan_cookie_valid,
    _load_lan_auth,
    _rotate_lan_auth,
    get_scope_info,
    lan_addresses,
    note_device_connected,
)
from ..settings import load_settings
from ..web_fetch import _http_get_text

# Set by server.py when this run opened the phone listener. The switch in Settings needs a restart.
PHONE_LISTENING = False


def _remember_device(resp: JSONResponse, request: Request) -> None:
    resp.set_cookie(
        "verriera_notes_lan",
        _load_lan_auth()["token"],
        max_age=60 * 60 * 24 * 30,
        httponly=True,
        secure=request.scope.get("scheme") == "https",
        samesite="lax",
        path="/",
    )
    note_device_connected()


async def api_auth_status(request: Request):
    remote = not _is_loopback(request)
    needs_pair = remote and not _lan_cookie_valid(request)
    payload = {"remote": remote, "needsPair": needs_pair}
    if not needs_pair:
        payload.update(get_scope_info(request))
    resp = JSONResponse(payload)
    if remote and not needs_pair:
        # Every sync starts here, so a device in use stays paired. One unused for 30 days asks for the PIN.
        _remember_device(resp, request)
    return resp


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
    if len(_all_failed_pairs) == MAX_WRONG_PINS_PER_HOUR and _all_failed_pairs[0] > now - 3600:
        return JSONResponse({"error": "Too many wrong PINs. Make a new PIN on your PC, or try again in an hour."},
                            status_code=429)
    pin = re.sub(r"[^0-9]", "", str(body.get("pin") or ""))
    auth = _load_lan_auth()
    if not hmac.compare_digest(pin, auth["pin"]):
        _failed_pairs[host] = [*recent, now]
        _all_failed_pairs.append(now)
        return JSONResponse({"error": "Incorrect PIN. Check Settings → Phone Access on your PC."}, status_code=403)
    _failed_pairs.pop(host, None)
    resp = JSONResponse({"ok": True, **get_scope_info(request)})
    _remember_device(resp, request)
    return resp


async def api_phone_info(request: Request):
    if not _is_loopback(request):
        return JSONResponse({"error": "Phone pairing info is only visible on the host PC."}, status_code=403)
    st = load_settings()
    auth = _load_lan_auth()
    addresses = [] if PHONE_AUTHORITY else lan_addresses()
    ip = next(iter(addresses), "") or _detect_lan_ip()
    port = int(os.environ.get("VERRIERA_NOTES_PORT", "4177"))
    url = f"https://{PHONE_AUTHORITY}" if PHONE_AUTHORITY else f"http://{ip}:{port}"
    return JSONResponse({
        "lanAccess": bool(st.get("lanAccess", False)),
        "ip": ip,
        "port": port,
        "url": url,
        "pin": auth["pin"],
        "pairUrl": f"{url}/#pair={auth['pin']}",
        "listening": PHONE_LISTENING,
        "noNetwork": not PHONE_AUTHORITY and not addresses,
        "otherUrls": [f"http://{other}:{port}" for other in addresses[1:]],
        "configError": PHONE_CONFIG_ERROR,
    })


async def api_phone_regenerate_pin(request: Request):
    if not _is_loopback(request):
        return JSONResponse({"error": "Only allowed from the host PC."}, status_code=403)
    auth = _rotate_lan_auth()
    _all_failed_pairs.clear()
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


async def api_report(request: Request):
    """Technical facts for a problem report. The user reads, copies and sends it; the app does not."""
    if not _is_loopback(request):
        return JSONResponse({"error": "Only allowed from the host PC."}, status_code=403)
    return JSONResponse(await asyncio.to_thread(build_report))


async def api_updates(request: Request):
    """The number of the newest version on GitHub. The app compares it with its own."""
    if not _is_loopback(request) or STORE_EDITION:
        return JSONResponse({"error": "Not available here."}, status_code=403)
    try:
        release = json.loads(await asyncio.to_thread(_http_get_text, LATEST_RELEASE_URL))
        latest = re.fullmatch(r"v?(\d{1,5}(?:\.\d{1,5}){1,3})", release["tag_name"])[1]
    except Exception:  # offline, GitHub's hourly limit, or an answer of another form
        return JSONResponse({"error": "Could not reach GitHub."}, status_code=502)
    return JSONResponse({"latest": latest})


# The browser keeps the page of the version it saw last, and shows it until the user presses Refresh. The launcher
# opens this address once after an update: it switches to the new page, then goes there. It is under /api/ because
# the saved page never answers for those addresses.
_UPDATED_SCRIPT = """
const go = () => location.replace('/');
setTimeout(go, 15000);
(async () => {
  const reg = await navigator.serviceWorker?.getRegistration('/');
  if (!reg) return;
  await reg.update();
  const next = reg.installing || reg.waiting;
  if (!next) return;
  await new Promise((done) => {
    const step = () => {
      if (next.state === 'installed') next.postMessage({ type: 'VERRIERA_SKIP_WAITING' });
      if (next.state === 'activated' || next.state === 'redundant') done();
    };
    next.addEventListener('statechange', step);
    step();
  });
})().catch(() => {}).then(go);
"""
_UPDATED_HASH = base64.b64encode(hashlib.sha256(_UPDATED_SCRIPT.encode()).digest()).decode()


async def api_updated(request: Request):
    return HTMLResponse(
        '<!doctype html><meta charset="utf-8"><title>Verriera Notes</title>'
        '<body style="background:#0c0e13"><script>' + _UPDATED_SCRIPT + "</script>",
        headers={"Content-Security-Policy": f"default-src 'self'; style-src 'unsafe-inline'; script-src 'sha256-{_UPDATED_HASH}'; "
                                            "worker-src 'self'; base-uri 'none'; frame-ancestors 'none'"})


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
