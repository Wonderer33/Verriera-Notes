"""Local backup archives and per-day Home checkmarks."""
from __future__ import annotations

import asyncio
from contextlib import asynccontextmanager, contextmanager
from datetime import date, datetime
import json
import logging
import os
from pathlib import Path
import re
import secrets
import shutil
import stat
import tempfile
import threading
import zipfile

from starlette.responses import JSONResponse

from ..config import VAULT_DIR, CLOUD_KEY_FILE, LAN_AUTH_FILE
from ..helpers import write_text_atomic
from ..seed import seed_vault_if_empty
from ..vault import write_agents_and_index
from ..security import _is_loopback, _load_lan_auth
from ..settings import load_settings
from .. import security, writers
from ..transcription import transcription_queue
from ..voice_install import voice_installer

BACKUPS = VAULT_DIR.parent / "verriera-backups"
# Lets the tray launcher stop a server it did not start itself (Restart Server, Quit).
SERVER_CONTROL = VAULT_DIR.parent / "server-control.json"
CHECKS = VAULT_DIR / "home-checks.json"
_lock = threading.Lock()
_last_error = ""
_AUTO = re.compile(r"auto-\d{4}-\d{2}-\d{2}\.zip")
_MARKER = b"Verriera Notes automatic backup v1"


def _linked(path):
    # Only what stands for another place (links, junctions). Files that OneDrive keeps online are marked
    # as reparse points too, but they are ordinary files.
    info = path.lstat()
    return stat.S_ISLNK(info.st_mode) or bool(getattr(info, "st_reparse_tag", 0) & 0x20000000)


def _raise(error):
    raise error


def _inventory():
    result = {}
    if _linked(VAULT_DIR):
        raise OSError("Backup requires a physical vault directory.")
    for root, dirs, names in os.walk(VAULT_DIR, onerror=_raise):
        folder = Path(root)
        for name in dirs + names:
            path = folder / name
            if _linked(path):
                raise OSError("Backup stopped at a linked file or folder.")
        for name in names:
            path = folder / name
            if path in (CLOUD_KEY_FILE, LAN_AUTH_FILE) or folder == writers.WRITERS_DIR:
                continue
            info = path.stat()
            if stat.S_ISREG(info.st_mode):
                result[path] = (info.st_size, info.st_mtime_ns)
    return result


def _archives():
    if not BACKUPS.exists():
        return []
    if _linked(BACKUPS):
        raise OSError("Backup folder must not be a link.")
    return [p for p in BACKUPS.glob("*.zip") if not _linked(p) and
            (_AUTO.fullmatch(p.name) or p.name.startswith("manual-"))]


def _snapshot(automatic):
    with _lock:
        now = datetime.now()
        name = now.strftime("auto-%Y-%m-%d.zip" if automatic else "manual-%Y-%m-%d-%H%M%S-%f.zip")
        BACKUPS.mkdir(exist_ok=True)
        archives = _archives()
        target = BACKUPS / name
        if automatic and target in archives:
            with zipfile.ZipFile(target) as existing:
                if existing.comment != _MARKER:
                    raise OSError("Backup filename already in use.")
            return
        files = _inventory()
        if not files:
            raise OSError("Vault is empty.")
        if shutil.disk_usage(BACKUPS).free < sum(v[0] for v in files.values()) + 64 * 1024**2:
            raise OSError("Insufficient free space for a backup.")
        with tempfile.TemporaryDirectory(dir=BACKUPS) as tmp:
            pending = Path(tmp) / name
            with zipfile.ZipFile(pending, "w", zipfile.ZIP_DEFLATED, strict_timestamps=False) as archive:
                if automatic:
                    archive.comment = _MARKER
                for path in files:
                    archive.write(path, "vault/" + path.relative_to(VAULT_DIR).as_posix())
            if files != _inventory():
                raise OSError("The vault changed during backup. Try again.")
            with zipfile.ZipFile(pending) as archive:
                if archive.testzip() is not None:
                    raise OSError("Backup verification failed.")
            pending.replace(target)
        if automatic:
            older = sorted(p for p in archives if _AUTO.fullmatch(p.name) and p.name < name)
            for path in older[:-6]:
                try:
                    with zipfile.ZipFile(path) as old:
                        owned = old.comment == _MARKER
                    if owned:
                        path.unlink()
                except (OSError, zipfile.BadZipFile):
                    logging.warning("Could not rotate backup %s", path.name)


async def _daily():
    global _last_error
    while True:
        try:
            await asyncio.to_thread(_snapshot, True)
            _last_error = ""
        except Exception as exc:
            _last_error = str(exc)
            logging.exception("Automatic vault backup failed")
        await asyncio.sleep(3600)


