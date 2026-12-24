"""Durable background queue for local Whisper transcription of voice memos."""
from __future__ import annotations

import json
import logging
from pathlib import Path
import threading
from typing import Any, Dict, List, Optional

from .config import ATTACHMENTS_DIR, MAX_AUDIO_BYTES, MAX_SECONDS, TRANSCRIPTION_JOBS_FILE
from .helpers import now_iso, safe_child, write_text_atomic
from . import security
from .settings import load_settings
from .vault import _find_memo_file, _parse_memo_file, list_memos, update_memo_transcript
from .voice import VoiceSettingsError, is_english_only, whisper_service


def _fmt_duration(seconds: float) -> str:
    total = max(0, int(round(seconds)))
    mins, secs = divmod(total, 60)
    return f"{mins}:{secs:02d}"


def audio_filename_from_url(audio_url: Optional[str]) -> Optional[str]:
    if not audio_url or not isinstance(audio_url, str):
        return None
    prefix = "/api/attachments/"
    if not audio_url.startswith(prefix):
        return None
    raw = audio_url[len(prefix):]
    name = Path(raw).name
    if not name or name != raw:
        return None
    return name


def check_local_transcription_ready(language: str, model_name: Optional[str]) -> Optional[str]:
    """Return an error string if local Whisper cannot start this job, or None if ready."""
    if not whisper_service.available():
        return "Local Whisper is not installed on this PC. Audio saved safely."
    st = load_settings()
    chosen_model = model_name or st.get("whisperModel") or ""
    if chosen_model and is_english_only(chosen_model) and language not in ("", "auto", "en"):
        return f"The {chosen_model} model only understands English. Pick a multilingual model or set language to Auto/English, then retry."
    return None


