"""Installs the local speech add-on from Settings in the Microsoft Store edition.

The other editions have Add Voice Recognition.cmd in their own folder. A Store app's folder is read-only and
hidden, so there the same installer runs in the background and puts the add-on beside the notes.
"""
from __future__ import annotations

import importlib
import os
import subprocess
import sys
import threading
from typing import Any, Dict, Optional

from .config import APP_ROOT, STORE_EDITION, VOICE_HOME
from .hardware import detect_hardware
from .security import bump_revision
from .settings import load_settings, save_settings
from .voice import whisper_service

MIN_VRAM_MB = 4000  # The same limit as install_voice.py.


class VoiceInstaller:
    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._proc: Optional[subprocess.Popen] = None
        self._stopping = False
        self.state = "idle"  # "idle" | "running" | "done" | "failed"
        self.error = ""

    def offer(self) -> str:
        """What Settings can offer: "speech", "gpu" or "amd" (a graphics card the add-on does not use yet) or nothing."""
        if not STORE_EDITION:
            return ""
        if not whisper_service.available():
            return "speech"
        hw = detect_hardware()
        has_card = bool(hw["gpuName"]) and hw["gpuVramMb"] >= MIN_VRAM_MB
        if has_card and not (VOICE_HOME / "voice" / "nvidia" / "cublas").exists():
            return "gpu"
        return "amd" if hw.get("amdVramMb", 0) >= MIN_VRAM_MB and not (VOICE_HOME / "voice" / "amd").exists() else ""

    def status(self) -> Dict[str, Any]:
        # The Store and setup editions do not have this file, so Settings must not name it there.
        script = (APP_ROOT / "Add Voice Recognition.cmd").is_file()
        return {"offer": self.offer(), "state": self.state, "error": self.error, "script": script}

    def start(self) -> bool:
        with self._lock:
            if self.state == "running" or not self.offer():
                return False
            self.state, self.error = "running", ""
        threading.Thread(target=self._run, daemon=True, name="verriera-notes-voice-install").start()
        return True

    def _run(self) -> None:
        output = ""
        try:
            VOICE_HOME.mkdir(parents=True, exist_ok=True)
            with self._lock:
                if self._stopping:
                    return
                self._proc = subprocess.Popen(
                    [sys.executable, str(APP_ROOT / "install_voice.py")],
                    env={**os.environ, "VERRIERA_NOTES_VOICE_HOME": str(VOICE_HOME)},
                    stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                    text=True, encoding="utf-8", errors="replace",
                    creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
                )
            output = self._proc.communicate()[0] or ""
            print(output, flush=True)
            if self._proc.returncode:
                lines = [line.strip() for line in output.splitlines() if line.strip()]
                raise RuntimeError(lines[-1] if lines else f"Code {self._proc.returncode}")
            self._refresh()
            failed = [line for line in output.splitlines() if line.startswith("AMD graphics card support was not installed")]
            if failed:  # speech itself works, on the processor
                raise RuntimeError(failed[0])
            self.state = "done"
        except Exception as exc:
            self.error = str(exc)[:260]
            self.state = "failed"
        finally:
            self._proc = None

    @staticmethod
    def _refresh() -> None:
        """Makes the new add-on usable without a restart."""
        importlib.invalidate_caches()
        detect_hardware(force=True)
        whisper_service.reset()
        if not whisper_service.available():
            raise RuntimeError("The add-on was downloaded but cannot be loaded. Restart Verriera Notes.")
        models = whisper_service.status()["models"]
        if load_settings()["whisperModel"] not in models:
            save_settings({"whisperModel": models[0]})
        bump_revision()  # open pages load the new state

    def stop(self) -> None:
        """Ends a running download with the app. The next one removes what it left."""
        with self._lock:
            self._stopping = True
            proc = self._proc
        if proc is None or proc.poll() is not None:
            return
        if os.name == "nt":  # pip runs in a process of its own
            taskkill = os.path.join(os.environ.get("SystemRoot") or r"C:\Windows", "System32", "taskkill.exe")
            subprocess.run([taskkill, "/PID", str(proc.pid), "/T", "/F"], capture_output=True,
                           creationflags=subprocess.CREATE_NO_WINDOW)
        else:
            proc.kill()


voice_installer = VoiceInstaller()


def voice_status() -> Dict[str, Any]:
    return {**whisper_service.status(), "install": voice_installer.status()}