@contextmanager
def vault_writer():
    # Keep the file in place. The OS releases the lock even after a crash.
    folder = VAULT_DIR.resolve()
    folder.mkdir(parents=True, exist_ok=True)
    with (folder.parent / f".{folder.name}.writer.lock").open("a+b") as handle:
        try:
            if os.name == "nt":
                import msvcrt
                handle.seek(0)
                msvcrt.locking(handle.fileno(), msvcrt.LK_NBLCK, 1)
            else:
                import fcntl
                fcntl.flock(handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError as exc:
            raise RuntimeError("Cannot lock this vault. Close the other Verriera server first.") from exc
        yield


async def _writer_heartbeat():
    # Refresh this PC's marker. When another PC appears or goes away, open pages reload.
    while True:
        try:
            if await asyncio.to_thread(writers.heartbeat):
                security.bump_revision()
        except Exception:
            logging.exception("Vault writer marker update failed")
        await asyncio.sleep(writers.HEARTBEAT_SECONDS)


def _write_server_control():
    # Written only while holding the vault lock, so a second server that fails to start
    # never replaces the running one's details. The token is the one /api/shutdown checks.
    token = os.environ.get("VERRIERA_NOTES_SHUTDOWN_TOKEN") or secrets.token_hex(16)
    os.environ["VERRIERA_NOTES_SHUTDOWN_TOKEN"] = token
    port = int(os.environ.get("VERRIERA_NOTES_PORT", "4177"))
    try:
        write_text_atomic(SERVER_CONTROL, json.dumps({"pid": os.getpid(), "port": port, "token": token}))
    except OSError:
        logging.exception("Could not write the server control file")


def _remove_server_control():
    try:
        if json.loads(SERVER_CONTROL.read_text(encoding="utf-8")).get("pid") == os.getpid():
            SERVER_CONTROL.unlink()
    except (OSError, ValueError, AttributeError):
        pass


@asynccontextmanager
async def lifespan(app):
    with vault_writer():
        _write_server_control()
        seed_vault_if_empty()
        if load_settings().get("lanAccess"):
            _load_lan_auth()
        write_agents_and_index()
        transcription_queue.start()
        tasks = [asyncio.create_task(_daily()), asyncio.create_task(_writer_heartbeat())]
        try:
            yield
        finally:
            transcription_queue.stop()
            voice_installer.stop()
            for task in tasks:
                task.cancel()
            await asyncio.gather(*tasks, return_exceptions=True)
            writers.release()
            _remove_server_control()


def _status():
    files = _inventory()
    archives = _archives()
    return dict(vaultBytes=sum(v[0] for v in files.values()), fileCount=len(files),
                backupPath=str(BACKUPS), backups=len(archives), error=_last_error,
                latest=max((p.stat().st_mtime for p in archives), default=None))


async def api_storage(request):
    if not _is_loopback(request):
        return JSONResponse({"error": "Host only"}, status_code=403)
    try:
        if request.method == "POST":
            await asyncio.to_thread(_snapshot, False)
        return JSONResponse(await asyncio.to_thread(_status))
    except (OSError, zipfile.BadZipFile, RuntimeError) as exc:
        return JSONResponse({"error": str(exc)}, status_code=503)


def _valid_checks(values):
    return isinstance(values, dict) and all(
        group in ("routine", "custom") and isinstance(items, dict)
        and all(isinstance(v, bool) and 0 < len(k) <= 256 for k, v in items.items())
        for group, items in values.items())


async def api_checks(request):
    # Merge only the changed keys. Import old localStorage values only into missing slots.
    try:
        day = date.fromisoformat(request.query_params["day"]).isoformat()
        body = await request.json() if request.method == "PATCH" else {}
        patch, legacy = body.get("changes", {}), body.get("legacy", {})
        if not _valid_checks(patch) or not isinstance(legacy, dict):
            raise ValueError
        for key, values in legacy.items():
            if date.fromisoformat(key).isoformat() != key or not _valid_checks(values):
                raise ValueError
    except (ValueError, KeyError, AttributeError, TypeError):
        return JSONResponse({"error": "Invalid checkmarks"}, status_code=400)
    # No await between read and atomic replacement on the local server.
    history = json.loads(CHECKS.read_text("utf-8")) if CHECKS.exists() else {}
    changed = False
    for key, values in legacy.items():
        for group, items in values.items():
            saved = history.setdefault(key, {}).setdefault(group, {})
            for item, value in items.items():
                if item not in saved:
                    saved[item] = value
                    changed = True
    for group, items in patch.items():
        history.setdefault(day, {}).setdefault(group, {}).update(items)
        changed = True
    if changed:
        write_text_atomic(CHECKS, json.dumps(history, ensure_ascii=False))
        security.bump_revision()  # Home on the other device refreshes its ticks
    return JSONResponse(history.get(day, {}))