class TranscriptionQueue:
    """Single-worker durable queue that survives restarts and never alters user memo text."""

    def __init__(self) -> None:
        self._cond = threading.Condition(threading.RLock())
        self._jobs: List[Dict[str, Any]] = []
        self._stop = False
        self._running = False
        self._active_memo_id: Optional[str] = None
        self._thread: Optional[threading.Thread] = None

    def _load_locked(self) -> List[Dict[str, Any]]:
        if not TRANSCRIPTION_JOBS_FILE.is_file():
            return []
        try:
            data = json.loads(TRANSCRIPTION_JOBS_FILE.read_text(encoding="utf-8"))
            if isinstance(data, list):
                return [
                    j for j in data
                    if isinstance(j, dict) and isinstance(j.get("memoId"), str) and j["memoId"]
                ]
        except (OSError, ValueError):
            logging.warning("Could not read transcription jobs file; recovering from vault memos.")
        return []

    def _save_locked(self) -> None:
        TRANSCRIPTION_JOBS_FILE.parent.mkdir(parents=True, exist_ok=True)
        write_text_atomic(TRANSCRIPTION_JOBS_FILE, json.dumps(self._jobs, indent=2, ensure_ascii=False))

    def start(self) -> None:
        with self._cond:
            if self._running:
                return
            self._stop = False
            self._running = True
            loaded = self._load_locked()
            seen = set()
            recovered: List[Dict[str, Any]] = []
            for job in loaded:
                mid = job["memoId"]
                if mid in seen:
                    continue
                seen.add(mid)
                job.pop("again", None)
                recovered.append({
                    **job,
                    "status": "queued",
                })
            # Also recover any memo left queued or transcribing on disk without a queue entry.
            for memo in list_memos():
                mid = memo["id"]
                if mid not in seen and memo.get("audio") and memo.get("transcriptStatus") in ("queued", "transcribing"):
                    seen.add(mid)
                    recovered.append({
                        "memoId": mid,
                        "language": memo.get("transcriptLanguage") or "auto",
                        "model": memo.get("transcriptModel") or None,
                        "mixed": memo.get("transcriptMixed") if isinstance(memo.get("transcriptMixed"), bool) else True,
                        "status": "queued",
                        "attempts": 0,
                        "enqueuedAt": memo.get("updated") or now_iso(),
                    })
            self._jobs = recovered
            if self._jobs:
                self._save_locked()
            self._thread = threading.Thread(
                target=self._worker_loop,
                daemon=True,
                name="verriera-transcription-worker",
            )
            self._thread.start()

    def stop(self, timeout: float = 1.0) -> None:
        with self._cond:
            self._stop = True
            self._running = False
            self._cond.notify_all()
            thread = self._thread
        if thread and thread.is_alive():
            thread.join(timeout=timeout)
        with self._cond:
            if thread is not None and self._thread is thread and not thread.is_alive():
                self._thread = None

    def enqueue(
        self,
        memo_id: str,
        *,
        language: str = "auto",
        model: Optional[str] = None,
        mixed: bool = True,
    ) -> Dict[str, Any]:
        with self._cond:
            if not self._jobs and TRANSCRIPTION_JOBS_FILE.is_file():
                # Ensure externally written jobs aren't dropped if start() wasn't called yet.
                self._jobs = self._load_locked()
            existing = next((j for j in self._jobs if j["memoId"] == memo_id), None)
            if existing:
                wanted = {"language": language or "auto", "model": model or None, "mixed": bool(mixed)}
                if any(existing.get(k) != v for k, v in wanted.items()):
                    existing.update(wanted)
                    if existing.get("status") != "queued":
                        # Already being transcribed: run it once more with the new choice.
                        existing["again"] = True
                    self._save_locked()
                    self._cond.notify_all()
                return dict(existing)
            job = {
                "memoId": memo_id,
                "language": language or "auto",
                "model": model or None,
                "mixed": bool(mixed),
                "status": "queued",
                "attempts": 0,
                "enqueuedAt": now_iso(),
            }
            self._jobs.append(job)
            self._save_locked()
            self._cond.notify_all()
            return dict(job)

    def pending_count(self) -> int:
        with self._cond:
            return len(self._jobs)

    def wait_idle(self, timeout: float = 10.0) -> bool:
        import time
        deadline = time.monotonic() + timeout
        with self._cond:
            while self._jobs or self._active_memo_id is not None:
                remaining = deadline - time.monotonic()
                if remaining <= 0:
                    return False
                self._cond.wait(timeout=min(remaining, 0.2))
            return True

    def _asked_again(self, memo_id: str) -> bool:
        with self._cond:
            return any(j["memoId"] == memo_id and j.get("again") for j in self._jobs)

    def _finish_job(self, memo_id: str) -> None:
        with self._cond:
            job = next((j for j in self._jobs if j["memoId"] == memo_id), None)
            if job and job.pop("again", False):
                job["status"] = "queued"
                job["attempts"] = 0
            else:
                self._jobs = [j for j in self._jobs if j["memoId"] != memo_id]
            self._active_memo_id = None
            self._save_locked()
            self._cond.notify_all()

    def _worker_loop(self) -> None:
        while True:
            with self._cond:
                while not self._stop and not any(j.get("status") == "queued" for j in self._jobs):
                    self._cond.wait(timeout=0.5)
                if self._stop:
                    return
                job = next((j for j in self._jobs if j.get("status") == "queued"), None)
                if job is None:
                    continue
                job["status"] = "running"
                job["attempts"] = int(job.get("attempts") or 0) + 1
                job["startedAt"] = now_iso()
                self._active_memo_id = job["memoId"]
                self._save_locked()
                snapshot = dict(job)

            try:
                self._process_job(snapshot)
            except Exception:
                # Saving the result failed too. Keep the worker alive, or nothing is transcribed until a restart.
                logging.exception("Transcription worker could not finish %s", snapshot["memoId"])
                self._retry_or_drop(snapshot["memoId"])

    def _retry_or_drop(self, memo_id: str) -> None:
        with self._cond:
            self._active_memo_id = None
            job = next((j for j in self._jobs if j["memoId"] == memo_id), None)
            if job and job.pop("again", False):
                job["attempts"] = 0
            if job and int(job.get("attempts") or 0) < 3:
                job["status"] = "queued"
            else:
                self._jobs = [j for j in self._jobs if j["memoId"] != memo_id]
            try:
                self._save_locked()
            except OSError:
                logging.exception("Could not save the transcription queue")
            self._cond.notify_all()
            if not self._stop:
                self._cond.wait(timeout=0.5)

    def _process_job(self, job: Dict[str, Any]) -> None:
        memo_id = job["memoId"]
        try:
            p = _find_memo_file(memo_id)
            if not p:
                # Memo was deleted before transcription started; never resurrect it.
                self._finish_job(memo_id)
                return
            memo = _parse_memo_file(p)
            fname = audio_filename_from_url(memo.get("audio"))
            if not fname:
                update_memo_transcript(memo_id, {
                    "transcriptStatus": "failed",
                    "transcriptError": "Recording file is missing. Audio could not be transcribed.",
                    "transcriptUpdated": now_iso(),
                })
                security.bump_revision()
                self._finish_job(memo_id)
                return
            try:
                audio_path = safe_child(ATTACHMENTS_DIR, fname)
            except ValueError:
                audio_path = None
            if not audio_path or not audio_path.is_file():
                update_memo_transcript(memo_id, {
                    "transcriptStatus": "failed",
                    "transcriptError": "Recording file not found on PC.",
                    "transcriptUpdated": now_iso(),
                })
                security.bump_revision()
                self._finish_job(memo_id)
                return
            size = audio_path.stat().st_size
            if size == 0 or size > MAX_AUDIO_BYTES:
                update_memo_transcript(memo_id, {
                    "transcriptStatus": "failed",
                    "transcriptError": "Recording is empty or exceeds the 25 MB limit.",
                    "transcriptUpdated": now_iso(),
                })
                security.bump_revision()
                self._finish_job(memo_id)
                return

            update_memo_transcript(memo_id, {
                "transcriptStatus": "transcribing",
                "transcriptError": None,
                "transcriptUpdated": now_iso(),
            })
            security.bump_revision()

            st = load_settings()
            language = str(job.get("language") or st.get("whisperLanguage") or "auto")
            model_name = job.get("model") or st.get("whisperModel") or None
            mixed = bool(job.get("mixed", st.get("whisperMixed", True)))
            data = audio_path.read_bytes()
            result = whisper_service.transcribe(data, language, model_name, mixed)
            if self._asked_again(memo_id):
                self._finish_job(memo_id)
                return

            text = str(result.get("text") or "").strip()
            truncated = bool(result.get("truncated"))
            orig_sec = float(result.get("originalSeconds") or result.get("audioSeconds") or 0.0)
            audio_sec = float(result.get("audioSeconds") or 0.0)
            notice: Optional[str] = None
            if truncated:
                notice = (
                    f"Recording is {_fmt_duration(orig_sec)} — transcribed first {_fmt_duration(MAX_SECONDS)}. "
                    "Full audio saved."
                )
            elif not text:
                notice = "No speech detected."

            saved = update_memo_transcript(memo_id, {
                "transcript": text,
                "transcriptStatus": "ready" if text else "empty",
                "transcriptError": notice,
                "language": result.get("language") or (None if language == "auto" else language),
                "transcriptModel": result.get("model") or model_name,
                "transcriptDevice": result.get("device") or "",
                "transcriptDuration": round(audio_sec, 2),
                "transcriptOriginalDuration": round(orig_sec, 2),
                "transcriptTruncated": True if truncated else None,
                "transcriptElapsed": result.get("elapsed"),
                "transcriptUpdated": now_iso(),
            })
            if saved is not None:
                security.bump_revision()
            self._finish_job(memo_id)
        except VoiceSettingsError as exc:
            update_memo_transcript(memo_id, {
                "transcriptStatus": "failed",
                "transcriptError": str(exc)[:260],
                "transcriptUpdated": now_iso(),
            })
            security.bump_revision()
            self._finish_job(memo_id)
        except Exception as exc:
            with self._cond:
                stopping = self._stop
            if stopping:
                # Preserve job on disk so the next startup resumes it cleanly.
                with self._cond:
                    self._active_memo_id = None
                    self._cond.notify_all()
                return
            logging.exception("Background transcription failed for %s", memo_id)
            update_memo_transcript(memo_id, {
                "transcriptStatus": "failed",
                "transcriptError": str(exc)[:260] or "Local transcription failed.",
                "transcriptUpdated": now_iso(),
            })
            security.bump_revision()
            self._finish_job(memo_id)


transcription_queue = TranscriptionQueue()
