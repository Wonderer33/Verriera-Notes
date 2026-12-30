"""The problem report from Settings: technical facts only, for the user to read and send by hand."""
from __future__ import annotations

import os
import platform
import re
from collections import Counter
from pathlib import PureWindowsPath
from typing import Any, Dict, List

from .config import APP_ROOT, DIST_DIR, STORE_EDITION, VAULT_DIR
from .hardware import detect_hardware
from .settings import load_settings
from .voice import whisper_service

LOG_FILE = VAULT_DIR.parent / "logs" / "server.log"
_LOG_BYTES = 300_000
_MAX_ERRORS = 5
_FRAME = re.compile(r'\s+File "([^"]+)", line (\d+), in ([\w<>.]+)')
_ERROR = re.compile(r"([A-Za-z_][\w.]*)(?::\s*(\[(?:WinError|Errno) -?\d+\]))?")
_START = re.compile(r"=== Verriera Notes starting at (\d{4}-\d\d-\d\d \d\d:\d\d:\d\d) ===")


def _short_path(path: str) -> str:
    # From the package on. The folders before it can hold the user's name.
    parts = PureWindowsPath(path).parts
    for root in ("verriera_notes", "packages", "site-packages"):
        if root in parts:
            return "/".join(parts[parts.index(root):])
    return parts[-1] if parts else ""


def recent_errors(log: str) -> List[str]:
    """The last errors in the log: their type and place in the code.

    Never their message or any other line, because those can hold note titles, file names and addresses.
    """
    found: Counter = Counter()
    started: Dict[str, str] = {}
    start = "unknown"
    frames: List[str] | None = None
    for raw in log.splitlines():
        line = raw.removeprefix("[stderr] ")
        if match := _START.fullmatch(line.strip()):
            start, frames = match[1], None
        elif line.startswith("Traceback (most recent call last)"):
            frames = []
        elif frames is not None and line.strip():
            if line[0].isspace():
                if match := _FRAME.match(line):
                    frames.append(f"  {_short_path(match[1])}:{match[2]} {match[3]}")
                continue
            if match := _ERROR.match(line):
                error = "\n".join([" ".join(filter(None, match.groups())), *frames[-8:]])
                found[error] += 1
                started.pop(error, None)  # The newest goes last.
                started[error] = start
            frames = None
    return [f"{found[error]}x, last in the run started {when}: {error}" for error, when in list(started.items())[-_MAX_ERRORS:]]


def _read_log() -> str:
    try:
        with LOG_FILE.open("rb") as handle:
            handle.seek(max(0, os.fstat(handle.fileno()).st_size - _LOG_BYTES))
            return handle.read().decode("utf-8", errors="replace")
    except OSError:
        return ""


def build_report() -> Dict[str, Any]:
    from . import security
    from .api import storage

    settings, hw = load_settings(), detect_hardware()
    edition = "Microsoft Store" if STORE_EDITION else "standalone ZIP" if (APP_ROOT / "python").is_dir() else "setup or source"
    phone = "off" if not settings.get("lanAccess") else "HTTPS" if security.PHONE_AUTHORITY else "Wi-Fi"
    if security.PHONE_CONFIG_ERROR:
        phone += ", mistake in phone-https.txt"
    facts = [
        f"Edition: {edition}",
        f"System: {platform.platform()} ({platform.machine()}), Python {platform.python_version()}",
        f"PC: {hw['cpuCores']} logical processors, {hw['ramGb']} GB RAM, NVIDIA card: {hw['gpuName'] or 'none'}, "
        f"AMD card: {hw['amdName'] or 'none'} ({hw['amdVramMb']} MB)",
        f"Language: {settings.get('uiLanguage')}",
        f"Voice: {settings.get('voiceEngine')}, model {settings.get('whisperModel')}, "
        f"local speech {'installed' if hw['whisperInstalled'] else 'not installed'}, "
        f"device {settings.get('voiceDevice')} -> {whisper_service.device()}"
        f"{', the AMD card failed' if whisper_service._amd_failed else ''}",
        f"Phone access: {phone}",
        f"Last automatic backup: {'failed' if storage._last_error else 'no error'}",
    ]
    try:
        page = re.search(r"/assets/index-[\w-]+\.js", (DIST_DIR / "index.html").read_text(encoding="utf-8"))
    except OSError:
        page = None
    return {"facts": facts, "errors": recent_errors(_read_log()), "page": page[0] if page else ""}
