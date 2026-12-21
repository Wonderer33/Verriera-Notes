"""Tell two PCs that share one synced vault (OneDrive, Dropbox) about each other.

The OS file lock in api/storage.py only covers one computer. Here every running server
keeps its own small file in the vault's .verriera-writers folder, with its computer name
and a last-seen time, so the sync service carries it to the other PCs. Each PC writes only
its own file, so the sync service never sees two PCs editing the same file. A file older
than STALE_AFTER is ignored, so a crash never leaves the vault blocked. This only warns:
it never stops the server from starting.
"""
from __future__ import annotations

import json
import re
import secrets
import socket
import threading
from datetime import datetime, timedelta, timezone
from typing import Dict, Optional

from .config import VAULT_DIR
from .helpers import write_text_atomic

WRITERS_DIR = VAULT_DIR / ".verriera-writers"
HEARTBEAT_SECONDS = 60
STALE_AFTER = timedelta(minutes=5)
_MAX_CLOCK_AHEAD = timedelta(days=1)

_lock = threading.Lock()
_writer_id = secrets.token_hex(8)
_device = (socket.gethostname() or "").strip() or "This PC"
_own_file = WRITERS_DIR / (re.sub(r"[^A-Za-z0-9._-]", "_", _device)[:60] + ".json")
_other: Optional[Dict[str, str]] = None


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _active_others(now: datetime) -> Optional[Dict[str, str]]:
    """The most recently seen other PC whose file is still fresh, if any."""
    newest = None
    try:
        files = [p for p in WRITERS_DIR.glob("*.json") if p != _own_file]
    except OSError:
        return None
    for path in files:
        try:
            data = json.loads(path.read_text(encoding="utf-8"))
            device = str(data.get("device") or "").strip()
            seen = datetime.fromisoformat(str(data.get("lastSeen")))
        except (OSError, ValueError, TypeError, AttributeError):
            continue
        if not device or device == _device:
            continue
        if seen.tzinfo is None:
            seen = seen.replace(tzinfo=timezone.utc)
        # A clock far in the future would otherwise keep the warning up forever.
        if now - seen > STALE_AFTER or seen - now > _MAX_CLOCK_AHEAD:
            continue
        if newest is None or seen > newest[1]:
            newest = (device[:80], seen)
    if newest is None:
        return None
    return {"device": newest[0], "lastSeen": newest[1].isoformat()}


def heartbeat() -> bool:
    """Record this PC and look for others. Returns True when the warning should change."""
    global _other
    with _lock:
        now = _now()
        found = _active_others(now)
        changed = (_other or {}).get("device") != (found or {}).get("device")
        _other = found
        try:
            WRITERS_DIR.mkdir(parents=True, exist_ok=True)
            write_text_atomic(_own_file, json.dumps(
                {"device": _device, "writerId": _writer_id, "lastSeen": now.isoformat()}, indent=2))
        except OSError:
            pass  # An unwritable marker must never stop the notebook.
        return changed


def status() -> Optional[Dict[str, str]]:
    """The other PC that was active within STALE_AFTER, or None."""
    global _other
    with _lock:
        if _other is None:
            return None
        seen = datetime.fromisoformat(_other["lastSeen"])
        if _now() - seen > STALE_AFTER:
            _other = None
        return dict(_other) if _other else None


def release() -> None:
    """Remove this PC's file on a clean shutdown, so other PCs stop warning at once."""
    with _lock:
        try:
            data = json.loads(_own_file.read_text(encoding="utf-8"))
            if data.get("writerId") == _writer_id:
                _own_file.unlink()
        except (OSError, ValueError, AttributeError):
            pass
