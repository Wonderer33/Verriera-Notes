"""HTTP handlers for hardware info, local Whisper and cloud transcription."""
from __future__ import annotations

import asyncio
import logging
import re
import secrets
import threading
import time
from datetime import datetime
from pathlib import Path
from typing import Any, Callable, Dict, Optional

from starlette.exceptions import HTTPException
from starlette.requests import Request
from starlette.responses import JSONResponse

from . import json_object
from ..cloud_voice import cloud_transcribe, load_cloud_config, public_cloud_status, save_cloud_config
from ..config import ATTACHMENTS_DIR, CLOUD_KEY_FILE, CLOUD_PROVIDERS, MAX_AUDIO_BYTES
from ..hardware import detect_hardware
from ..voice import VoiceSettingsError, whisper_service
from ..voice_install import voice_installer, voice_status



async def api_hardware(request: Request):
    return JSONResponse(detect_hardware(force=request.query_params.get("refresh") == "1"))


async def api_cloud_whisper_config(request: Request):
    if request.method == "GET":
        return JSONResponse(public_cloud_status())
    if request.method == "DELETE":
        if CLOUD_KEY_FILE.is_file():
            CLOUD_KEY_FILE.unlink()
        return JSONResponse(public_cloud_status())
    body = await json_object(request)
    existing = load_cloud_config()
    api_key = str(body.get("apiKey") if body.get("apiKey") is not None else existing.get("apiKey") or "")
    provider = str(body.get("provider") or existing.get("provider") or "groq")
    if provider not in CLOUD_PROVIDERS or (provider != existing.get("provider") and not str(body.get("apiKey") or "").strip()):
        return JSONResponse({"error": "Choose a supported provider and supply its own API key."}, status_code=400)
    model = body.get("model") or CLOUD_PROVIDERS[provider]["model"]
    return JSONResponse(save_cloud_config(provider, api_key, str(model)))


async def _read_limited_body(request: Request, max_bytes: int) -> Optional[bytes]:
    """Read raw request body up to max_bytes without buffering unbounded payloads."""
    buf = bytearray()
    async for chunk in request.stream():
        buf.extend(chunk)
        if len(buf) > max_bytes:
            return None
    return bytes(buf)


async def api_cloud_whisper_transcribe(request: Request):
    ctype = request.headers.get("content-type", "")
    lang = request.query_params.get("language") or "auto"
    save_clip = request.query_params.get("save", "1") != "0"
    orig_name = "recording.webm"
    audio_bytes: Optional[bytes] = b""

    if "multipart/form-data" in ctype:
        form = await request.form()
        file = form.get("file") or form.get("audio")
        if not hasattr(file, "read"):
            return JSONResponse({"error": "Missing audio file"}, status_code=400)
        audio_bytes = await file.read(MAX_AUDIO_BYTES + 1)
        lang = str(form.get("language") or lang)
        save_clip = str(form.get("save", "1")) not in ("0", "false", "False")
        orig_name = getattr(file, "filename", "") or orig_name
    else:
        audio_bytes = await _read_limited_body(request, MAX_AUDIO_BYTES)
        if audio_bytes is None:
            return JSONResponse({"error": "Audio exceeds 25 MB"}, status_code=413)

    if len(audio_bytes) > MAX_AUDIO_BYTES:
        return JSONResponse({"error": "Audio exceeds 25 MB"}, status_code=413)
    if not audio_bytes:
        return JSONResponse({"error": "Empty audio recording"}, status_code=400)

    try:
        result = await asyncio.to_thread(cloud_transcribe, audio_bytes, orig_name, lang)
    except RuntimeError as exc:
        return JSONResponse({"error": str(exc)}, status_code=500)

    ext = Path(orig_name).suffix.lower() or ".webm"
    if save_clip:
        ATTACHMENTS_DIR.mkdir(parents=True, exist_ok=True)
        fname = f"voice_{datetime.now().strftime('%Y%m%d_%H%M%S')}_{secrets.token_hex(3)}{ext if ext in ('.webm','.wav','.mp3','.m4a','.ogg','.mp4') else '.webm'}"
        (ATTACHMENTS_DIR / fname).write_bytes(audio_bytes)
        result["audioUrl"] = f"/api/attachments/{fname}"
        result["audioFilename"] = fname
    return JSONResponse(result)


async def api_whisper_status(request: Request):
    return JSONResponse(voice_status())


async def api_voice_install(request: Request):
    if not voice_installer.start():
        return JSONResponse({"error": "Nothing to install, or it is already running."}, status_code=409)
    return JSONResponse(voice_installer.status(), status_code=202)


async def api_whisper_warm(request: Request):
    try:
        body = await json_object(request)
    except HTTPException:
        body = {}
    whisper_service.warm(str(body.get("model") or ""))
    return JSONResponse({"ok": True, "status": whisper_service.status()})


