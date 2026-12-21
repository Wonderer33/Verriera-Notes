"""Open a link on the host PC: in Brave when it is installed, otherwise in the default browser."""
from __future__ import annotations

import os
import shutil
import subprocess
import sys
import webbrowser
from pathlib import Path
from typing import Optional
from urllib.parse import urlsplit


def safe_web_url(url: object) -> Optional[str]:
    """Return the URL if it is a plain http(s) address, else None."""
    text = str(url or "").strip()
    if not text or len(text) > 4096 or any(ord(c) < 32 or c.isspace() for c in text):
        return None
    try:
        parts = urlsplit(text)
    except ValueError:
        return None
    if parts.scheme.lower() not in ("http", "https") or not parts.hostname:
        return None
    return text


def find_brave() -> Optional[str]:
    if os.name == "nt":
        import winreg
        for root in (winreg.HKEY_CURRENT_USER, winreg.HKEY_LOCAL_MACHINE):
            try:
                with winreg.OpenKey(root, r"SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\brave.exe") as key:
                    path = str(winreg.QueryValue(key, None) or "").strip().strip('"')
                if path and Path(path).is_file():
                    return path
            except OSError:
                pass
        for base in ("LOCALAPPDATA", "PROGRAMFILES", "PROGRAMFILES(X86)"):
            folder = os.environ.get(base)
            if folder:
                exe = Path(folder) / "BraveSoftware" / "Brave-Browser" / "Application" / "brave.exe"
                if exe.is_file():
                    return str(exe)
        return None
    if sys.platform == "darwin":
        app = Path("/Applications/Brave Browser.app/Contents/MacOS/Brave Browser")
        return str(app) if app.is_file() else None
    return shutil.which("brave-browser") or shutil.which("brave")


def open_link(url: str) -> str:
    """Open a checked http(s) URL. Returns "brave" or "default"."""
    brave = find_brave()
    if brave:
        flags = 0
        if os.name == "nt":
            flags = subprocess.DETACHED_PROCESS | subprocess.CREATE_NEW_PROCESS_GROUP
        # A list of arguments, never a shell, so the URL cannot run anything.
        subprocess.Popen([brave, url], close_fds=True, creationflags=flags,
                         stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        return "brave"
    if os.name == "nt":
        os.startfile(url)  # type: ignore[attr-defined]
    elif not webbrowser.open(url):
        raise OSError("No web browser found.")
    return "default"
