"""Verriera Notes server entry point.

Runs locally (127.0.0.1 by default, optional PIN-protected LAN) using plain Markdown + JSON files
under the app directory. The code lives in the verriera_notes package next to this file.
"""
from __future__ import annotations

import os
import sys
from pathlib import Path

# The standalone build runs an embedded Python that does not add the script folder to sys.path.
sys.path.insert(0, str(Path(__file__).resolve().parent))

from verriera_notes.app import app  # noqa: E402  (imports after the sys.path fix on purpose)
from verriera_notes.api import system  # noqa: E402
from verriera_notes.config import VAULT_DIR  # noqa: E402
from verriera_notes.security import _detect_lan_ip, _load_lan_auth  # noqa: E402
from verriera_notes.settings import load_settings  # noqa: E402


def main() -> None:
    import uvicorn

    port = int(os.environ.get("VERRIERA_NOTES_PORT", "4177"))
    lan = bool(load_settings().get("lanAccess", False))
    host = "0.0.0.0" if lan else "127.0.0.1"
    if lan:
        _load_lan_auth()
        ip = _detect_lan_ip()
        print(f"Verriera Notes LAN mode ON: http://{ip}:{port} (PIN protected) · local: http://127.0.0.1:{port}")
    else:
        print(f"Verriera Notes running at http://127.0.0.1:{port}  (vault: {VAULT_DIR})")
    config = uvicorn.Config(app, host=host, port=port, log_level="warning", proxy_headers=False)
    # api_shutdown (used by the desktop launcher) stops this server object.
    system._UVICORN_SERVER = uvicorn.Server(config)
    system._UVICORN_SERVER.run()


if __name__ == "__main__":
    main()