class DictationJobs:
    """Speech to text for a writing field, which can outlast one request.

    A phone drops a request that stays silent for about a minute, and a first model load or a slow PC takes longer.
    So the phone sends the recording once, then asks for the text. The phone keeps the recording, so nothing is
    written to disk here: after a restart the job is unknown and the phone sends the recording again.
    """
    KEEP_SECONDS = 3600

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._jobs: Dict[str, Dict[str, Any]] = {}

    def start(self, job_id: str, work: Callable[[], Dict[str, Any]]) -> Dict[str, Any]:
        """Starts the work, unless the same job is already running or done."""
        with self._lock:
            now = time.monotonic()
            self._jobs = {k: j for k, j in self._jobs.items() if not j["ended"] or now - j["ended"] < self.KEEP_SECONDS}
            job = self._jobs.get(job_id)
            if job and "error" not in job:
                return dict(job)
            job = self._jobs[job_id] = {"ended": 0.0}
            threading.Thread(target=self._run, args=(job, work), daemon=True, name="verriera-dictation").start()
            return {"ended": 0.0}

    def _run(self, job: Dict[str, Any], work: Callable[[], Dict[str, Any]]) -> None:
        try:
            outcome: Dict[str, Any] = {"result": work()}
        except VoiceSettingsError as exc:
            outcome = {"error": str(exc), "status": 400}
        except Exception as exc:
            logging.exception("Dictation failed")
            outcome = {"error": str(exc) or "Local transcription failed.", "status": 500}
        with self._lock:
            job.update(outcome, ended=time.monotonic())

    def get(self, job_id: str) -> Optional[Dict[str, Any]]:
        with self._lock:
            job = self._jobs.get(job_id)
            return dict(job) if job else None


dictation_jobs = DictationJobs()


def _dictation_response(job: Dict[str, Any]) -> JSONResponse:
    if "result" in job:
        return JSONResponse(job["result"])
    if "error" in job:
        return JSONResponse({"error": job["error"]}, status_code=job["status"])
    return JSONResponse({"pending": True}, status_code=202)


async def api_whisper_job(request: Request):
    job = dictation_jobs.get(request.path_params["job_id"])
    if job is None:
        return JSONResponse({"error": "Unknown recording. Send it again."}, status_code=404)
    return _dictation_response(job)


async def api_whisper_live(request: Request):
    """Text while the user speaks. Nothing is stored: the client keeps the recording itself."""
    ask = request.query_params
    try:
        return JSONResponse(await asyncio.to_thread(
            whisper_service.live, await request.body(), ask.get("language") or "auto", ask.get("model") or None,
            ask.get("mixed", "1") != "0", ask.get("before") or "", ask.get("last") == "1"))
    except VoiceSettingsError as exc:
        return JSONResponse({"error": str(exc)}, status_code=400)
    except Exception as exc:
        logging.warning("Live text failed: %s", type(exc).__name__)
        return JSONResponse({"error": str(exc) or "Local transcription failed."}, status_code=500)


async def api_whisper_transcribe(request: Request):
    ctype = request.headers.get("content-type", "")
    save_clip = request.query_params.get("save", "1") != "0"
    lang = request.query_params.get("language") or "auto"
    model_name = request.query_params.get("model") or None
    mixed = request.query_params.get("mixed", "1") != "0"
    job_id = request.query_params.get("job") or ""
    ext = ".webm"
    audio_bytes = b""

    if "multipart/form-data" in ctype:
        form = await request.form()
        file = form.get("file") or form.get("audio")
        if not hasattr(file, "read"):
            return JSONResponse({"error": "Missing audio file"}, status_code=400)
        audio_bytes = await file.read(MAX_AUDIO_BYTES + 1)
        lang = str(form.get("language") or lang)
        model_name = str(form.get("model") or model_name or "") or None
        mixed = str(form.get("mixed", "1")) not in ("0", "false", "False")
        job_id = str(form.get("job") or job_id)
        save_clip = str(form.get("save", "1")) not in ("0", "false", "False")
        orig_name = getattr(file, "filename", "") or "recording.webm"
        ext = Path(orig_name).suffix.lower() or ".webm"
    else:
        audio_bytes = await _read_limited_body(request, MAX_AUDIO_BYTES)
        if audio_bytes is None:
            return JSONResponse({"error": "Audio exceeds 25 MB"}, status_code=413)

    if len(audio_bytes) > MAX_AUDIO_BYTES:
        return JSONResponse({"error": "Audio exceeds 25 MB"}, status_code=413)
    if not audio_bytes:
        return JSONResponse({"error": "Empty audio recording"}, status_code=400)

    if job_id:
        if not re.fullmatch(r"[A-Za-z0-9_-]{8,80}", job_id):
            return JSONResponse({"error": "Invalid recording id"}, status_code=400)
        return _dictation_response(dictation_jobs.start(
            job_id, lambda: whisper_service.transcribe(audio_bytes, lang, model_name, mixed)))

    try:
        result = await asyncio.to_thread(whisper_service.transcribe, audio_bytes, lang, model_name, mixed)
    except VoiceSettingsError as exc:
        return JSONResponse({"error": str(exc)}, status_code=400)
    except RuntimeError as exc:
        return JSONResponse({"error": str(exc)}, status_code=500)

    if save_clip and result.get("text"):
        ATTACHMENTS_DIR.mkdir(parents=True, exist_ok=True)
        fname = f"voice_{datetime.now().strftime('%Y%m%d_%H%M%S')}_{secrets.token_hex(3)}{ext if ext in ('.webm','.wav','.mp3','.m4a','.ogg','.mp4') else '.webm'}"
        (ATTACHMENTS_DIR / fname).write_bytes(audio_bytes)
        result["audioUrl"] = f"/api/attachments/{fname}"
        result["audioFilename"] = fname
    return JSONResponse(result)
