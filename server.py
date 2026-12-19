"""Verriera Notes Backend — Local-first Second Brain, Entries, Rooms, Canvas & Voice STT server.

Runs locally (127.0.0.1 by default, optional PIN-protected LAN) using plain Markdown + JSON files
under the app directory.
"""
from __future__ import annotations

import asyncio
import importlib.util
import io
import json
import mimetypes
import os
import re
import secrets
import shutil
import subprocess
import sys
import tempfile
import threading
import time
import urllib.parse
from datetime import datetime, date
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence, Tuple

from starlette.applications import Starlette
from starlette.requests import Request
from starlette.responses import FileResponse, JSONResponse, Response
from starlette.routing import Route
from starlette.staticfiles import StaticFiles

APP_ROOT = Path(__file__).resolve().parent
VAULT_DIR = Path(os.environ.get("VERRIERA_NOTES_DATA") or APP_ROOT) / "vault"
DIST_DIR = APP_ROOT / "app" / "dist"
MEMOS_DIR = VAULT_DIR / "memos"
NOTES_DIR = VAULT_DIR / "notes"
DAILY_DIR = VAULT_DIR / "daily"
CANVASES_DIR = VAULT_DIR / "canvases"
CHANNELS_DIR = VAULT_DIR / "channels"
ATTACHMENTS_DIR = VAULT_DIR / "attachments"
PREVIEWS_DIR = VAULT_DIR / "previews"
CHANNELS_FILE = VAULT_DIR / "channels.json"
SETTINGS_FILE = VAULT_DIR / "settings.json"
CLOUD_KEY_FILE = VAULT_DIR / "cloud_key.json"
SCREENPEN_INK_FILE = VAULT_DIR / "screenpen.json"
_SCREENPEN_ENV = (os.environ.get("VERRIERA_NOTES_SCREENPEN") or "").strip()
SCREENPEN_EXE: Optional[Path] = Path(_SCREENPEN_ENV) if _SCREENPEN_ENV else None

CLOUD_PROVIDERS = {
    "groq": {
        "label": "Groq (Whisper Large v3 Turbo)",
        "url": "https://api.groq.com/openai/v1/audio/transcriptions",
        "model": "whisper-large-v3-turbo",
    },
    "openai": {
        "label": "OpenAI (Whisper-1)",
        "url": "https://api.openai.com/v1/audio/transcriptions",
        "model": "whisper-1",
    },
}

MAX_AUDIO_BYTES = 25_000_000
MAX_UPLOAD_BYTES = 25_000_000
MAX_IMPORT_ASSETS = 100
MAX_IMPORT_TOTAL_BYTES = 50_000_000
# Request bodies: the largest upload (25 MB) plus multipart overhead, and share packs whose
# attachments arrive base64-encoded (50 MB decoded is ~67 MB) next to their notes.
MAX_REQUEST_BODY_BYTES = 32_000_000
MAX_IMPORT_BODY_BYTES = 80_000_000
MAX_SECONDS = 300
SAMPLE_RATE = 16000
IDLE_UNLOAD_SECONDS = 900
# Every language Whisper can transcribe. Mirrors WHISPER_LANGUAGES in app/src/lib/languages.ts.
WHISPER_LANGUAGES = (
    "en", "zh", "de", "es", "ru", "ko", "fr", "ja", "pt", "tr", "pl", "ca", "nl", "ar", "sv", "it", "id", "hi", "fi", "vi",
    "he", "uk", "el", "ms", "cs", "ro", "da", "hu", "ta", "no", "th", "ur", "hr", "bg", "lt", "la", "mi", "ml", "cy", "sk",
    "te", "fa", "lv", "bn", "sr", "az", "sl", "kn", "et", "mk", "br", "eu", "is", "hy", "ne", "mn", "bs", "kk", "sq", "sw",
    "gl", "mr", "pa", "si", "km", "sn", "yo", "so", "af", "oc", "ka", "be", "tg", "sd", "gu", "am", "yi", "lo", "uz", "fo",
    "ht", "ps", "tk", "nn", "mt", "sa", "lb", "my", "bo", "tl", "mg", "as", "tt", "haw", "ln", "ha", "ba", "jw", "su", "yue",
)
DEFAULT_VOCAB = "Verriera Notes, Markdown, canvas, YouTube."
_DLL_HANDLES: list = []


# ---------------------------------------------------------------------------
# Helpers: slugs, YAML frontmatter, wikilinks, tags, tasks
# ---------------------------------------------------------------------------

def slugify(text: str, fallback: str = "item") -> str:
    raw = (text or "").strip().lower()
    raw = re.sub(r"[^\w\s-]", "", raw, flags=re.UNICODE)
    raw = re.sub(r"[\s_]+", "-", raw).strip("-")
    slug = raw[:80].rstrip("-") or fallback
    return f"item-{slug}" if re.fullmatch(r"con|prn|aux|nul|com[0-9]|lpt[0-9]", slug, re.I) else slug


def write_text_atomic(path: Path, text: str) -> None:
    # Preserve the last complete file if writing or replacement fails.
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as tmp:
        pending = Path(tmp.name)
    try:
        pending.write_text(text, encoding="utf-8")
        pending.replace(path)
    finally:
        pending.unlink(missing_ok=True)


def memo_key(value: str) -> str:
    return slugify(value, short_id("m")).replace("-", "_")


def new_id(folder: Path, title: str) -> str:
    base = slugify(str(title), "item")
    candidate = base
    suffix = 1
    while (folder / f"{candidate}.md").exists() or (folder / f"{candidate}.canvas.json").exists():
        suffix += 1
        tail = f"-{suffix}"
        candidate = base[:80-len(tail)].rstrip("-") + tail
    return candidate


def now_iso() -> str:
    return datetime.now().astimezone().isoformat(timespec="seconds")


def today_str() -> str:
    return date.today().isoformat()


def short_id(prefix: str = "m") -> str:
    return f"{prefix}_{datetime.now().strftime('%H%M%S')}_{secrets.token_hex(3)}"


def safe_child(base: Path, rel: str) -> Path:
    resolved_base = base.resolve()
    target = (resolved_base / rel).resolve()
    if resolved_base != target and resolved_base not in target.parents:
        raise ValueError("Invalid path")
    return target


def parse_frontmatter(text: str) -> Tuple[Dict[str, Any], str]:
    if not text.startswith("---"):
        return {}, text
    lines = text.splitlines()
    if not lines or lines[0].strip() != "---":
        return {}, text
    end = None
    for idx in range(1, len(lines)):
        if lines[idx].strip() == "---":
            end = idx
            break
    if end is None:
        return {}, text
    meta: Dict[str, Any] = {}
    for line in lines[1:end]:
        if ":" not in line:
            continue
        key, val = line.split(":", 1)
        key = key.strip()
        val = val.strip()
        if val.startswith("[") and val.endswith("]"):
            try:
                meta[key] = json.loads(val)
            except ValueError:
                inner = val[1:-1].strip()
                meta[key] = [x.strip().strip('"').strip("'") for x in inner.split(",") if x.strip()] if inner else []
        elif val.lower() in ("true", "false"):
            meta[key] = val.lower() == "true"
        elif val.startswith('"') and val.endswith('"'):
            try:
                meta[key] = json.loads(val)
            except ValueError:
                meta[key] = val[1:-1]
        elif val == "" or val.lower() == "null":
            meta[key] = None
        else:
            meta[key] = val
    body = "\n".join(lines[end + 1:]).lstrip("\r\n")
    return meta, body


def dump_frontmatter(meta: Dict[str, Any], body: str) -> str:
    lines = ["---"]
    for key, val in meta.items():
        if val is None:
            continue
        if isinstance(val, bool):
            lines.append(f"{key}: {'true' if val else 'false'}")
        elif isinstance(val, (list, dict)):
            lines.append(f"{key}: {json.dumps(val, ensure_ascii=False)}")
        elif isinstance(val, (int, float)):
            lines.append(f"{key}: {val}")
        else:
            s = str(val)
            if any(c in s for c in (":", "#", '"', "\n", "[", "]")) or s.startswith(" "):
                lines.append(f"{key}: {json.dumps(s, ensure_ascii=False)}")
            else:
                lines.append(f"{key}: {s}")
    lines.append("---")
    if body:
        return "\n".join(lines) + "\n\n" + body.rstrip() + "\n"
    return "\n".join(lines) + "\n"


def extract_wikilinks(text: str) -> List[str]:
    found = re.findall(r"\[\[([^\]|#]+)(?:[|#][^\]]*)?\]\]", text or "")
    seen = set()
    out = []
    for item in found:
        clean = item.strip()
        if clean and clean.lower() not in seen:
            seen.add(clean.lower())
            out.append(clean)
    return out


def extract_tags(text: str) -> List[str]:
    # Strip fenced code blocks and URLs before extracting #tags
    cleaned = re.sub(r"```.*?```", "", text or "", flags=re.S)
    cleaned = re.sub(r"https?://\S+", "", cleaned)
    found = re.findall(r"(?<![\w&/])#([\w\u0400-\u04FF][\w\u0400-\u04FF/\-]*)", cleaned, flags=re.UNICODE)
    seen = set()
    out = []
    for tag in found:
        norm = tag.lower()
        if norm.isdigit() or norm in seen:
            continue
        seen.add(norm)
        out.append(tag)
    return out


def extract_tasks(text: str) -> List[Dict[str, Any]]:
    tasks = []
    for idx, line in enumerate((text or "").splitlines()):
        m = re.match(r"^\s*[-*]\s+\[([ xX])\]\s+(.*)$", line)
        if m:
            tasks.append({"line": idx, "done": m.group(1).lower() == "x", "text": m.group(2).strip()})
    return tasks


def extract_urls(text: str) -> List[str]:
    return list(dict.fromkeys(re.findall(r"https?://[^\s<>()\"']+", text or "")))


# ---------------------------------------------------------------------------
# Whisper Speech-to-Text (reuses local faster-whisper + cached HF models)
# ---------------------------------------------------------------------------

def _add_cuda_dlls() -> None:
    if os.name != "nt" or _DLL_HANDLES:
        return
    for name in ("nvidia.cublas", "nvidia.cudnn", "ctranslate2"):
        try:
            spec = importlib.util.find_spec(name)
        except ModuleNotFoundError:
            continue  # CPU-only installations have no NVIDIA namespace.
        for location in (spec.submodule_search_locations if spec and spec.submodule_search_locations else []):
            for folder in (Path(location) / "bin", Path(location)):
                if folder.is_dir():
                    try:
                        _DLL_HANDLES.append(os.add_dll_directory(str(folder)))
                    except OSError:
                        pass
                    os.environ["PATH"] = str(folder) + os.pathsep + os.environ.get("PATH", "")


def auto_languages(ui_language: str) -> Optional[Tuple[str, ...]]:
    """Languages auto-detect chooses between: English and the interface language, or any (None) for an English UI.

    Narrowing the choice keeps short, code-switched clips (for example English and Bulgarian) from being
    mistaken for a close neighbour such as Russian or Macedonian.
    """
    if ui_language in WHISPER_LANGUAGES and ui_language != "en":
        return ("en", ui_language)
    return None


def pick_language(probabilities, allowed: Optional[Sequence[str]] = None) -> Tuple[str, float]:
    probs = {str(lang): float(p) for lang, p in (probabilities or [])}
    if allowed is None:
        allowed = [lang for lang in probs if lang in WHISPER_LANGUAGES] or ["en"]
    scores = {lang: probs.get(lang, 0.0) for lang in allowed}
    best = max(allowed, key=lambda lang: scores[lang])
    total = sum(scores.values())
    return best, (scores[best] / total if total > 0 else 0.0)


def decode_audio(data: bytes):
    import av
    import numpy as np
    chunks = []
    try:
        with av.open(io.BytesIO(data), mode="r") as container:
            stream = next((s for s in container.streams if s.type == "audio"), None)
            if stream is None:
                raise RuntimeError("The recording has no audio track.")
            resampler = av.AudioResampler(format="s16", layout="mono", rate=SAMPLE_RATE)
            total = 0
            for frame in container.decode(stream):
                for out in resampler.resample(frame):
                    chunk = out.to_ndarray().reshape(-1)
                    chunks.append(chunk)
                    total += len(chunk)
                if total > MAX_SECONDS * SAMPLE_RATE:
                    break
    except RuntimeError:
        raise
    except Exception as exc:
        raise RuntimeError(f"Could not decode audio ({type(exc).__name__}: {exc})")
    if not chunks:
        raise RuntimeError("The recording is empty.")
    return np.concatenate(chunks).astype(np.float32) / 32768.0


def _phrases(audio):
    from faster_whisper.vad import get_speech_timestamps
    spans = get_speech_timestamps(audio, min_silence_duration_ms=288, speech_pad_ms=0)
    start = 0
    for left, right in zip(spans, spans[1:]):
        cut = (left["end"] + right["start"]) // 2
        if min(cut - start, len(audio) - cut) >= SAMPLE_RATE:
            yield audio[start:cut]
            start = cut
    yield audio[start:]


class WhisperService:
    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._model = None
        self._model_name = ""
        self._device = ""
        self._last_used = 0.0
        self._loading = False
        self._error = ""

    def installed_models(self) -> List[str]:
        hub = Path.home() / ".cache" / "huggingface" / "hub"
        candidates = []
        mapping = [
            ("large-v3-turbo", "models--mobiuslabsgmbh--faster-whisper-large-v3-turbo"),
            ("large-v3", "models--Systran--faster-whisper-large-v3"),
            ("small", "models--Systran--faster-whisper-small"),
            ("small.en", "models--Systran--faster-whisper-small.en"),
            ("base", "models--Systran--faster-whisper-base"),
            ("base.en", "models--Systran--faster-whisper-base.en"),
        ]
        for name, folder in mapping:
            if (hub / folder).is_dir():
                candidates.append(name)
        return candidates

    def available(self) -> bool:
        return importlib.util.find_spec("faster_whisper") is not None

    def cuda_available(self) -> bool:
        try:
            import ctranslate2
            return ctranslate2.get_cuda_device_count() > 0
        except Exception:
            return False

    def status(self) -> Dict[str, Any]:
        models = self.installed_models()
        hw = detect_hardware()
        st = load_settings()
        fallback = hw["recommendedModel"]
        preferred = st.get("whisperModel") or (models[0] if models else fallback)
        # Ensure sensible CPU-safe choice when no models exist locally
        if not self.cuda_available() and not models:
            models_offered = ["base", "small"]
        else:
            models_offered = models if models else ([hw["recommendedModel"]] + (["large-v3-turbo", "small"] if hw["tier"] == "gpu" else ["base"]))
        return {
            "available": self.available(),
            "cuda": self.cuda_available(),
            "loaded": self._model is not None,
            "loading": self._loading,
            "activeModel": self._model_name or preferred,
            "device": self._device,
            "models": list(dict.fromkeys(models_offered)),
            "cachedModels": models,
            "languages": ["auto", "en", "bg"],
            "error": self._error,
            "hardware": hw,
            "cloud": public_cloud_status(),
        }

    def _ensure(self, model_name: str):
        if self._model is not None and self._model_name == model_name:
            return self._model
        self._loading = True
        self._error = ""
        try:
            _add_cuda_dlls()
            import ctranslate2
            from faster_whisper import WhisperModel
            self._model = None
            local_only = model_name in self.installed_models()
            if ctranslate2.get_cuda_device_count() > 0:
                try:
                    self._model = WhisperModel(
                        model_name, device="cuda", compute_type="float16", local_files_only=local_only
                    )
                    self._device = "cuda"
                except Exception:
                    self._model = WhisperModel(
                        model_name, device="cpu", compute_type="int8", local_files_only=local_only
                    )
                    self._device = "cpu"
            else:
                self._model = WhisperModel(
                    model_name, device="cpu", compute_type="int8", local_files_only=local_only
                )
                self._device = "cpu"
            self._model_name = model_name
            return self._model
        except Exception as exc:
            self._error = f"{type(exc).__name__}: {exc}"[:260]
            raise RuntimeError(f"Could not load Whisper model '{model_name}': {self._error}")
        finally:
            self._loading = False

    def warm(self, model_name: Optional[str] = None) -> None:
        if not self.available():
            return
        st = load_settings()
        target = model_name or st.get("whisperModel") or self.installed_models()[0]
        if self._model is not None and self._model_name == target:
            return

        def _bg():
            with self._lock:
                try:
                    self._ensure(target)
                    self._last_used = time.monotonic()
                except Exception:
                    pass

        threading.Thread(target=_bg, daemon=True, name="verriera-notes-whisper-warm").start()

    def transcribe(
        self,
        data: bytes,
        language: str = "auto",
        model_name: Optional[str] = None,
        mixed: bool = False,
    ) -> Dict[str, Any]:
        if not self.available():
            raise RuntimeError("faster-whisper is not available in this Python environment.")
        if not data:
            raise RuntimeError("Empty audio payload.")
        if len(data) > MAX_AUDIO_BYTES:
            raise RuntimeError("Audio recording is too large (max 25 MB).")
        if language in ("", None, "auto"):
            lang_arg = None
        elif language in WHISPER_LANGUAGES:
            lang_arg = language
        else:
            raise RuntimeError("Unsupported language. Use auto or a Whisper language code such as en, es or de.")

        st = load_settings()
        candidates = auto_languages(str(st.get("uiLanguage") or "en"))
        target_model = model_name or st.get("whisperModel") or self.installed_models()[0]
        started = time.monotonic()
        audio = decode_audio(data)
        audio_seconds = len(audio) / SAMPLE_RATE
        if audio_seconds < 0.25:
            return {
                "text": "", "language": lang_arg or "", "confidence": 0.0,
                "audioSeconds": round(audio_seconds, 2), "elapsed": 0.0,
                "model": target_model, "device": self._device, "auto": lang_arg is None,
            }

        with self._lock:
            model = self._ensure(target_model)
            auto = lang_arg is None
            share = 1.0
            detected = lang_arg
            if auto:
                _, info = model.transcribe(audio, language=None)
                detected, share = pick_language(getattr(info, "all_language_probs", None), candidates)
            if auto and mixed:
                parts = list(_phrases(audio))
                texts = []
                for part in parts:
                    part_lang = detected
                    if len(parts) > 1:
                        _, info = model.transcribe(part, language=None)
                        best, pshare = pick_language(getattr(info, "all_language_probs", None), candidates)
                        if pshare >= 0.72:
                            part_lang = best
                    segments, _ = model.transcribe(
                        part,
                        language=part_lang,
                        vad_filter=len(parts) == 1,
                        beam_size=5,
                        condition_on_previous_text=False,
                        initial_prompt=DEFAULT_VOCAB,
                    )
                    heard = " ".join(s.text.strip() for s in segments).strip()
                    if re.fullmatch(r"Verriera Notes[,\s]+Markdown[,\s]+canvas[,\s]+YouTube[.!?]?", heard, re.I):
                        segments, _ = model.transcribe(
                            part, language=part_lang, vad_filter=len(parts) == 1,
                            beam_size=5, condition_on_previous_text=False,
                        )
                        heard = " ".join(s.text.strip() for s in segments).strip()
                    if heard:
                        texts.append(heard)
                text = " ".join(texts).strip()
            else:
                segments, _ = model.transcribe(
                    audio,
                    language=detected,
                    vad_filter=True,
                    beam_size=5,
                    condition_on_previous_text=False,
                    initial_prompt=DEFAULT_VOCAB,
                )
                text = " ".join(s.text.strip() for s in segments).strip()
            self._last_used = time.monotonic()

        return {
            "text": text,
            "language": detected,
            "confidence": round(share, 2),
            "auto": auto,
            "audioSeconds": round(audio_seconds, 2),
            "elapsed": round(time.monotonic() - started, 2),
            "model": self._model_name,
            "device": self._device,
        }


def _detect_ram_gb() -> float:
    try:
        if os.name == "nt":
            import ctypes

            class MEMORYSTATUSEX(ctypes.Structure):
                _fields_ = [
                    ("dwLength", ctypes.c_ulong),
                    ("dwMemoryLoad", ctypes.c_ulong),
                    ("ullTotalPhys", ctypes.c_ulonglong),
                    ("ullAvailPhys", ctypes.c_ulonglong),
                    ("ullTotalPageFile", ctypes.c_ulonglong),
                    ("ullAvailPageFile", ctypes.c_ulonglong),
                    ("ullTotalVirtual", ctypes.c_ulonglong),
                    ("ullAvailVirtual", ctypes.c_ulonglong),
                    ("ullAvailExtendedVirtual", ctypes.c_ulonglong),
                ]

            stat = MEMORYSTATUSEX()
            stat.dwLength = ctypes.sizeof(MEMORYSTATUSEX)
            if ctypes.windll.kernel32.GlobalMemoryStatusEx(ctypes.byref(stat)):
                return round(stat.ullTotalPhys / (1024 ** 3), 1)
    except Exception:
        pass
    return 0.0


def _resolve_nvidia_smi() -> Optional[str]:
    """Locate nvidia-smi using trusted system paths rather than bare PATH lookup."""
    if os.name == "nt":
        sys_root = Path(os.environ.get("SystemRoot") or r"C:\Windows")
        candidates = [
            sys_root / "System32" / "nvidia-smi.exe",
            Path(os.environ.get("ProgramFiles") or r"C:\Program Files") / "NVIDIA Corporation" / "NVSMI" / "nvidia-smi.exe",
        ]
        for c in candidates:
            if c.is_file():
                return str(c)
        return None
    for p in ("/usr/bin/nvidia-smi", "/usr/local/bin/nvidia-smi"):
        if Path(p).is_file():
            return p
    return shutil.which("nvidia-smi")


def _detect_nvidia_gpu() -> Tuple[str, int]:
    """Return (gpu_name, vram_mb) via nvidia-smi without importing heavy frameworks."""
    exe = _resolve_nvidia_smi()
    if not exe:
        return "", 0
    try:
        res = subprocess.run(
            [exe, "--query-gpu=name,memory.total", "--format=csv,noheader,nounits"],
            capture_output=True, text=True, timeout=3,
            creationflags=subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0,
        )
        if res.returncode == 0 and res.stdout.strip():
            line = res.stdout.strip().splitlines()[0]
            parts = [x.strip() for x in line.split(",")]
            name = parts[0] if parts else ""
            vram = int(float(parts[1])) if len(parts) > 1 and parts[1].replace(".", "").isdigit() else 0
            return name, vram
    except Exception:
        pass
    return "", 0


_HW_CACHE: Optional[Dict[str, Any]] = None


def detect_hardware(force: bool = False) -> Dict[str, Any]:
    """Classify the PC into gpu | balanced | light so Verriera Notes adapts features automatically."""
    global _HW_CACHE
    if _HW_CACHE is not None and not force:
        return _HW_CACHE
    cpu_cores = os.cpu_count() or 2
    ram_gb = _detect_ram_gb()
    gpu_name, vram_mb = _detect_nvidia_gpu()
    cuda_ct2 = False
    try:
        if importlib.util.find_spec("ctranslate2") is not None:
            import ctranslate2
            cuda_ct2 = ctranslate2.get_cuda_device_count() > 0
    except Exception:
        cuda_ct2 = False
    whisper_installed = importlib.util.find_spec("faster_whisper") is not None

    if cuda_ct2 or (gpu_name and vram_mb >= 4000):
        tier = "gpu"
        tier_label = "GPU Studio"
        recommended_model = "large-v3"
        recommended_engine = "local" if whisper_installed else "browser"
        reason = f"Detected {gpu_name or 'CUDA GPU'}" + (f" ({round(vram_mb / 1024, 1)} GB VRAM)" if vram_mb else "")
    elif cpu_cores >= 6 and (ram_gb == 0 or ram_gb >= 10):
        tier = "balanced"
        tier_label = "Balanced CPU"
        recommended_model = "small"
        recommended_engine = "browser"
        reason = f"No dedicated NVIDIA GPU · {cpu_cores} cores, {ram_gb or '?'} GB RAM — lighter voice defaults recommended"
    else:
        tier = "light"
        tier_label = "Light Laptop"
        recommended_model = "base"
        recommended_engine = "record"
        reason = f"Lightweight hardware · {cpu_cores} cores, {ram_gb or '?'} GB RAM — offline clips, browser dictation & TTS"

    _HW_CACHE = {
        "cpuCores": cpu_cores,
        "ramGb": ram_gb,
        "gpuName": gpu_name,
        "gpuVramMb": vram_mb,
        "cuda": cuda_ct2,
        "whisperInstalled": whisper_installed,
        "tier": tier,
        "tierLabel": tier_label,
        "tierReason": reason,
        "recommendedModel": recommended_model,
        "recommendedEngine": recommended_engine,
    }
    return _HW_CACHE


def _dpapi_protect(secret: str) -> Optional[str]:
    """Encrypt a secret string with Windows DPAPI (CurrentUser scope). Returns base64 or None."""
    if os.name != "nt" or not secret:
        return None
    try:
        import base64
        import ctypes
        from ctypes import wintypes

        class DATA_BLOB(ctypes.Structure):
            _fields_ = [("cbData", wintypes.DWORD), ("pbData", ctypes.POINTER(ctypes.c_char))]

        raw = secret.encode("utf-8")
        buf = ctypes.create_string_buffer(raw, len(raw))
        in_blob = DATA_BLOB(len(raw), ctypes.cast(buf, ctypes.POINTER(ctypes.c_char)))
        out_blob = DATA_BLOB()
        crypt32 = ctypes.windll.crypt32
        kernel32 = ctypes.windll.kernel32
        if not crypt32.CryptProtectData(ctypes.byref(in_blob), "VerrieraNotesKey", None, None, None, 0, ctypes.byref(out_blob)):
            return None
        try:
            enc = ctypes.string_at(out_blob.pbData, out_blob.cbData)
            return base64.b64encode(enc).decode("ascii")
        finally:
            kernel32.LocalFree(out_blob.pbData)
    except Exception:
        return None


def _dpapi_unprotect(b64_text: str) -> str:
    """Decrypt a Windows DPAPI base64 string (CurrentUser scope)."""
    if os.name != "nt" or not b64_text:
        return ""
    try:
        import base64
        import ctypes
        from ctypes import wintypes

        class DATA_BLOB(ctypes.Structure):
            _fields_ = [("cbData", wintypes.DWORD), ("pbData", ctypes.POINTER(ctypes.c_char))]

        raw = base64.b64decode(b64_text.encode("ascii"))
        buf = ctypes.create_string_buffer(raw, len(raw))
        in_blob = DATA_BLOB(len(raw), ctypes.cast(buf, ctypes.POINTER(ctypes.c_char)))
        out_blob = DATA_BLOB()
        crypt32 = ctypes.windll.crypt32
        kernel32 = ctypes.windll.kernel32
        if not crypt32.CryptUnprotectData(ctypes.byref(in_blob), None, None, None, None, 0, ctypes.byref(out_blob)):
            return ""
        try:
            return ctypes.string_at(out_blob.pbData, out_blob.cbData).decode("utf-8")
        finally:
            kernel32.LocalFree(out_blob.pbData)
    except Exception:
        return ""


def load_cloud_config() -> Dict[str, Any]:
    if CLOUD_KEY_FILE.is_file():
        try:
            data = json.loads(CLOUD_KEY_FILE.read_text(encoding="utf-8"))
            if isinstance(data, dict):
                if data.get("dpapi") and data.get("apiKeyB64"):
                    return {
                        "provider": data.get("provider") or "groq",
                        "apiKey": _dpapi_unprotect(str(data["apiKeyB64"])),
                        "model": data.get("model") or CLOUD_PROVIDERS["groq"]["model"],
                        "encrypted": True,
                    }
                return data
        except (OSError, ValueError):
            pass
    return {"provider": "groq", "apiKey": "", "model": CLOUD_PROVIDERS["groq"]["model"]}


def save_cloud_config(provider: str, api_key: str, model: Optional[str] = None) -> Dict[str, Any]:
    if provider not in CLOUD_PROVIDERS:
        raise ValueError("Unknown provider")
    prov = provider
    key_clean = api_key.strip()
    mdl = (model or CLOUD_PROVIDERS[prov]["model"]).strip()
    enc = _dpapi_protect(key_clean)
    if enc is not None:
        cfg: Dict[str, Any] = {"provider": prov, "model": mdl, "dpapi": True, "apiKeyB64": enc}
    else:
        cfg = {"provider": prov, "model": mdl, "apiKey": key_clean}
    CLOUD_KEY_FILE.parent.mkdir(parents=True, exist_ok=True)
    write_text_atomic(CLOUD_KEY_FILE, json.dumps(cfg, indent=2))
    return public_cloud_status()


def public_cloud_status() -> Dict[str, Any]:
    cfg = load_cloud_config()
    key = str(cfg.get("apiKey") or "")
    prov = cfg.get("provider") if cfg.get("provider") in CLOUD_PROVIDERS else "groq"
    return {
        "configured": bool(key),
        "provider": prov,
        "model": cfg.get("model") or CLOUD_PROVIDERS[prov]["model"],
        "keyHint": f"••••{key[-4:]}" if len(key) >= 8 else ("••••" if key else ""),
        "providers": [{"id": k, "label": v["label"], "defaultModel": v["model"]} for k, v in CLOUD_PROVIDERS.items()],
    }


def cloud_transcribe(data: bytes, filename: str, language: str = "auto") -> Dict[str, Any]:
    """Send an audio clip to the user's configured Groq or OpenAI Whisper API using stdlib urllib."""
    cfg = load_cloud_config()
    api_key = str(cfg.get("apiKey") or "").strip()
    if len(data) > MAX_AUDIO_BYTES:
        raise ValueError("Audio exceeds 25 MB")
    if not api_key:
        raise RuntimeError("No cloud Whisper API key configured in Settings.")
    prov = cfg.get("provider") if cfg.get("provider") in CLOUD_PROVIDERS else "groq"
    if cfg.get("provider") not in CLOUD_PROVIDERS:
        raise RuntimeError("Unknown provider")
    url = CLOUD_PROVIDERS[prov]["url"]
    model = cfg.get("model") or CLOUD_PROVIDERS[prov]["model"]
    boundary = f"----VerrieraNotesBoundary{secrets.token_hex(12)}"
    safe_name = Path(filename or "recording.webm").name or "recording.webm"
    ctype = mimetypes.guess_type(safe_name)[0] or "audio/webm"

    parts: List[bytes] = []

    def add_field(name: str, value: str):
        parts.append(f"--{boundary}\r\nContent-Disposition: form-data; name=\"{name}\"\r\n\r\n{value}\r\n".encode("utf-8"))

    add_field("model", model)
    add_field("response_format", "verbose_json")
    if language in WHISPER_LANGUAGES:
        add_field("language", language)
    parts.append(
        (f"--{boundary}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"{safe_name}\"\r\n"
         f"Content-Type: {ctype}\r\n\r\n").encode("utf-8") + data + b"\r\n"
    )
    parts.append(f"--{boundary}--\r\n".encode("utf-8"))
    body = b"".join(parts)

    import urllib.error
    import urllib.request

    started = time.monotonic()
    req = urllib.request.Request(
        url,
        data=body,
        method="POST",
        headers={
            "Authorization": f"Bearer {api_key}",
            "Content-Type": f"multipart/form-data; boundary={boundary}",
        },
    )
    try:
        with urllib.request.urlopen(req, timeout=60) as resp:
            payload = json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as exc:
        raise RuntimeError(f"Cloud Whisper error ({exc.code}). Check provider settings.") from exc
    except Exception as exc:
        raise RuntimeError(f"Cloud Whisper request failed: {exc}")

    return {
        "text": str(payload.get("text") or "").strip(),
        "language": str(payload.get("language") or ("" if language == "auto" else language))[:5],
        "confidence": 1.0,
        "auto": language == "auto",
        "audioSeconds": round(float(payload.get("duration") or 0.0), 2),
        "elapsed": round(time.monotonic() - started, 2),
        "model": model,
        "device": f"cloud:{prov}",
    }


whisper_service = WhisperService()


# ---------------------------------------------------------------------------
# Vault Storage & Seed Data
# ---------------------------------------------------------------------------

def default_settings() -> Dict[str, Any]:
    hw = detect_hardware()
    installed = whisper_service.installed_models()
    if (APP_ROOT / "python" / "python314._pth").is_file() and not installed:
        preferred = "base"
    elif hw["tier"] == "gpu" and "large-v3" in installed:
        preferred = "large-v3"
    elif installed:
        preferred = installed[0]
    else:
        preferred = hw["recommendedModel"]
    return {
        "uiLanguage": "en",  # "en" | "bg" | "es" | "ru" | "de"
        "richLinkPreviews": False,
        "startupScreen": "home",  # "home" | "stream"
        "lanAccess": False,  # opt-in OFF by default; restart Verriera Notes after toggling
        "homeConfig": {
            "title": "Verriera Notes",
            "widgets": ["stats", "clock", "routine", "calendar", "tasks", "highlights"],
            "hidden": [],
            "routine": [
                "Check today's focus & open tasks",
                "Capture raw ideas (text or voice)",
                "Review one linked note or visual map",
            ],
        },
        "voiceEngine": "auto",  # "auto" | "local" | "cloud" | "browser" | "record"
        "whisperModel": preferred,
        "whisperLanguage": "auto",
        "whisperMixed": True,
        "saveAudioClips": True,
        "streamOrder": "chat",  # "chat" (oldest->newest) or "feed" (newest->oldest)
        "accent": "amber",
        "userName": "Wanderer",
        "ttsEnabled": True,
        "ttsRate": 1.0,
        "screenPenShortcut": "Alt+P",
    }


def load_settings() -> Dict[str, Any]:
    st = default_settings()
    if SETTINGS_FILE.is_file():
        try:
            loaded = json.loads(SETTINGS_FILE.read_text(encoding="utf-8"))
            if isinstance(loaded, dict):
                st.update(loaded)
        except (OSError, ValueError):
            pass
    return st


def save_settings(patch: Dict[str, Any]) -> Dict[str, Any]:
    st = load_settings()
    allowed = set(default_settings().keys()) | {"ttsVoice"}
    for k, v in patch.items():
        if k in allowed:
            st[k] = v
    SETTINGS_FILE.parent.mkdir(parents=True, exist_ok=True)
    write_text_atomic(SETTINGS_FILE, json.dumps(st, indent=2, ensure_ascii=False))
    return st


def load_channels_doc() -> Dict[str, Any]:
    if CHANNELS_FILE.is_file():
        try:
            return json.loads(CHANNELS_FILE.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            pass
    return {"categories": [], "channels": []}


def save_channels_doc(doc: Dict[str, Any]) -> None:
    CHANNELS_FILE.parent.mkdir(parents=True, exist_ok=True)
    write_text_atomic(CHANNELS_FILE, json.dumps(doc, indent=2, ensure_ascii=False))
    sync_channel_hubs(doc)


def sync_channel_hubs(doc: Optional[Dict[str, Any]] = None) -> None:
    doc = doc or load_channels_doc()
    CHANNELS_DIR.mkdir(parents=True, exist_ok=True)
    memos = list_memos()
    by_ch: Dict[str, List[Dict[str, Any]]] = {}
    for m in memos:
        by_ch.setdefault(m["channel"], []).append(m)
    cat_map = {c["id"]: c["name"] for c in doc.get("categories", [])}
    for ch in doc.get("channels", []):
        slug = ch["id"]
        ch_memos = sorted(by_ch.get(slug, []), key=lambda x: x["created"], reverse=True)
        lines = [
            f"# #{ch['name']}",
            "",
            ch.get("description") or f"Notes and ideas for {ch['name']}.",
            "",
            f"- Category: **{cat_map.get(ch.get('category'), 'General')}**",
            f"- Entries: {len(ch_memos)}",
            "",
            "## Recent Entries",
            "",
        ]
        for m in ch_memos[:40]:
            preview = re.sub(r"\s+", " ", (m["body"] or "").strip())[:110]
            lines.append(f"- `{m['created'][:10]}` [[{m['id']}]] — {preview}")
        meta = {
            "type": "channel-hub",
            "channel": slug,
            "category": ch.get("category"),
            "updated": now_iso(),
        }
        write_text_atomic(safe_child(CHANNELS_DIR, f"{slug}.md"), dump_frontmatter(meta, "\n".join(lines)))


def canvas_to_markdown(canvas: Dict[str, Any]) -> str:
    nodes = canvas.get("nodes", [])
    edges = [n for n in nodes if n.get("type") in ("arrow", "line")]
    boxes = [n for n in nodes if n.get("type") in ("rect", "diamond", "ellipse", "text", "memo", "frame")]
    box_map = {b["id"]: b for b in boxes}
    lines = [
        f"# Canvas: {canvas.get('title', canvas.get('id'))}",
        "",
        canvas.get("description") or "Visual concept map synced from Verriera Notes Canvas.",
        "",
    ]
    if boxes:
        lines.append("## Concepts & Nodes")
        lines.append("")
        for b in boxes:
            label = (b.get("text") or "").replace("\n", " / ").strip()
            if label:
                tag = b.get("type", "node").capitalize()
                lines.append(f"- **[{tag}]** {label}")
        lines.append("")
    links = []
    for e in edges:
        src = box_map.get(e.get("fromId") or "")
        dst = box_map.get(e.get("toId") or "")
        if src and dst:
            sl = (src.get("text") or src["id"]).replace("\n", " ").strip()
            dl = (dst.get("text") or dst["id"]).replace("\n", " ").strip()
            lbl = f" *({e['label']})*" if e.get("label") else ""
            links.append(f"- `{sl}` -> `{dl}`{lbl}")
    if links:
        lines.append("## Connections")
        lines.append("")
        lines.extend(links)
        lines.append("")
    meta = {
        "type": "canvas-outline",
        "canvasId": canvas.get("id"),
        "title": canvas.get("title"),
        "channel": canvas.get("channel") or "ideas",
        "updated": canvas.get("updated") or now_iso(),
        "nodeCount": len(boxes),
        "connectionCount": len(links),
    }
    return dump_frontmatter(meta, "\n".join(lines))


def write_agents_and_index() -> None:
    """Keep AGENTS.md, Home.md, and INDEX.md fresh so any LLM can navigate the vault cleanly."""
    agents_md = """# Verriera Notes Knowledge Vault — LLM Navigation Guide

This folder is a plain-text, local-first personal knowledge vault maintained by **Verriera Notes**.
Every thought, themed room stream, voice transcription, evergreen note, daily log,
and visual concept diagram is stored here as clean flat files.

## Structure
- `INDEX.md` — live auto-generated map of all categories, rooms, concept notes, canvases, open tasks, and tags.
- `Home.md` — central hub connecting every major area via `[[wikilinks]]`.
- `channels.json` — ordered category and room registry.
- `channels/<slug>.md` — per-room hub note linking every entry inside that room.
- `memos/YYYY-MM/<id>.md` — atomic timestamped entries (text, voice transcriptions, checklists, link cards, sketches) with YAML frontmatter.
- `notes/<slug>.md` — long-form evergreen notes (drafts, frameworks, guides, reading notes).
- `daily/YYYY-MM-DD.md` — daily journal & activity index.
- `canvases/<slug>.canvas.json` — full visual concept map geometry, shapes, freehand strokes, and bound connectors.
- `canvases/<slug>.md` — clean Markdown outline of every node and directed arrow on the canvas for fast LLM reading.
- `attachments/` — uploaded images, Screen Pen snapshots, and saved voice clips.

## Conventions
- Connect ideas across rooms with `[[wikilinks]]` and inline `#tags`.
- Frontmatter fields: `id`, `channel`, `created`, `updated`, `pinned`, `kind` (`text|voice|sketch|task|link`), `language`, `tags`, `links`, `audio`.
- To answer a question about the user's ideas: read `INDEX.md` first, follow relevant `channels/<slug>.md`, `canvases/<slug>.md`, or `notes/<slug>.md`, then drill into specific `memos/` entries.
"""
    write_text_atomic((VAULT_DIR / "AGENTS.md"), agents_md)

    doc = load_channels_doc()
    memos = list_memos()
    notes = list_notes()
    canvases = list_canvases()

    cat_map = {c["id"]: c["name"] for c in doc.get("categories", [])}
    idx_lines = [
        "# Verriera Notes Vault Index",
        "",
        f"_Updated: {now_iso()} · {len(memos)} entries · {len(notes)} notes · {len(canvases)} canvases_",
        "",
        "## Channels",
        "",
    ]
    home_lines = ["# Home", "", "Welcome to **Verriera Notes** — your calm space for notes, voice, visual maps & connected ideas.", "", "## Rooms", ""]
    counts: Dict[str, int] = {}
    for m in memos:
        counts[m["channel"]] = counts.get(m["channel"], 0) + 1
    for cat in doc.get("categories", []):
        idx_lines.append(f"### {cat['name']}")
        home_lines.append(f"### {cat['name']}")
        for ch in doc.get("channels", []):
            if ch.get("category") == cat["id"]:
                c_n = counts.get(ch["id"], 0)
                idx_lines.append(f"- [[{ch['id']}|#{ch['name']}]] ({c_n}) — {ch.get('description', '')}")
                home_lines.append(f"- [[{ch['id']}|#{ch['name']}]]")
        idx_lines.append("")
        home_lines.append("")

    if notes:
        idx_lines.append("## Evergreen Concept Notes")
        idx_lines.append("")
        home_lines.append("## Key Concepts")
        home_lines.append("")
        for n in notes:
            idx_lines.append(f"- [[{n['id']}|{n['title']}]] ({n.get('channel') or 'general'})")
            home_lines.append(f"- [[{n['id']}|{n['title']}]]")
        idx_lines.append("")
        home_lines.append("")

    if canvases:
        idx_lines.append("## Visual Canvases")
        idx_lines.append("")
        home_lines.append("## Visual Canvases")
        home_lines.append("")
        for cv in canvases:
            idx_lines.append(f"- [[{cv['id']}|{cv['title']}]] — {cv.get('nodeCount', 0)} shapes, {cv.get('connectionCount', 0)} connections")
            home_lines.append(f"- [[{cv['id']}|{cv['title']}]]")
        idx_lines.append("")
        home_lines.append("")

    open_tasks = []
    tag_counts: Dict[str, int] = {}
    for m in memos:
        for t in m.get("tasks", []):
            if not t["done"]:
                open_tasks.append((m["channel"], m["id"], t["text"]))
        for tag in m.get("tags", []):
            tag_counts[tag] = tag_counts.get(tag, 0) + 1
    if open_tasks:
        idx_lines.append("## Open Tasks")
        idx_lines.append("")
        for ch, mid, txt in open_tasks[:30]:
            idx_lines.append(f"- [ ] {txt} (`#{ch}`, [[{mid}]])")
        idx_lines.append("")

    if tag_counts:
        top_tags = sorted(tag_counts.items(), key=lambda x: (-x[1], x[0]))[:30]
        idx_lines.append("## Top Tags")
        idx_lines.append("")
        idx_lines.append(" ".join(f"`#{t}` ({c})" for t, c in top_tags))
        idx_lines.append("")

    write_text_atomic((VAULT_DIR / "INDEX.md"), "\n".join(idx_lines))
    write_text_atomic((VAULT_DIR / "Home.md"), dump_frontmatter({"type": "moc", "updated": now_iso()}, "\n".join(home_lines)))


# ---------------------------------------------------------------------------
# Memo / Note / Daily / Canvas CRUD
# ---------------------------------------------------------------------------

def _memo_path(memo_id: str, created_iso: str) -> Path:
    ym = (created_iso or today_str())[:7]
    if not re.match(r"^\d{4}-\d{2}$", ym):
        ym = today_str()[:7]
    folder = MEMOS_DIR / ym
    folder.mkdir(parents=True, exist_ok=True)
    return folder / f"{memo_id}.md"


def _find_memo_file(memo_id: str) -> Optional[Path]:
    safe_id = Path(memo_id).name
    if not re.fullmatch(r"[\w-]+", safe_id) or safe_id != memo_id:
        return None
    for p in MEMOS_DIR.rglob(f"{safe_id}.md"):
        return p
    return None


def _parse_memo_file(p: Path) -> Dict[str, Any]:
    raw = p.read_text(encoding="utf-8")
    meta, body = parse_frontmatter(raw)
    mid = str(meta.get("id") or p.stem)
    created = str(meta.get("created") or datetime.fromtimestamp(p.stat().st_mtime).astimezone().isoformat(timespec="seconds"))
    updated = str(meta.get("updated") or created)
    tags = meta.get("tags") if isinstance(meta.get("tags"), list) else []
    merged_tags = list(dict.fromkeys([*tags, *extract_tags(body)]))
    links = extract_wikilinks(body)
    tasks = extract_tasks(body)
    urls = extract_urls(body)
    attachments = meta.get("attachments") if isinstance(meta.get("attachments"), list) else []
    highlights = meta.get("highlights") if isinstance(meta.get("highlights"), list) else []
    return {
        "id": mid,
        "channel": str(meta.get("channel") or "daily-dump"),
        "created": created,
        "updated": updated,
        "date": created[:10],
        "pinned": bool(meta.get("pinned", False)),
        "kind": str(meta.get("kind") or ("task" if tasks and len(tasks) >= 1 and not attachments else "text")),
        "language": meta.get("language"),
        "audio": meta.get("audio"),
        "canvasRef": meta.get("canvasRef"),
        "replyTo": meta.get("replyTo"),
        "attachments": attachments,
        "highlights": highlights,
        "tags": merged_tags,
        "links": links,
        "tasks": tasks,
        "urls": urls,
        "body": body,
        "path": str(p.relative_to(VAULT_DIR)).replace("\\", "/"),
    }


def list_memos(channel: Optional[str] = None, date_filter: Optional[str] = None,
               tag: Optional[str] = None, query: Optional[str] = None,
               pinned_only: bool = False) -> List[Dict[str, Any]]:
    if not MEMOS_DIR.is_dir():
        return []
    out = []
    q = (query or "").strip().lower()
    t = (tag or "").strip().lstrip("#").lower()
    if q:
        pass
    for p in MEMOS_DIR.rglob("*.md"):
        try:
            m = _parse_memo_file(p)
        except Exception:
            continue
        if channel and channel != "all" and m["channel"] != channel:
            continue
        if date_filter and m["date"] != date_filter:
            continue
        if pinned_only and not m["pinned"]:
            continue
        if t and not any(x.lower() == t or x.lower().startswith(t + "/") for x in m["tags"]):
            continue
        hl_text = " ".join(f"{h.get('quote', '')} {h.get('note', '')}" for h in m.get("highlights", []))
        if q and q not in m["body"].lower() and q not in hl_text.lower() and q not in m["channel"].lower() and not any(q in x.lower() for x in m["tags"]):
            continue
        out.append(m)
    out.sort(key=lambda x: x["created"])
    return out


def create_memo(payload: Dict[str, Any]) -> Dict[str, Any]:
    body = str(payload.get("body") or "").strip()
    attachments = payload.get("attachments") if isinstance(payload.get("attachments"), list) else []
    audio = payload.get("audio")
    if not body and not attachments and not audio:
        raise ValueError("Memo cannot be empty.")
    mid = payload.get("id") or short_id("m")
    mid = memo_key(str(mid))
    if _find_memo_file(mid):
        raise ValueError("This memo already exists.")
    created = payload.get("created") or now_iso()
    if len(created) == 10 and re.match(r"^\d{4}-\d{2}-\d{2}$", created):
        created = f"{created}T{datetime.now().strftime('%H:%M:%S')}{datetime.now().astimezone().strftime('%z')[:3]}:{datetime.now().astimezone().strftime('%z')[3:]}"
    tags = list(dict.fromkeys([*(payload.get("tags") or []), *extract_tags(body)]))
    links = extract_wikilinks(body)
    tasks = extract_tasks(body)
    kind = payload.get("kind") or ("voice" if audio else ("sketch" if payload.get("canvasRef") else ("task" if tasks else ("link" if extract_urls(body) and len(body.splitlines()) <= 2 else "text"))))
    meta = {
        "id": mid,
        "channel": str(payload.get("channel") or "inbox"),
        "created": created,
        "updated": now_iso(),
        "pinned": bool(payload.get("pinned", False)),
        "kind": kind,
        "language": payload.get("language"),
        "audio": audio,
        "canvasRef": payload.get("canvasRef"),
        "replyTo": payload.get("replyTo"),
        "attachments": attachments,
        "highlights": payload.get("highlights") if isinstance(payload.get("highlights"), list) else [],
        "tags": tags,
        "links": links,
    }
    p = _memo_path(mid, created)
    write_text_atomic(p, dump_frontmatter(meta, body))
    write_agents_and_index()
    sync_channel_hubs()
    return _parse_memo_file(p)


def update_memo(memo_id: str, patch: Dict[str, Any]) -> Dict[str, Any]:
    p = _find_memo_file(memo_id)
    if not p:
        raise FileNotFoundError(memo_id)
    meta, body = parse_frontmatter(p.read_text(encoding="utf-8"))
    if "body" in patch and patch["body"] is not None:
        body = str(patch["body"])
    for key in ("channel", "pinned", "kind", "language", "audio", "canvasRef", "replyTo", "attachments", "highlights"):
        if key in patch:
            meta[key] = patch[key]
    meta["id"] = meta.get("id") or memo_id
    meta["updated"] = now_iso()
    explicit_tags = patch["tags"] if isinstance(patch.get("tags"), list) else (meta.get("tags") if isinstance(meta.get("tags"), list) else [])
    meta["tags"] = list(dict.fromkeys([*explicit_tags, *extract_tags(body)])) if "body" in patch else explicit_tags
    # If body removed a tag, keep only body tags + any explicit tags passed in patch
    if "body" in patch and "tags" not in patch:
        meta["tags"] = extract_tags(body)
    meta["links"] = extract_wikilinks(body)
    write_text_atomic(p, dump_frontmatter(meta, body))
    write_agents_and_index()
    sync_channel_hubs()
    return _parse_memo_file(p)


def delete_memo(memo_id: str) -> bool:
    p = _find_memo_file(memo_id)
    if not p:
        return False
    p.unlink()
    write_agents_and_index()
    sync_channel_hubs()
    return True


def _parse_note_file(p: Path) -> Dict[str, Any]:
    raw = p.read_text(encoding="utf-8")
    meta, body = parse_frontmatter(raw)
    title = str(meta.get("title") or "")
    if not title:
        for line in body.splitlines():
            if line.startswith("# "):
                title = line[2:].strip()
                break
    title = title or p.stem.replace("-", " ").title()
    return {
        "id": p.stem,
        "title": title,
        "channel": str(meta.get("channel") or "ideas"),
        "kind": str(meta.get("kind") or "note"),
        "created": str(meta.get("created") or datetime.fromtimestamp(p.stat().st_mtime).astimezone().isoformat(timespec="seconds")),
        "updated": str(meta.get("updated") or datetime.fromtimestamp(p.stat().st_mtime).astimezone().isoformat(timespec="seconds")),
        "tags": list(dict.fromkeys([*(meta.get("tags") if isinstance(meta.get("tags"), list) else []), *extract_tags(body)])),
        "links": extract_wikilinks(body),
        "tasks": extract_tasks(body),
        "body": body,
        "path": str(p.relative_to(VAULT_DIR)).replace("\\", "/"),
    }


def list_notes() -> List[Dict[str, Any]]:
    if not NOTES_DIR.is_dir():
        return []
    out = []
    for p in sorted(NOTES_DIR.glob("*.md")):
        try:
            out.append(_parse_note_file(p))
        except Exception:
            continue
    out.sort(key=lambda x: x["updated"], reverse=True)
    return out


def save_note(note_id: Optional[str], payload: Dict[str, Any]) -> Dict[str, Any]:
    NOTES_DIR.mkdir(parents=True, exist_ok=True)
    title = str(payload.get("title") or "").strip() or "Untitled Note"
    nid = slugify(note_id or title, short_id("note"))
    p = safe_child(NOTES_DIR, f"{nid}.md")
    created = now_iso()
    if p.is_file():
        old_meta, _ = parse_frontmatter(p.read_text(encoding="utf-8"))
        created = str(old_meta.get("created") or created)
    body = str(payload.get("body") if payload.get("body") is not None else f"# {title}\n\n")
    meta = {
        "id": nid,
        "title": title,
        "channel": str(payload.get("channel") or "ideas"),
        "kind": str(payload.get("kind") or "note"),
        "created": created,
        "updated": now_iso(),
        "tags": extract_tags(body),
        "links": extract_wikilinks(body),
    }
    write_text_atomic(p, dump_frontmatter(meta, body))
    write_agents_and_index()
    return _parse_note_file(p)


def delete_note(note_id: str) -> bool:
    p = safe_child(NOTES_DIR, f"{Path(note_id).name}.md")
    if not p.is_file():
        return False
    p.unlink()
    write_agents_and_index()
    return True


def get_daily_note(day: str) -> Dict[str, Any]:
    if not re.match(r"^\d{4}-\d{2}-\d{2}$", day):
        raise ValueError("Invalid date")
    DAILY_DIR.mkdir(parents=True, exist_ok=True)
    p = DAILY_DIR / f"{day}.md"
    if p.is_file():
        meta, body = parse_frontmatter(p.read_text(encoding="utf-8"))
    else:
        meta = {"type": "daily", "date": day, "focus": "", "mood": ""}
        body = ""
    day_memos = list_memos(date_filter=day)
    return {
        "date": day,
        "focus": str(meta.get("focus") or ""),
        "mood": str(meta.get("mood") or ""),
        "body": body,
        "links": extract_wikilinks(body),
        "tags": extract_tags(body),
        "memos": day_memos,
        "updated": str(meta.get("updated") or ""),
    }


def save_daily_note(day: str, payload: Dict[str, Any]) -> Dict[str, Any]:
    if not re.match(r"^\d{4}-\d{2}-\d{2}$", day):
        raise ValueError("Invalid date")
    DAILY_DIR.mkdir(parents=True, exist_ok=True)
    p = DAILY_DIR / f"{day}.md"
    body = str(payload.get("body") or "")
    meta = {
        "type": "daily",
        "date": day,
        "focus": str(payload.get("focus") or ""),
        "mood": str(payload.get("mood") or ""),
        "updated": now_iso(),
        "tags": extract_tags(body),
        "links": extract_wikilinks(body),
    }
    write_text_atomic(p, dump_frontmatter(meta, body))
    return get_daily_note(day)


def list_canvases() -> List[Dict[str, Any]]:
    if not CANVASES_DIR.is_dir():
        return []
    out = []
    for p in sorted(CANVASES_DIR.glob("*.canvas.json")):
        try:
            data = json.loads(p.read_text(encoding="utf-8"))
            nodes = data.get("nodes", [])
            edges = [n for n in nodes if n.get("type") in ("arrow", "line")]
            boxes = [n for n in nodes if n.get("type") in ("rect", "diamond", "ellipse", "text", "memo", "frame")]
            out.append({
                "id": data.get("id") or p.name.replace(".canvas.json", ""),
                "title": data.get("title") or p.name.replace(".canvas.json", ""),
                "channel": data.get("channel") or "projects",
                "description": data.get("description") or "",
                "updated": data.get("updated") or datetime.fromtimestamp(p.stat().st_mtime).astimezone().isoformat(timespec="seconds"),
                "nodeCount": len(boxes),
                "connectionCount": len(edges),
                "strokeCount": len([n for n in nodes if n.get("type") in ("pen", "highlighter")]),
            })
        except Exception:
            continue
    out.sort(key=lambda x: x["updated"], reverse=True)
    return out


def get_canvas(canvas_id: str) -> Dict[str, Any]:
    cid = Path(canvas_id).name
    p = safe_child(CANVASES_DIR, f"{cid}.canvas.json")
    if not p.is_file():
        raise FileNotFoundError(canvas_id)
    return json.loads(p.read_text(encoding="utf-8"))


def save_canvas(canvas_id: Optional[str], payload: Dict[str, Any]) -> Dict[str, Any]:
    CANVASES_DIR.mkdir(parents=True, exist_ok=True)
    title = str(payload.get("title") or "Untitled Canvas").strip()
    cid = slugify(canvas_id or title, short_id("canvas"))
    p = safe_child(CANVASES_DIR, f"{cid}.canvas.json")
    doc = {
        "id": cid,
        "title": title,
        "channel": str(payload.get("channel") or "projects"),
        "description": str(payload.get("description") or ""),
        "background": str(payload.get("background") or "dots"),
        "viewport": payload.get("viewport") or {"x": 0, "y": 0, "zoom": 1},
        "nodes": payload.get("nodes") if isinstance(payload.get("nodes"), list) else [],
        "updated": now_iso(),
    }
    write_text_atomic(p, json.dumps(doc, indent=2, ensure_ascii=False))
    write_text_atomic((CANVASES_DIR / f"{cid}.md"), canvas_to_markdown(doc))
    write_agents_and_index()
    return doc


def delete_canvas(canvas_id: str) -> bool:
    cid = Path(canvas_id).name
    p = safe_child(CANVASES_DIR, f"{cid}.canvas.json")
    md = safe_child(CANVASES_DIR, f"{cid}.md")
    removed = False
    if p.is_file():
        p.unlink()
        removed = True
    if md.is_file():
        md.unlink()
    if removed:
        write_agents_and_index()
    return removed


# ---------------------------------------------------------------------------
# Knowledge Graph & Calendar Aggregation
# ---------------------------------------------------------------------------

def build_graph() -> Dict[str, Any]:
    ch_doc = load_channels_doc()
    cat_map = {c["id"]: c for c in ch_doc.get("categories", [])}
    nodes: Dict[str, Dict[str, Any]] = {}
    edges: List[Dict[str, Any]] = []
    edge_keys = set()

    def add_node(nid: str, label: str, ntype: str, group: str, color: str, meta: Optional[Dict[str, Any]] = None):
        if nid not in nodes:
            nodes[nid] = {"id": nid, "label": label, "type": ntype, "group": group, "color": color, "degree": 0, **(meta or {})}

    def add_edge(src: str, dst: str, kind: str = "link"):
        if not src or not dst or src == dst:
            return
        if src not in nodes or dst not in nodes:
            return
        key = (min(src, dst), max(src, dst), kind)
        if key in edge_keys:
            return
        edge_keys.add(key)
        edges.append({"source": src, "target": dst, "kind": kind})
        nodes[src]["degree"] += 1
        nodes[dst]["degree"] += 1

    # Home hub
    add_node("hub:home", "Home", "hub", "home", "#e5a94c", {"summary": "Central map of Verriera Notes"})

    # Channels
    ch_colors: Dict[str, str] = {}
    lookup: Dict[str, str] = {"home": "hub:home"}
    for ch in ch_doc.get("channels", []):
        cat = cat_map.get(ch.get("category"), {})
        col = ch.get("color") or cat.get("color") or "#94a3b8"
        ch_colors[ch["id"]] = col
        nid = f"channel:{ch['id']}"
        add_node(nid, f"#{ch['name']}", "channel", ch.get("category") or "general", col, {"refId": ch["id"]})
        add_edge("hub:home", nid, "hierarchy")
        lookup[ch["id"].lower()] = nid
        lookup[ch["name"].lower()] = nid

    # Notes
    notes = list_notes()
    for n in notes:
        nid = f"note:{n['id']}"
        col = ch_colors.get(n["channel"], "#a78bfa")
        add_node(nid, n["title"], "note", n["channel"], col, {"refId": n["id"]})
        add_edge(f"channel:{n['channel']}", nid, "contains")
        lookup[n["id"].lower()] = nid
        lookup[n["title"].lower()] = nid

    # Canvases
    canvases = list_canvases()
    for cv in canvases:
        nid = f"canvas:{cv['id']}"
        col = "#38bdf8"
        add_node(nid, cv["title"], "canvas", cv["channel"], col, {"refId": cv["id"]})
        add_edge(f"channel:{cv['channel']}", nid, "contains")
        lookup[cv["id"].lower()] = nid
        lookup[cv["title"].lower()] = nid

    # Memos (all memos that have links, tags, pins, voice, or canvas refs—plus recent ones up to 160 for readability)
    memos = list_memos()
    active_dates = set()
    tag_nodes_added = set()
    for m in memos[-160:]:
        nid = f"memo:{m['id']}"
        short_label = re.sub(r"[#*_`\[\]]+", "", (m["body"] or "").splitlines()[0] if m["body"] else m["id"]).strip()[:34] or m["id"]
        col = ch_colors.get(m["channel"], "#94a3b8")
        add_node(nid, short_label, "memo", m["channel"], col, {"refId": m["id"], "channel": m["channel"], "date": m["date"], "kind": m["kind"]})
        add_edge(f"channel:{m['channel']}", nid, "memo")
        active_dates.add(m["date"])
        lookup[m["id"].lower()] = nid
        if m.get("canvasRef"):
            add_edge(nid, f"canvas:{m['canvasRef']}", "canvas")

    # Daily nodes for active days (cap 20)
    for d in sorted(active_dates)[-20:]:
        nid = f"daily:{d}"
        add_node(nid, d, "daily", "daily", "#f59e0b", {"refId": d})
        add_edge("hub:home", nid, "daily")
        for m in memos:
            if m["date"] == d and f"memo:{m['id']}" in nodes:
                add_edge(nid, f"memo:{m['id']}", "daily-memo")

    # Resolve wikilinks
    def resolve_link(target: str) -> Optional[str]:
        low = target.strip().lower()
        if low in lookup:
            return lookup[low]
        sl = slugify(low, "")
        if sl in lookup:
            return lookup[sl]
        return None

    for n in notes:
        src = f"note:{n['id']}"
        for lk in n.get("links", []):
            dst = resolve_link(lk)
            if not dst:
                dst = f"ghost:{slugify(lk, 'concept')}"
                add_node(dst, lk, "concept", "concept", "#64748b", {"ghost": True, "refId": lk})
                lookup[lk.lower()] = dst
            add_edge(src, dst, "wikilink")

    for m in memos[-160:]:
        src = f"memo:{m['id']}"
        for lk in m.get("links", []):
            dst = resolve_link(lk)
            if not dst:
                dst = f"ghost:{slugify(lk, 'concept')}"
                add_node(dst, lk, "concept", "concept", "#64748b", {"ghost": True, "refId": lk})
                lookup[lk.lower()] = dst
            add_edge(src, dst, "wikilink")
        # Shared top tags as soft links (only tags used >= 2 times)
        for tag in m.get("tags", [])[:3]:
            tid = f"tag:{tag.lower()}"
            if tid not in tag_nodes_added:
                count = sum(1 for mm in memos if any(t.lower() == tag.lower() for t in mm.get("tags", [])))
                if count >= 2:
                    add_node(tid, f"#{tag}", "tag", "tag", "#fbbf24", {"refId": tag})
                    tag_nodes_added.add(tid)
            if tid in tag_nodes_added:
                add_edge(src, tid, "tag")

    return {"nodes": list(nodes.values()), "edges": edges}


def build_heatmap_and_stats() -> Dict[str, Any]:
    memos = list_memos()
    notes = list_notes()
    canvases = list_canvases()
    by_day: Dict[str, Dict[str, Any]] = {}
    tag_counts: Dict[str, int] = {}
    channel_counts: Dict[str, int] = {}
    open_tasks = 0
    done_tasks = 0

    for m in memos:
        d = m["date"]
        slot = by_day.setdefault(d, {"count": 0, "voice": 0, "sketch": 0, "tasks": 0})
        slot["count"] += 1
        if m["kind"] == "voice":
            slot["voice"] += 1
        if m["kind"] == "sketch" or m.get("canvasRef"):
            slot["sketch"] += 1
        for t in m.get("tasks", []):
            if t["done"]:
                done_tasks += 1
            else:
                open_tasks += 1
                slot["tasks"] += 1
        channel_counts[m["channel"]] = channel_counts.get(m["channel"], 0) + 1
        for tag in m.get("tags", []):
            tag_counts[tag] = tag_counts.get(tag, 0) + 1

    for n in notes:
        for t in n.get("tasks", []):
            if t["done"]:
                done_tasks += 1
            else:
                open_tasks += 1

    if DAILY_DIR.is_dir():
        for p in sorted(DAILY_DIR.glob("*.md")):
            d = p.stem
            if not re.match(r"^\d{4}-\d{2}-\d{2}$", d):
                continue
            try:
                meta, dbody = parse_frontmatter(p.read_text(encoding="utf-8"))
            except OSError:
                continue
            dfocus = str(meta.get("focus") or "").strip()
            if dfocus or dbody.strip():
                slot = by_day.setdefault(d, {"count": 0, "voice": 0, "sketch": 0, "tasks": 0})
                slot["hasDaily"] = True
                if dfocus:
                    slot["dailyFocus"] = dfocus[:80]

    tags = [{"tag": k, "count": v} for k, v in sorted(tag_counts.items(), key=lambda x: (-x[1], x[0].lower()))]
    today = today_str()
    return {
        "heatmap": by_day,
        "tags": tags,
        "channelCounts": channel_counts,
        "totals": {
            "memos": len(memos),
            "today": by_day.get(today, {}).get("count", 0),
            "notes": len(notes),
            "canvases": len(canvases),
            "openTasks": open_tasks,
            "doneTasks": done_tasks,
        },
    }


def search_all(q: str) -> Dict[str, Any]:
    needle = (q or "").strip().lower()
    if not needle:
        return {"memos": [], "notes": [], "canvases": [], "channels": []}
    doc = load_channels_doc()
    channels = [c for c in doc.get("channels", []) if needle in c["name"].lower() or needle in (c.get("description") or "").lower()]
    memos = [m for m in list_memos(query=needle)][::-1][:25]
    notes = [n for n in list_notes() if needle in n["title"].lower() or needle in n["body"].lower()][:15]
    canvases = [c for c in list_canvases() if needle in c["title"].lower() or needle in (c.get("description") or "").lower()][:10]
    return {"channels": channels, "memos": memos, "notes": notes, "canvases": canvases}


# ---------------------------------------------------------------------------
# First-run Interactive Tutorial Vault Seed (clean, universal, editable/deletable)
# ---------------------------------------------------------------------------

def seed_vault_if_empty() -> None:
    for d in (VAULT_DIR, MEMOS_DIR, NOTES_DIR, DAILY_DIR, CANVASES_DIR, CHANNELS_DIR, ATTACHMENTS_DIR):
        d.mkdir(parents=True, exist_ok=True)
    if CHANNELS_FILE.is_file() or any(p.is_file() for p in VAULT_DIR.rglob("*")):
        return

    channels_doc = {
        "categories": [
            {"id": "start", "name": "Start Here", "color": "#e5a94c"},
            {"id": "ideas-work", "name": "Ideas & Projects", "color": "#38bdf8"},
            {"id": "journal", "name": "Journal & Mind", "color": "#a78bfa"},
        ],
        "channels": [
            {"id": "start-here", "category": "start", "name": "start-here", "icon": "sparkles", "description": "Interactive guide showing how Verriera Notes works. Edit or delete anytime!", "color": "#e5a94c", "pinned": True},
            {"id": "inbox", "category": "start", "name": "inbox", "icon": "inbox", "description": "Fast capture space for raw thoughts, links, and voice clips.", "color": "#f59e0b"},
            {"id": "to-do-list", "category": "start", "name": "to-do-list", "icon": "check-square", "description": "Checklists collected across your day.", "color": "#34c98b"},
            {"id": "ideas", "category": "ideas-work", "name": "ideas", "icon": "lightbulb", "description": "Brainstorm rough concepts before turning them into plans.", "color": "#38bdf8"},
            {"id": "projects", "category": "ideas-work", "name": "projects", "icon": "layers", "description": "Active builds, scripts, videos, research, or goals.", "color": "#60a5fa"},
            {"id": "reading-notes", "category": "ideas-work", "name": "reading-notes", "icon": "book-open", "description": "Quotes, highlights, and lessons from books or articles.", "color": "#818cf8"},
            {"id": "insights", "category": "journal", "name": "insights", "icon": "compass", "description": "Mental models, patterns, and reflections worth keeping.", "color": "#a78bfa"},
            {"id": "daily-notes", "category": "journal", "name": "daily-notes", "icon": "sun", "description": "Quick snapshots and end-of-day wrap-ups.", "color": "#c084fc"},
        ],
    }
    save_channels_doc(channels_doc)
    save_settings(default_settings())

    today = today_str()
    tz = datetime.now().astimezone().strftime("%z")
    tz = f"{tz[:3]}:{tz[3:]}"

    def ts(day_offset: int, hh: int, mm: int) -> str:
        from datetime import timedelta
        d = (date.today() + timedelta(days=day_offset)).isoformat()
        return f"{d}T{hh:02d}:{mm:02d}:00{tz}"

    starter_memos = [
        {
            "id": "m_tour_welcome",
            "channel": "start-here",
            "created": ts(0, 9, 0),
            "pinned": True,
            "kind": "text",
            "body": "**Welcome to Verriera Notes!** This starter workspace is a short interactive tour so you can explore right away — **feel free to edit or delete any starter item** once you're ready.\n\n**4 Connected Views (top-left):**\n- **Stream** — fast themed rooms for writing, checklists, images, and voice\n- **Brain** — live knowledge graph + resizable Markdown **Note Studio**\n- **Canvas** — freeform visual maps with boxes, diamonds, and smart snapped arrows\n- **Calendar** — daily notes, activity dates, and a roll-up of all open tasks\n\nStart with the visual tour: [[Verriera Notes - How Everything Connects]] · Read: [[Verriera Notes Overview]] #guide #verriera-notes",
        },
        {
            "id": "m_tour_controls",
            "channel": "start-here",
            "created": ts(0, 9, 10),
            "pinned": False,
            "kind": "text",
            "body": "**Power Tips You'll Love:**\n- Press **`Ctrl+K`** anywhere to jump to any room, note, canvas, or action\n- Press **`Alt+P`** for the **Screen Pen** overlay (`PERM` stays saved even after closing Verriera Notes; switch to `TEMP` for session-only ink)\n- Hover or right-click any room on the left for **`⋯`** options: **Pin, Unread, Rename, Move, Fork, Export `.md`, Archive, Delete**\n- Drag the **vertical divider lines** between panels to resize them (double-click to reset)\n- Use **`Chat Order Down / Up`** in the composer bar to choose newest at the bottom or top\n- Open **Settings** (bottom-left) to pick your **Interface Language** (EN / BG / ES / RU / DE) and **Voice mode** #guide #tips",
        },
        {
            "id": "m_tour_checklist",
            "channel": "to-do-list",
            "created": ts(0, 9, 20),
            "pinned": True,
            "kind": "task",
            "body": "**First 5 Minutes (try checking items off!):**\n- [x] Launch Verriera Notes\n- [ ] Open [[Verriera Notes - How Everything Connects]] and drag a box — watch its arrows follow!\n- [ ] Switch to **Brain**, drag nodes, and resize **Note Studio** using the divider line\n- [ ] Toggle **Screen Pen (`Alt+P`)** and try box-selecting strokes with **`V`**\n- [ ] Click **Voice** (or **Record Clip**) below and try **Read Aloud** on any entry #guide #tasks",
        },
        {
            "id": "m_tour_idea",
            "channel": "ideas",
            "created": ts(-1, 14, 30),
            "pinned": False,
            "kind": "sketch",
            "canvasRef": "verriera-notes-overview-map",
            "body": "**How an Idea Evolves in Verriera Notes:**\n1. Capture a raw thought in `#inbox` (text or voice)\n2. Tag it (`#ideas`) and connect it with `[[Visual Thinking & Canvas]]`\n3. Click **Send to Canvas** on hover to place it on a visual diagram\n4. Click **Promote to Note** when it grows into a full document\n\nEverything saves as clean local Markdown + JSON inside `vault/`! #ideas #workflow",
        },
        {
            "id": "m_tour_inbox",
            "channel": "inbox",
            "created": ts(-1, 11, 15),
            "pinned": False,
            "kind": "text",
            "body": "Sample quick thought dropped in `#inbox` — paste screenshots directly with `Ctrl+V`, drop links, or click **Promote to Note** when an idea deserves its own page. Linked to [[Knowledge Graph Guide]] #inbox #sample",
        },
        {
            "id": "m_tour_insight",
            "channel": "insights",
            "created": ts(-2, 18, 40),
            "pinned": False,
            "kind": "text",
            "body": "Good tools disappear into the background. Write first, link only what genuinely connects, and sketch visually when words start feeling crowded.\n\nSee [[Knowledge Graph Guide]] · [[Visual Thinking & Canvas]] #insight #clarity",
        },
        {
            "id": "m_tour_highlight",
            "channel": "reading-notes",
            "created": ts(-1, 16, 20),
            "pinned": True,
            "kind": "text",
            "highlights": [
                {
                    "id": "hl_demo_1",
                    "quote": "Underline the single sentence that stops you — future-you (and any AI helper) only needs the spark, not the whole hour.",
                    "note": "Paste any YouTube, X, Reddit, or article link and click + Highlight to build your own shelf of resonance.",
                    "timestamp": "",
                    "url": "",
                }
            ],
            "body": "**Sample Highlight Card** — Paste any **YouTube, X, Reddit, or article link** into any room to get a rich preview thumbnail. Click **`+ Highlight`** (or **`Transcript`** on YouTube videos!) to underline quotes and timestamps that really hit you. #highlights #reading",
        },
    ]
    for sm in starter_memos:
        create_memo(sm)

    # Starter evergreen notes
    save_note("verriera-notes-overview", {
        "title": "Verriera Notes Overview",
        "channel": "start-here",
        "body": """# Verriera Notes Overview

Welcome! **Verriera Notes** is your local-first workspace for capturing thoughts, speaking ideas, sketching diagrams, and linking concepts — all stored as clean plain-text files inside `vault/`.

## The 4 Views
1. **Stream** — themed rooms on the left for fast writing, checklists, images, voice clips, and quick sorting.
2. **Brain** — an interactive knowledge graph linking every room, note, canvas, tag, and daily entry alongside a resizable Markdown **Note Studio**.
3. **Canvas** — freeform visual boards with rectangles, diamonds, ellipses, frames, freehand drawing, linked entry cards, and smart arrows that stay connected when you move boxes.
4. **Calendar** — monthly overview with daily notes (`vault/daily/YYYY-MM-DD.md`) and all open tasks rolled up in one place.

## Connected Notes
- [[Knowledge Graph Guide]]
- [[Visual Thinking & Canvas]]
- [[Verriera Notes - How Everything Connects]]

## Deleting This Guide
Everything here is ordinary user data — rename, edit, archive, or delete any starter room, note, or canvas whenever you're ready.

#guide #verriera-notes
""",
    })

    save_note("knowledge-graph-guide", {
        "title": "Knowledge Graph Guide",
        "channel": "insights",
        "body": """# Knowledge Graph Guide

Every time you write `[[Note Title]]` or `#tag` anywhere in Verriera Notes, the **Brain** view builds connections automatically.

## Tips
- **Hover** any node to spotlight its neighbors and dim unrelated clutter.
- **Drag** nodes around to explore clusters; scroll to zoom and drag empty space to pan.
- Use **Local 1-hop / 2-hop** to focus around the note you're currently editing.
- **Drag the vertical divider** between the graph and **Note Studio** to make the editor as wide as you want (double-click to reset).
- Click **LLM Bundle** in the top bar anytime to copy a clean Markdown map of your whole workspace (`vault/AGENTS.md` + `INDEX.md` + canvas outlines).

Connected: [[Verriera Notes Overview]] · [[Visual Thinking & Canvas]] #guide #graph
""",
    })

    save_note("visual-thinking-and-canvas", {
        "title": "Visual Thinking & Canvas",
        "channel": "ideas",
        "body": """# Visual Thinking & Canvas

Use **Canvas** when a list of sentences isn't enough and you want to *see* how concepts relate.

## Useful Shortcuts
- **`V`** — Select & drag a **box around multiple items** to move, restyle, copy, or delete them together (`Shift+Click` toggles items, `Ctrl+A` selects all)
- **`H`** or hold **`Space`** — Pan around the board
- **`R` / `D` / `O`** — Rectangle / Diamond / Ellipse
- **`A` / `L`** — Smart Arrow (snaps to boxes!) / Line
- **`P` / `M` / `T` / `F` / `E`** — Pen / Highlighter / Text / Pillar Frame / Eraser
- **Double-click** any shape to type directly inside it (supports any language)
- **Voice Box** — speak a concept and drop it right onto the board

Every canvas saves two files inside `vault/canvases/`:
1. `<id>.canvas.json` — full geometry and styling
2. `<id>.md` — readable text outline of nodes and arrows (e.g. `Spark -> Plan -> Execute`)

Try the tour board: [[Verriera Notes - How Everything Connects]] · [[Idea to Action Template]] #guide #canvas
""",
    })

    # Starter Canvas 1: Self-explanatory visual tour of Verriera Notes!
    save_canvas("verriera-notes-overview-map", {
        "title": "Verriera Notes - How Everything Connects",
        "channel": "start-here",
        "description": "Visual walkthrough showing how Stream, Brain, Canvas, Calendar, Voice, and Screen Pen connect inside Verriera Notes.",
        "background": "dots",
        "viewport": {"x": 45, "y": 30, "zoom": 0.9},
        "nodes": [
            # Top Root Hub
            {"id": "root", "type": "rect", "x": 430, "y": 30, "w": 200, "h": 62, "text": "Verriera Notes\nYour Local Workspace", "stroke": "#e5a94c", "fill": "rgba(229,169,76,0.16)", "strokeWidth": 2.2, "fontSize": 15},

            # 4 Main Pillar Boxes
            {"id": "p_stream", "type": "rect", "x": 60, "y": 165, "w": 185, "h": 64, "text": "1. STREAM\nRooms, Text & Voice", "stroke": "#34c98b", "fill": "rgba(52,201,139,0.14)", "strokeWidth": 1.8},
            {"id": "p_brain", "type": "rect", "x": 305, "y": 165, "w": 185, "h": 64, "text": "2. BRAIN\nGraph & Note Studio", "stroke": "#a78bfa", "fill": "rgba(167,139,250,0.14)", "strokeWidth": 1.8},
            {"id": "p_canvas", "type": "rect", "x": 550, "y": 165, "w": 185, "h": 64, "text": "3. CANVAS\nBoxes & Smart Arrows", "stroke": "#38bdf8", "fill": "rgba(56,189,248,0.14)", "strokeWidth": 1.8},
            {"id": "p_cal", "type": "rect", "x": 795, "y": 165, "w": 185, "h": 64, "text": "4. CALENDAR\nDaily Notes & Tasks", "stroke": "#f59e0b", "fill": "rgba(245,158,11,0.14)", "strokeWidth": 1.8},

            # Connecting Arrows from Root to 4 Pillars
            {"id": "a_r1", "type": "arrow", "fromId": "root", "toId": "p_stream", "x": 450, "y": 92, "x2": 152, "y2": 165, "stroke": "#34c98b", "strokeWidth": 1.6},
            {"id": "a_r2", "type": "arrow", "fromId": "root", "toId": "p_brain", "x": 490, "y": 92, "x2": 398, "y2": 165, "stroke": "#a78bfa", "strokeWidth": 1.6},
            {"id": "a_r3", "type": "arrow", "fromId": "root", "toId": "p_canvas", "x": 560, "y": 92, "x2": 642, "y2": 165, "stroke": "#38bdf8", "strokeWidth": 1.6},
            {"id": "a_r4", "type": "arrow", "fromId": "root", "toId": "p_cal", "x": 600, "y": 92, "x2": 887, "y2": 165, "stroke": "#f59e0b", "strokeWidth": 1.6},

            # Workflow Frame + Connected Steps
            {"id": "wf_frame", "type": "frame", "x": 50, "y": 295, "w": 940, "h": 170, "text": "Try dragging any box below — smart arrows follow automatically! (Delete when done)", "stroke": "#64748b", "fill": "rgba(255,255,255,0.015)", "strokeWidth": 1.2, "dashed": True},
            {"id": "w_1", "type": "ellipse", "x": 85, "y": 350, "w": 155, "h": 74, "text": "Raw Spark\nType or Speak", "stroke": "#e5a94c", "fill": "rgba(229,169,76,0.12)", "strokeWidth": 1.8},
            {"id": "w_2", "type": "rect", "x": 300, "y": 355, "w": 155, "h": 64, "text": "Tag & Link\n#tag  [[Note]]", "stroke": "#34c98b", "fill": "rgba(52,201,139,0.12)", "strokeWidth": 1.8},
            {"id": "w_3", "type": "diamond", "x": 515, "y": 342, "w": 165, "h": 90, "text": "Worth\nExpanding?", "stroke": "#a78bfa", "fill": "rgba(167,139,250,0.12)", "strokeWidth": 1.8},
            {"id": "w_4", "type": "rect", "x": 740, "y": 355, "w": 210, "h": 64, "text": "Note + Visual Map\n+ Action Checklist", "stroke": "#38bdf8", "fill": "rgba(56,189,248,0.12)", "strokeWidth": 1.8},

            {"id": "a_w1", "type": "arrow", "fromId": "w_1", "toId": "w_2", "x": 240, "y": 387, "x2": 300, "y2": 387, "stroke": "#94a3b8", "strokeWidth": 1.8},
            {"id": "a_w2", "type": "arrow", "fromId": "w_2", "toId": "w_3", "x": 455, "y": 387, "x2": 515, "y2": 387, "stroke": "#94a3b8", "strokeWidth": 1.8},
            {"id": "a_w3", "type": "arrow", "fromId": "w_3", "toId": "w_4", "x": 680, "y": 387, "x2": 740, "y2": 387, "stroke": "#38bdf8", "strokeWidth": 1.8, "label": "yes"},

            # Bottom row: Tools + Linked Entry Card + Local Storage
            {"id": "t_pen", "type": "rect", "x": 65, "y": 520, "w": 205, "h": 68, "text": "SCREEN PEN (Alt+P)\nDraw over any view\nPERM stays after restart", "stroke": "#f26878", "fill": "rgba(242,104,120,0.12)", "strokeWidth": 1.7},
            {"id": "t_memo", "type": "memo", "x": 330, "y": 505, "w": 270, "h": 100, "text": "Welcome to Verriera Notes! This is a live linked entry card. Double-click it to jump straight back to #start-here.", "memoId": "m_tour_welcome", "stroke": "#e5a94c", "fill": "rgba(24,28,38,0.95)", "strokeWidth": 1.5},
            {"id": "t_vault", "type": "rect", "x": 660, "y": 520, "w": 320, "h": 68, "text": "LOCAL vault/ FOLDER\nPlain Markdown + JSON files\nReady for any AI assistant (LLM Bundle)", "stroke": "#94a3b8", "fill": "rgba(148,163,184,0.10)", "strokeWidth": 1.6, "dashed": True},

            # Dashed feedback link
            {"id": "a_fb", "type": "arrow", "fromId": "w_4", "toId": "t_vault", "x": 845, "y": 419, "x2": 820, "y2": 520, "stroke": "#94a3b8", "strokeWidth": 1.5, "dashed": True, "label": "auto-saved"},
            {"id": "a_tm", "type": "arrow", "fromId": "t_memo", "toId": "p_stream", "x": 390, "y": 505, "x2": 152, "y2": 229, "stroke": "#e5a94c", "strokeWidth": 1.2, "dashed": True},
        ],
    })

    # Starter Canvas 2: Reusable blank-friendly project template
    save_canvas("idea-to-action-template", {
        "title": "Idea to Action Template",
        "channel": "ideas",
        "description": "Reusable visual template — double-click any shape to replace with your own project steps.",
        "background": "dots",
        "viewport": {"x": 80, "y": 70, "zoom": 0.95},
        "nodes": [
            {"id": "tpl_1", "type": "ellipse", "x": 60, "y": 130, "w": 165, "h": 76, "text": "Idea / Spark", "stroke": "#e5a94c", "fill": "rgba(229,169,76,0.14)", "strokeWidth": 2},
            {"id": "tpl_2", "type": "rect", "x": 290, "y": 136, "w": 170, "h": 64, "text": "Research & Notes", "stroke": "#38bdf8", "fill": "rgba(56,189,248,0.14)", "strokeWidth": 1.8},
            {"id": "tpl_3", "type": "diamond", "x": 520, "y": 122, "w": 165, "h": 92, "text": "Clear Next\nStep?", "stroke": "#a78bfa", "fill": "rgba(167,139,250,0.14)", "strokeWidth": 1.8},
            {"id": "tpl_4", "type": "rect", "x": 755, "y": 136, "w": 170, "h": 64, "text": "Build / Execute", "stroke": "#34c98b", "fill": "rgba(52,201,139,0.14)", "strokeWidth": 1.8},
            {"id": "tpl_5", "type": "rect", "x": 518, "y": 280, "w": 170, "h": 58, "text": "Park in #ideas", "stroke": "#94a3b8", "fill": "rgba(148,163,184,0.10)", "strokeWidth": 1.5, "dashed": True},
            {"id": "ta_1", "type": "arrow", "fromId": "tpl_1", "toId": "tpl_2", "x": 225, "y": 168, "x2": 290, "y2": 168, "stroke": "#94a3b8", "strokeWidth": 1.8},
            {"id": "ta_2", "type": "arrow", "fromId": "tpl_2", "toId": "tpl_3", "x": 460, "y": 168, "x2": 520, "y2": 168, "stroke": "#94a3b8", "strokeWidth": 1.8},
            {"id": "ta_3", "type": "arrow", "fromId": "tpl_3", "toId": "tpl_4", "x": 685, "y": 168, "x2": 755, "y2": 168, "stroke": "#34c98b", "strokeWidth": 1.8, "label": "yes"},
            {"id": "ta_4", "type": "arrow", "fromId": "tpl_3", "toId": "tpl_5", "x": 602, "y": 214, "x2": 602, "y2": 280, "stroke": "#94a3b8", "strokeWidth": 1.5, "dashed": True, "label": "later"},
        ],
    })

    save_daily_note(today, {
        "focus": "Explore Verriera Notes's 4 views, then customize or delete starter notes.",
        "mood": "curious",
        "body": "Welcome to your first **Daily Note** (`vault/daily/" + today + ".md`).\n\nEverything you write, record, or draw on this date shows up right below.\n\n- Start with [[Verriera Notes Overview]]\n- Visual map: [[Verriera Notes - How Everything Connects]]\n- Edit or replace this page anytime!",
    })


# ---------------------------------------------------------------------------
# HTTP API Routes
# ---------------------------------------------------------------------------

async def api_bootstrap(request: Request):
    return JSONResponse({
        "settings": load_settings(),
        "channelsDoc": load_channels_doc(),
        "memos": list_memos(),
        "notes": list_notes(),
        "canvases": list_canvases(),
        "stats": build_heatmap_and_stats(),
        "whisper": whisper_service.status(),
        "vaultPath": str(VAULT_DIR) if _is_loopback(request) else "",
        "screenPenAvailable": bool(SCREENPEN_EXE and SCREENPEN_EXE.is_file()),
    })


async def api_settings(request: Request):
    if request.method == "GET":
        return JSONResponse(load_settings())
    patch = await request.json()
    return JSONResponse(save_settings(patch))


async def api_channels(request: Request):
    if request.method == "GET":
        return JSONResponse(load_channels_doc())
    body = await request.json()
    if not isinstance(body, dict):
        return JSONResponse({"error": "Invalid room data"}, status_code=400)
    if "categories" in body or "channels" in body:
        for group in ("categories", "channels"):
            rows = body.get(group)
            if not isinstance(rows, list) or any(
                not isinstance(row, dict) or not isinstance(row.get("name"), str)
                or not isinstance(row.get("id"), str) or not re.fullmatch(r"[\w-]+", row["id"])
                or Path(row["id"]).is_reserved() for row in rows
            ) or len({row["id"].casefold() for row in rows}) != len(rows):
                return JSONResponse({"error": f"Invalid {group}"}, status_code=400)
        save_channels_doc(body)
        write_agents_and_index()
        return JSONResponse(body)
    doc = load_channels_doc()
    name = str(body.get("name") or "").strip()
    if not name:
        return JSONResponse({"error": "Channel name required"}, status_code=400)
    cid = slugify(name, short_id("ch"))
    existing = {c["id"] for c in doc["channels"]}
    base = cid
    i = 2
    while cid in existing:
        cid = f"{base}-{i}"
        i += 1
    cat_id = str(body.get("category") or (doc["categories"][0]["id"] if doc["categories"] else "daily"))
    cat_color = next((c.get("color", "#e5a94c") for c in doc["categories"] if c["id"] == cat_id), "#e5a94c")
    new_ch = {
        "id": cid,
        "category": cat_id,
        "name": slugify(name, name),
        "icon": body.get("icon") or "hash",
        "description": str(body.get("description") or "").strip(),
        "color": body.get("color") or cat_color,
    }
    doc["channels"].append(new_ch)
    save_channels_doc(doc)
    write_agents_and_index()
    return JSONResponse({"channel": new_ch, "channelsDoc": doc}, status_code=201)


async def api_category_create(request: Request):
    body = await request.json()
    name = str(body.get("name") or "").strip()
    if not name:
        return JSONResponse({"error": "Category name required"}, status_code=400)
    doc = load_channels_doc()
    cid = slugify(name, short_id("cat"))
    if any(c["id"] == cid for c in doc["categories"]):
        cid = f"{cid}-{secrets.token_hex(2)}"
    cat = {"id": cid, "name": name, "color": body.get("color") or "#e5a94c"}
    doc["categories"].append(cat)
    save_channels_doc(doc)
    write_agents_and_index()
    return JSONResponse({"category": cat, "channelsDoc": doc}, status_code=201)


async def api_channel_detail(request: Request):
    cid = request.path_params["channel_id"]
    doc = load_channels_doc()
    if request.method == "PATCH":
        patch = await request.json()
        for ch in doc["channels"]:
            if ch["id"] == cid:
                for k in ("name", "description", "category", "color", "icon", "pinned", "unread", "archived"):
                    if k in patch:
                        ch[k] = slugify(str(patch[k]), ch["name"]) if k == "name" else patch[k]
                save_channels_doc(doc)
                write_agents_and_index()
                return JSONResponse({"channel": ch, "channelsDoc": doc, "stats": build_heatmap_and_stats()})
        return JSONResponse({"error": "Not found"}, status_code=404)
    if request.method == "DELETE":
        purge = request.query_params.get("purge") == "1"
        deleted_ids: List[str] = []
        if purge:
            for m in list_memos(channel=cid):
                p = _find_memo_file(m["id"])
                if p and p.is_file():
                    p.unlink()
                    deleted_ids.append(m["id"])
            hub = CHANNELS_DIR / f"{Path(cid).name}.md"
            if hub.is_file():
                hub.unlink()
        doc["channels"] = [c for c in doc["channels"] if c["id"] != cid]
        save_channels_doc(doc)
        write_agents_and_index()
        return JSONResponse({"channelsDoc": doc, "deletedMemoIds": deleted_ids, "stats": build_heatmap_and_stats()})
    return JSONResponse({"error": "Method not allowed"}, status_code=405)


async def api_channel_fork(request: Request):
    cid = request.path_params["channel_id"]
    doc = load_channels_doc()
    src = next((c for c in doc["channels"] if c["id"] == cid), None)
    if not src:
        return JSONResponse({"error": "Channel not found"}, status_code=404)
    try:
        body = await request.json()
    except Exception:
        body = {}
    desired = str(body.get("name") or f"{src['name']}-fork").strip()
    base = slugify(desired, f"{cid}-fork")
    existing = {c["id"] for c in doc["channels"]}
    new_id = base
    n = 2
    while new_id in existing:
        new_id = f"{base}-{n}"
        n += 1
    new_ch = {
        "id": new_id,
        "category": body.get("category") or src.get("category") or "daily",
        "name": new_id if body.get("name") else f"{src['name']}-fork" if new_id == f"{base}" else new_id,
        "icon": src.get("icon") or "hash",
        "description": src.get("description") or f"Forked from #{src['name']}",
        "color": src.get("color") or "#e5a94c",
        "pinned": False,
        "archived": False,
        "unread": False,
    }
    if desired:
        new_ch["name"] = slugify(desired, new_id)
    doc["channels"].append(new_ch)
    save_channels_doc(doc)

    # Copy all memos from source channel into the forked channel
    src_memos = list_memos(channel=cid)
    created_memos = []
    for m in src_memos:
        cloned = create_memo({
            "channel": new_id,
            "body": m["body"],
            "created": m["created"],
            "pinned": m["pinned"],
            "kind": m["kind"],
            "language": m.get("language"),
            "audio": m.get("audio"),
            "canvasRef": m.get("canvasRef"),
            "attachments": m.get("attachments") or [],
            "tags": m.get("tags") or [],
        })
        created_memos.append(cloned)
    write_agents_and_index()
    sync_channel_hubs(doc)
    return JSONResponse({
        "channel": new_ch,
        "channelsDoc": doc,
        "memos": created_memos,
        "stats": build_heatmap_and_stats(),
    }, status_code=201)


async def api_channel_clear(request: Request):
    cid = request.path_params["channel_id"]
    deleted = []
    for m in list_memos(channel=cid):
        p = _find_memo_file(m["id"])
        if p and p.is_file():
            p.unlink()
            deleted.append(m["id"])
    write_agents_and_index()
    sync_channel_hubs()
    return JSONResponse({"deletedMemoIds": deleted, "stats": build_heatmap_and_stats()})


async def api_channel_export(request: Request):
    cid = request.path_params["channel_id"]
    doc = load_channels_doc()
    ch = next((c for c in doc["channels"] if c["id"] == cid), None)
    if not ch:
        return JSONResponse({"error": "Channel not found"}, status_code=404)
    ch_memos = list_memos(channel=cid)
    lines = [
        f"# #{ch['name']}",
        "",
        ch.get("description") or "",
        "",
        f"_Exported from Verriera Notes · {now_iso()} · {len(ch_memos)} entries_",
        "",
        "---",
        "",
    ]
    for m in ch_memos:
        lines.append(f"### [{m['created']}] (`{m['id']}`)")
        lines.append(m["body"])
        lines.append("")
    return JSONResponse({"channel": ch, "filename": f"{ch['id']}.md", "markdown": "\n".join(lines)})


async def api_category_detail(request: Request):
    cat_id = request.path_params["category_id"]
    doc = load_channels_doc()
    if request.method == "PATCH":
        patch = await request.json()
        for c in doc["categories"]:
            if c["id"] == cat_id:
                if "name" in patch and str(patch["name"]).strip():
                    c["name"] = str(patch["name"]).strip()
                if "color" in patch:
                    c["color"] = patch["color"]
                save_channels_doc(doc)
                write_agents_and_index()
                return JSONResponse({"category": c, "channelsDoc": doc})
        return JSONResponse({"error": "Category not found"}, status_code=404)
    if request.method == "DELETE":
        if len(doc["categories"]) <= 1:
            return JSONResponse({"error": "Keep at least one category"}, status_code=400)
        fallback = next(c["id"] for c in doc["categories"] if c["id"] != cat_id)
        for ch in doc["channels"]:
            if ch.get("category") == cat_id:
                ch["category"] = fallback
        doc["categories"] = [c for c in doc["categories"] if c["id"] != cat_id]
        save_channels_doc(doc)
        write_agents_and_index()
        return JSONResponse({"channelsDoc": doc})
    return JSONResponse({"error": "Method not allowed"}, status_code=405)


async def api_memos(request: Request):
    if request.method == "GET":
        qp = request.query_params
        items = list_memos(
            channel=qp.get("channel"),
            date_filter=qp.get("date"),
            tag=qp.get("tag"),
            query=qp.get("q"),
            pinned_only=qp.get("pinned") == "true",
        )
        return JSONResponse({"memos": items, "stats": build_heatmap_and_stats()})
    try:
        payload = await request.json()
        memo = create_memo(payload)
        return JSONResponse({"memo": memo, "stats": build_heatmap_and_stats()}, status_code=201)
    except ValueError as exc:
        return JSONResponse({"error": str(exc)}, status_code=400)


async def api_memo_detail(request: Request):
    mid = request.path_params["memo_id"]
    if request.method == "PATCH":
        try:
            patch = await request.json()
            memo = update_memo(mid, patch)
            return JSONResponse({"memo": memo, "stats": build_heatmap_and_stats()})
        except FileNotFoundError:
            return JSONResponse({"error": "Memo not found"}, status_code=404)
    if request.method == "DELETE":
        ok = delete_memo(mid)
        if not ok:
            return JSONResponse({"error": "Memo not found"}, status_code=404)
        return JSONResponse({"ok": True, "stats": build_heatmap_and_stats()})
    return JSONResponse({"error": "Method not allowed"}, status_code=405)


async def api_notes(request: Request):
    if request.method == "GET":
        return JSONResponse({"notes": list_notes()})
    payload = await request.json()
    note = save_note(new_id(NOTES_DIR, payload.get("id") or payload.get("title") or "untitled-note"), payload)
    return JSONResponse({"note": note, "stats": build_heatmap_and_stats()}, status_code=201)


async def api_note_detail(request: Request):
    nid = request.path_params["note_id"]
    if request.method == "GET":
        p = safe_child(NOTES_DIR, f"{Path(nid).name}.md")
        if not p.is_file():
            return JSONResponse({"error": "Not found"}, status_code=404)
        return JSONResponse({"note": _parse_note_file(p)})
    if request.method in ("PUT", "PATCH"):
        payload = await request.json()
        if nid != slugify(nid) or not (NOTES_DIR / f"{nid}.md").is_file():
            return JSONResponse({"error": "note not found"}, status_code=404)
        note = save_note(nid, payload)
        return JSONResponse({"note": note, "stats": build_heatmap_and_stats()})
    if request.method == "DELETE":
        ok = delete_note(nid)
        return JSONResponse({"ok": ok, "stats": build_heatmap_and_stats()}, status_code=200 if ok else 404)
    return JSONResponse({"error": "Method not allowed"}, status_code=405)


async def api_daily(request: Request):
    day = request.path_params["day"]
    try:
        if request.method == "GET":
            return JSONResponse(get_daily_note(day))
        payload = await request.json()
        saved = save_daily_note(day, payload)
        saved["stats"] = build_heatmap_and_stats()
        return JSONResponse(saved)
    except ValueError as exc:
        return JSONResponse({"error": str(exc)}, status_code=400)


async def api_canvases(request: Request):
    if request.method == "GET":
        return JSONResponse({"canvases": list_canvases()})
    payload = await request.json()
    doc = save_canvas(new_id(CANVASES_DIR, payload.get("id") or payload.get("title") or "untitled-canvas"), payload)
    return JSONResponse({"canvas": doc, "list": list_canvases(), "stats": build_heatmap_and_stats()}, status_code=201)


async def api_canvas_detail(request: Request):
    cid = request.path_params["canvas_id"]
    if request.method == "GET":
        try:
            return JSONResponse({"canvas": get_canvas(cid)})
        except FileNotFoundError:
            return JSONResponse({"error": "Canvas not found"}, status_code=404)
    if request.method in ("PUT", "PATCH"):
        payload = await request.json()
        if cid != slugify(cid) or not (CANVASES_DIR / f"{cid}.canvas.json").is_file():
            return JSONResponse({"error": "canvas not found"}, status_code=404)
        doc = save_canvas(cid, payload)
        return JSONResponse({"canvas": doc, "list": list_canvases(), "stats": build_heatmap_and_stats()})
    if request.method == "DELETE":
        ok = delete_canvas(cid)
        return JSONResponse({"ok": ok, "list": list_canvases(), "stats": build_heatmap_and_stats()}, status_code=200 if ok else 404)
    return JSONResponse({"error": "Method not allowed"}, status_code=405)


async def api_graph(request: Request):
    return JSONResponse(build_graph())


async def api_search(request: Request):
    return JSONResponse(search_all(request.query_params.get("q", "")))


async def api_upload(request: Request):
    form = await request.form()
    file = form.get("file")
    if file is None:
        return JSONResponse({"error": "No file uploaded"}, status_code=400)
    data = await file.read(MAX_UPLOAD_BYTES + 1)
    if not data or len(data) > MAX_UPLOAD_BYTES:
        return JSONResponse({"error": "File empty or larger than 25 MB"}, status_code=400)
    orig = Path(getattr(file, "filename", "upload.bin") or "upload.bin").name
    ext = Path(orig).suffix.lower() or mimetypes.guess_extension(getattr(file, "content_type", "") or "") or ".bin"
    if ext not in (".png", ".jpg", ".jpeg", ".webp", ".gif", ".svg", ".webm", ".wav", ".mp3", ".m4a", ".ogg", ".mp4", ".pdf", ".txt", ".md"):
        ext = ".bin"
    safe_stem = slugify(Path(orig).stem, "asset")[:40]
    fname = f"{datetime.now().strftime('%Y%m%d_%H%M%S')}_{secrets.token_hex(3)}_{safe_stem}{ext}"
    ATTACHMENTS_DIR.mkdir(parents=True, exist_ok=True)
    dest = safe_child(ATTACHMENTS_DIR, fname)
    dest.write_bytes(data)
    return JSONResponse({
        "name": orig,
        "filename": fname,
        "url": f"/api/attachments/{fname}",
        "mime": getattr(file, "content_type", "") or mimetypes.guess_type(fname)[0] or "application/octet-stream",
        "size": len(data),
    })


async def api_attachment(request: Request):
    fname = Path(request.path_params["filename"]).name
    p = safe_child(ATTACHMENTS_DIR, fname)
    if not p.is_file():
        return JSONResponse({"error": "Not found"}, status_code=404)
    inline = p.suffix.lower() in {".png", ".jpeg", ".jpg", ".gif", ".webp", ".mp3", ".wav", ".m4a", ".webm", ".ogg", ".mp4"}
    return FileResponse(p, filename=None if inline else fname, headers={
        "Content-Security-Policy": "default-src 'none'; sandbox",
        "X-Content-Type-Options": "nosniff",
    })


async def api_hardware(request: Request):
    return JSONResponse(detect_hardware(force=request.query_params.get("refresh") == "1"))


async def api_cloud_whisper_config(request: Request):
    if request.method == "GET":
        return JSONResponse(public_cloud_status())
    if request.method == "DELETE":
        if CLOUD_KEY_FILE.is_file():
            CLOUD_KEY_FILE.unlink()
        return JSONResponse(public_cloud_status())
    body = await request.json()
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
        if file is None:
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
    return JSONResponse(whisper_service.status())


async def api_whisper_warm(request: Request):
    try:
        body = await request.json()
    except Exception:
        body = {}
    whisper_service.warm(body.get("model"))
    return JSONResponse({"ok": True, "status": whisper_service.status()})


async def api_whisper_transcribe(request: Request):
    ctype = request.headers.get("content-type", "")
    save_clip = request.query_params.get("save", "1") != "0"
    lang = request.query_params.get("language") or "auto"
    model_name = request.query_params.get("model") or None
    mixed = request.query_params.get("mixed", "1") != "0"
    ext = ".webm"
    audio_bytes = b""

    if "multipart/form-data" in ctype:
        form = await request.form()
        file = form.get("file") or form.get("audio")
        if file is None:
            return JSONResponse({"error": "Missing audio file"}, status_code=400)
        audio_bytes = await file.read(MAX_AUDIO_BYTES + 1)
        lang = str(form.get("language") or lang)
        model_name = str(form.get("model") or model_name or "") or None
        mixed = str(form.get("mixed", "1")) not in ("0", "false", "False")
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

    try:
        result = await asyncio.to_thread(whisper_service.transcribe, audio_bytes, lang, model_name, mixed)
    except RuntimeError as exc:
        return JSONResponse({"error": str(exc)}, status_code=500)

    if save_clip and result.get("text"):
        ATTACHMENTS_DIR.mkdir(parents=True, exist_ok=True)
        fname = f"voice_{datetime.now().strftime('%Y%m%d_%H%M%S')}_{secrets.token_hex(3)}{ext if ext in ('.webm','.wav','.mp3','.m4a','.ogg','.mp4') else '.webm'}"
        (ATTACHMENTS_DIR / fname).write_bytes(audio_bytes)
        result["audioUrl"] = f"/api/attachments/{fname}"
        result["audioFilename"] = fname
    return JSONResponse(result)


async def api_llm_bundle(request: Request):
    """Returns a concise, structured Markdown snapshot of the whole vault for pasting into any LLM."""
    write_agents_and_index()
    parts = [
        (VAULT_DIR / "AGENTS.md").read_text(encoding="utf-8"),
        "\n---\n",
        (VAULT_DIR / "INDEX.md").read_text(encoding="utf-8"),
    ]
    canvases = list_canvases()
    if canvases:
        parts.append("\n---\n# Visual Canvas Outlines\n")
        for c in canvases[:8]:
            md = CANVASES_DIR / f"{c['id']}.md"
            if md.is_file():
                parts.append("\n" + md.read_text(encoding="utf-8"))
    recent = list_memos()[-25:][::-1]
    if recent:
        parts.append("\n---\n# Latest 25 Entries\n")
        for m in recent:
            parts.append(f"\n### [{m['created']}] #{m['channel']} (`{m['id']}`)\n{m['body']}\n")
            if m.get("highlights"):
                parts.append("**Resonance Highlights:**")
                for h in m["highlights"]:
                    ts = f" ({h['timestamp']})" if h.get("timestamp") else ""
                    note = f" — *{h['note']}*" if h.get("note") else ""
                    parts.append(f"> {h.get('quote', '')}{ts}{note}")
                parts.append("")
    return JSONResponse({"vaultPath": str(VAULT_DIR) if _is_loopback(request) else "", "markdown": "\n".join(parts)})


async def api_screenpen_ink(request: Request):
    """Persist permanent Screen Pen overlay ink inside vault/screenpen.json."""
    if request.method == "GET":
        if SCREENPEN_INK_FILE.is_file():
            try:
                data = json.loads(SCREENPEN_INK_FILE.read_text(encoding="utf-8"))
                if isinstance(data, dict):
                    return JSONResponse({
                        "permanent": bool(data.get("permanent", True)),
                        "strokes": data.get("strokes") if isinstance(data.get("strokes"), list) else [],
                    })
            except (OSError, ValueError):
                pass
        return JSONResponse({"permanent": True, "strokes": []})
    payload = await request.json()
    permanent = bool(payload.get("permanent", True))
    strokes = payload.get("strokes") if isinstance(payload.get("strokes"), list) else []
    SCREENPEN_INK_FILE.parent.mkdir(parents=True, exist_ok=True)
    doc = {"permanent": permanent, "updated": now_iso(), "strokes": strokes}
    write_text_atomic(SCREENPEN_INK_FILE, json.dumps(doc, ensure_ascii=False))
    return JSONResponse({"ok": True, "permanent": permanent, "count": len(strokes)})


# ---------------------------------------------------------------------------
# Rich Link Previews & Lightweight YouTube Transcript Fetcher (zero extra deps)
# ---------------------------------------------------------------------------

def _is_public_url(url: str) -> bool:
    import ipaddress
    import socket
    parsed = urllib.parse.urlparse(url)
    if parsed.scheme not in ("http", "https") or not parsed.hostname:
        return False
    host = parsed.hostname.lower()
    if host in ("localhost", "127.0.0.1", "::1") or host.endswith(".local"):
        return False
    try:
        infos = socket.getaddrinfo(host, None)
        for info in infos:
            ip = ipaddress.ip_address(info[4][0])
            if not ip.is_global or ip.is_multicast or ip.is_reserved:
                return False
    except Exception:
        return False
    return True


def _http_get_text(url: str, timeout: float = 6.0, max_bytes: int = 1_500_000, accept: str = "*/*") -> str:
    import urllib.request
    class PublicRedirect(urllib.request.HTTPRedirectHandler):
        def redirect_request(self, req, fp, code, msg, headers, newurl):
            if not _is_public_url(newurl):
                raise ValueError("Redirect to non-public URL blocked.")
            return super().redirect_request(req, fp, code, msg, headers, newurl)

    if not _is_public_url(url):
        raise ValueError("Only public http/https URLs are supported.")
    req = urllib.request.Request(
        url,
        headers={
            "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36",
            "Accept": accept,
            "Accept-Language": "en-US,en;q=0.9,bg;q=0.8",
        },
    )
    with urllib.request.build_opener(PublicRedirect).open(req, timeout=timeout) as resp:
        final_url = resp.geturl()
        if not _is_public_url(final_url):
            raise ValueError("Redirect to non-public URL blocked.")
        raw = resp.read(max_bytes)
        charset = resp.headers.get_content_charset() or "utf-8"
        return raw.decode(charset, errors="replace")


def extract_youtube_id(url: str) -> Optional[str]:
    p = urllib.parse.urlparse(url)
    host = (p.hostname or "").lower()
    if "youtu.be" in host:
        vid = p.path.strip("/").split("/")[0]
        return vid if re.match(r"^[A-Za-z0-9_-]{11}$", vid) else None
    if "youtube.com" in host or "youtube-nocookie.com" in host:
        qs = urllib.parse.parse_qs(p.query)
        if "v" in qs and re.match(r"^[A-Za-z0-9_-]{11}$", qs["v"][0]):
            return qs["v"][0]
        m = re.search(r"/(?:shorts|embed|live)/([A-Za-z0-9_-]{11})", p.path)
        if m:
            return m.group(1)
    return None


def _strip_html(raw: str) -> str:
    import html as _html
    txt = re.sub(r"<br\s*/?>", "\n", raw or "", flags=re.I)
    txt = re.sub(r"<[^>]+>", "", txt)
    return re.sub(r"[ \t]+", " ", _html.unescape(txt)).strip()


def fetch_link_preview(url: str) -> Dict[str, Any]:
    import hashlib
    import html as _html
    if not _is_public_url(url):
        raise ValueError("Invalid or non-public URL")
    PREVIEWS_DIR.mkdir(parents=True, exist_ok=True)
    key = hashlib.sha1(url.encode("utf-8")).hexdigest()
    cache_file = PREVIEWS_DIR / f"{key}.json"
    if cache_file.is_file():
        try:
            cached = json.loads(cache_file.read_text(encoding="utf-8"))
            if isinstance(cached, dict) and cached.get("url") == url:
                return cached
        except (OSError, ValueError):
            pass

    parsed = urllib.parse.urlparse(url)
    host = (parsed.hostname or "").lower().replace("www.", "")
    out: Dict[str, Any] = {
        "url": url,
        "provider": "web",
        "site": host,
        "title": "",
        "description": "",
        "author": "",
        "image": "",
        "videoId": None,
        "fetchedAt": now_iso(),
        "partial": False,
    }

    try:
        yt_id = extract_youtube_id(url)
        if yt_id:
            out["provider"] = "youtube"
            out["site"] = "YouTube"
            out["videoId"] = yt_id
            out["image"] = f"https://i.ytimg.com/vi/{yt_id}/hqdefault.jpg"
            try:
                oembed_url = f"https://www.youtube.com/oembed?url={urllib.parse.quote(url, safe='')}&format=json"
                data = json.loads(_http_get_text(oembed_url, timeout=6.0, accept="application/json"))
                out["title"] = str(data.get("title") or "")
                out["author"] = str(data.get("author_name") or "")
                if data.get("thumbnail_url"):
                    out["image"] = str(data["thumbnail_url"])
            except Exception:
                out["partial"] = True
        elif host in ("x.com", "twitter.com", "mobile.twitter.com", "fxtwitter.com"):
            out["provider"] = "x"
            out["site"] = "X"
            try:
                norm = url.replace("://x.com", "://twitter.com")
                oembed_url = f"https://publish.twitter.com/oembed?omit_script=true&url={urllib.parse.quote(norm, safe='')}"
                data = json.loads(_http_get_text(oembed_url, timeout=6.0, accept="application/json"))
                out["author"] = str(data.get("author_name") or "")
                out["title"] = f"{out['author']} on X" if out["author"] else "Post on X"
                out["description"] = _strip_html(str(data.get("html") or ""))[:420]
            except Exception:
                out["title"] = "Post on X"
                out["partial"] = True
        elif "reddit.com" in host or host == "redd.it":
            out["provider"] = "reddit"
            out["site"] = "Reddit"
            try:
                clean = url.split("?")[0].rstrip("/")
                if not clean.endswith(".json"):
                    clean = clean + ".json"
                raw = _http_get_text(clean, timeout=6.0, accept="application/json")
                data = json.loads(raw)
                post = data[0]["data"]["children"][0]["data"]
                out["title"] = str(post.get("title") or "")
                out["author"] = f"r/{post.get('subreddit', '')} · u/{post.get('author', '')}"
                out["description"] = str(post.get("selftext") or "")[:380].strip()
                thumb = str(post.get("thumbnail") or "")
                preview_imgs = post.get("preview", {}).get("images", [])
                if preview_imgs:
                    src = preview_imgs[0].get("source", {}).get("url") or ""
                    out["image"] = _html.unescape(src)
                elif thumb.startswith("http"):
                    out["image"] = thumb
            except Exception:
                out["title"] = "Reddit post"
                out["partial"] = True
        else:
            page = _http_get_text(url, timeout=6.0, accept="text/html,application/xhtml+xml")

            def meta(prop: str) -> str:
                m = re.search(
                    rf'<meta[^>]+(?:property|name)=["\']{re.escape(prop)}["\'][^>]+content=["\']([^"\']+)["\']',
                    page,
                    flags=re.I,
                )
                if not m:
                    m = re.search(
                        rf'<meta[^>]+content=["\']([^"\']+)["\'][^>]+(?:property|name)=["\']{re.escape(prop)}["\']',
                        page,
                        flags=re.I,
                    )
                return _html.unescape(m.group(1)).strip() if m else ""

            out["title"] = meta("og:title") or meta("twitter:title")
            if not out["title"]:
                tm = re.search(r"<title[^>]*>(.*?)</title>", page, flags=re.I | re.S)
                out["title"] = _strip_html(tm.group(1))[:160] if tm else host
            out["description"] = (meta("og:description") or meta("description") or meta("twitter:description"))[:360]
            out["site"] = meta("og:site_name") or host
            img = meta("og:image") or meta("twitter:image")
            if img:
                out["image"] = urllib.parse.urljoin(url, img)
    except Exception:
        out["partial"] = True
        if not out["title"]:
            out["title"] = host

    try:
        write_text_atomic(cache_file, json.dumps(out, indent=2, ensure_ascii=False))
    except OSError:
        pass
    return out


def _transcript_cache_file(video_id: str) -> Path:
    PREVIEWS_DIR.mkdir(parents=True, exist_ok=True)
    safe_vid = re.sub(r"[^A-Za-z0-9_-]", "", video_id or "")[:20]
    return PREVIEWS_DIR / f"tx_{safe_vid}.json"


def fetch_youtube_transcript(url: str, preferred_lang: str = "auto") -> Dict[str, Any]:
    """Fetch public YouTube caption tracks using stdlib only (no anti-bot bypass)."""
    import html as _html
    import xml.etree.ElementTree as ET

    vid = extract_youtube_id(url)
    if not vid:
        raise ValueError("Not a valid YouTube URL.")

    # Return locally cached transcript first (auto-fetched or pasted by user)
    cache_path = _transcript_cache_file(vid)
    if cache_path.is_file():
        try:
            cached = json.loads(cache_path.read_text(encoding="utf-8"))
            if isinstance(cached, dict) and cached.get("lines"):
                return cached
        except (OSError, ValueError):
            pass

    watch_url = f"https://www.youtube.com/watch?v={vid}"
    page = _http_get_text(watch_url, timeout=8.0, max_bytes=2_500_000, accept="text/html")

    m = re.search(r'"captionTracks"\s*:\s*(\[.*?\])\s*,\s*"audioTracks"', page)
    if not m:
        m = re.search(r'"captionTracks"\s*:\s*(\[.*?\])', page)
    if not m:
        gated = ("consent.youtube.com" in page) or ("LOGIN_REQUIRED" in page) or ("not a bot" in page.lower())
        note = (
            "YouTube requires a browser check / sign-in for automatic captions here. "
            "Open the video, copy its transcript (Show transcript → copy), and paste it below — it saves locally once."
            if gated
            else "No public captions found for this video. You can paste a transcript below anytime."
        )
        return {"videoId": vid, "available": False, "gated": gated, "lines": [], "language": "", "note": note}

    try:
        tracks = json.loads(m.group(1))
    except ValueError:
        return {"videoId": vid, "available": False, "lines": [], "language": "", "note": "Could not parse caption tracks."}
    if not tracks:
        return {"videoId": vid, "available": False, "lines": [], "language": "", "note": "Captions are disabled for this video."}

    def score_track(tr: Dict[str, Any]) -> int:
        lc = str(tr.get("languageCode") or "").lower()
        kind = str(tr.get("kind") or "")
        s = 0
        if preferred_lang in ("en", "bg") and lc.startswith(preferred_lang):
            s += 100
        elif lc.startswith("en"):
            s += 60
        elif lc.startswith("bg"):
            s += 55
        if kind != "asr":
            s += 10  # Prefer human-edited captions over auto-generated when both exist
        return s

    chosen = max(tracks, key=score_track)
    cap_url = str(chosen.get("baseUrl") or "")
    if not cap_url:
        return {"videoId": vid, "available": False, "lines": [], "language": "", "note": "Caption URL missing."}

    # Request clean JSON3 (supports srv1/srv3 XML fallback as well)
    if "fmt=" in cap_url:
        cap_url = re.sub(r"fmt=[^&]+", "fmt=srv1", cap_url)
    raw_text = _http_get_text(cap_url, timeout=8.0, max_bytes=2_000_000, accept="text/xml,application/json,*/*")

    lines: List[Dict[str, Any]] = []
    if raw_text.lstrip().startswith("{"):
        try:
            payload = json.loads(raw_text)
            for ev in payload.get("events", []):
                segs = ev.get("segs") or []
                txt = "".join(str(s.get("utf8") or "") for s in segs).replace("\n", " ").strip()
                if not txt:
                    continue
                start = float(ev.get("tStartMs") or 0.0) / 1000.0
                mins = int(start // 60)
                secs = int(start % 60)
                hrs = mins // 60
                ts = f"{hrs}:{mins % 60:02d}:{secs:02d}" if hrs else f"{mins:02d}:{secs:02d}"
                lines.append({"start": round(start, 1), "timestamp": ts, "text": txt})
        except Exception:
            pass
    else:
        try:
            root = ET.fromstring(raw_text)
            for node in root.findall(".//text"):
                start = float(node.attrib.get("start") or 0.0)
                txt = _html.unescape("".join(node.itertext())).replace("\n", " ").strip()
                if not txt:
                    continue
                mins = int(start // 60)
                secs = int(start % 60)
                hrs = mins // 60
                ts = f"{hrs}:{mins % 60:02d}:{secs:02d}" if hrs else f"{mins:02d}:{secs:02d}"
                lines.append({"start": round(start, 1), "timestamp": ts, "text": txt})
            if not lines:
                for node in root.findall(".//p"):
                    t_ms = node.attrib.get("t")
                    if t_ms is None:
                        continue
                    start = float(t_ms) / 1000.0
                    txt = _html.unescape("".join(node.itertext())).replace("\n", " ").strip()
                    if not txt:
                        continue
                    mins = int(start // 60)
                    secs = int(start % 60)
                    hrs = mins // 60
                    ts = f"{hrs}:{mins % 60:02d}:{secs:02d}" if hrs else f"{mins:02d}:{secs:02d}"
                    lines.append({"start": round(start, 1), "timestamp": ts, "text": txt})
        except Exception:
            pass
    if not lines:
        return {"videoId": vid, "available": False, "lines": [], "language": "", "note": "Captions could not be loaded automatically — paste the transcript below to underline lines."}

    # Merge tiny 1–2s chunks into comfortable readable ~8s phrases for effortless underlining
    merged: List[Dict[str, Any]] = []
    buf: Dict[str, Any] = {}
    for ln in lines:
        if not buf:
            buf = dict(ln)
        elif ln["start"] - buf["start"] < 9.0 and len(buf["text"]) + len(ln["text"]) < 190:
            buf["text"] = f"{buf['text']} {ln['text']}"
        else:
            merged.append(buf)
            buf = dict(ln)
    if buf:
        merged.append(buf)

    langs = [str(t.get("languageCode") or "") for t in tracks if t.get("languageCode")]
    result = {
        "videoId": vid,
        "available": bool(merged),
        "language": str(chosen.get("languageCode") or ""),
        "languages": list(dict.fromkeys(langs)),
        "lines": merged[:450],
        "note": "" if merged else "Captions were empty.",
    }
    if merged:
        try:
            write_text_atomic(cache_path, json.dumps(result, ensure_ascii=False))
        except OSError:
            pass
    return result


async def api_youtube_transcript_save(request: Request):
    """Save a user-pasted transcript locally under vault/previews/tx_<videoId>.json."""
    body = await request.json()
    url = str(body.get("url") or "").strip()
    vid = extract_youtube_id(url) or re.sub(r"[^A-Za-z0-9_-]", "", str(body.get("videoId") or ""))
    if not vid:
        return JSONResponse({"error": "Missing valid YouTube video id or URL"}, status_code=400)
    lines = body.get("lines") if isinstance(body.get("lines"), list) else []
    if not lines:
        return JSONResponse({"error": "No transcript lines provided"}, status_code=400)
    doc = {
        "videoId": vid,
        "available": True,
        "language": str(body.get("language") or "saved"),
        "lines": lines[:2000],
        "source": "pasted",
        "savedAt": now_iso(),
        "note": "",
    }
    write_text_atomic(_transcript_cache_file(vid), json.dumps(doc, ensure_ascii=False))
    return JSONResponse(doc)


async def api_link_preview(request: Request):
    if load_settings().get("richLinkPreviews") is not True:
        return JSONResponse({"error": "Link previews are off."}, status_code=403)
    url = request.query_params.get("url", "").strip()
    if not url:
        return JSONResponse({"error": "Missing url parameter"}, status_code=400)
    try:
        data = await asyncio.to_thread(fetch_link_preview, url)
        return JSONResponse(data)
    except ValueError as exc:
        return JSONResponse({"error": str(exc)}, status_code=400)
    except Exception as exc:
        return JSONResponse({"error": str(exc)}, status_code=500)


async def api_youtube_transcript(request: Request):
    url = request.query_params.get("url", "").strip()
    lang = request.query_params.get("lang", "auto").strip()
    if not url:
        return JSONResponse({"error": "Missing url parameter"}, status_code=400)
    try:
        data = await asyncio.to_thread(fetch_youtube_transcript, url, lang)
        return JSONResponse(data)
    except ValueError as exc:
        return JSONResponse({"error": str(exc)}, status_code=400)
    except Exception as exc:
        return JSONResponse({"videoId": extract_youtube_id(url), "available": False, "lines": [], "language": "", "note": f"Could not load captions ({type(exc).__name__})."})


async def api_share_export(request: Request):
    """Export selected rooms, entries, notes, canvases, and daily notes into one portable .verriera-notes.json pack."""
    import base64

    body = await request.json()
    title = str(body.get("title") or "Verriera Notes Share Pack").strip()
    channel_ids = set(body.get("channels") or [])
    memo_ids = set(body.get("memos") or [])
    note_ids = set(body.get("notes") or [])
    canvas_ids = set(body.get("canvases") or [])
    daily_dates = list(dict.fromkeys(body.get("dailies") or []))
    include_all = bool(body.get("all"))
    include_attachments = bool(body.get("includeAttachments", True))

    ch_doc = load_channels_doc()
    all_memos = list_memos()
    all_notes = list_notes()
    all_canvases = list_canvases()

    if include_all:
        sel_channels = ch_doc.get("channels", [])
        sel_memos = all_memos
        sel_notes = all_notes
        sel_canvases_meta = all_canvases
        if DAILY_DIR.is_dir():
            daily_dates = sorted([p.stem for p in DAILY_DIR.glob("*.md") if re.match(r"^\d{4}-\d{2}-\d{2}$", p.stem)])
    else:
        sel_channels = [c for c in ch_doc.get("channels", []) if c["id"] in channel_ids]
        sel_memos = [m for m in all_memos if m["id"] in memo_ids or m["channel"] in channel_ids]
        sel_notes = [n for n in all_notes if n["id"] in note_ids]
        sel_canvases_meta = [c for c in all_canvases if c["id"] in canvas_ids]

    # Collect categories needed by exported channels
    needed_cats = {c.get("category") for c in sel_channels if c.get("category")}
    sel_cats = [cat for cat in ch_doc.get("categories", []) if cat["id"] in needed_cats]

    sel_canvases = []
    for cm in sel_canvases_meta:
        try:
            sel_canvases.append(get_canvas(cm["id"]))
        except FileNotFoundError:
            continue

    sel_dailies = []
    for d in daily_dates:
        if re.match(r"^\d{4}-\d{2}-\d{2}$", str(d)):
            p = DAILY_DIR / f"{d}.md"
            if p.is_file():
                meta, txt = parse_frontmatter(p.read_text(encoding="utf-8"))
                sel_dailies.append({
                    "date": d,
                    "focus": str(meta.get("focus") or ""),
                    "mood": str(meta.get("mood") or ""),
                    "body": txt,
                })
            # Also include memos from that date if specifically exporting that daily note without all rooms
            if not include_all and d in (body.get("dailyWithMemos") or []):
                existing_mids = {m["id"] for m in sel_memos}
                for m in all_memos:
                    if m["date"] == d and m["id"] not in existing_mids:
                        sel_memos.append(m)

    # Embed referenced attachments (capped at 4 MB per file, 14 MB total for easy sharing)
    embedded_assets: Dict[str, Dict[str, str]] = {}
    if include_attachments:
        total_bytes = 0
        wanted_files = set()
        for m in sel_memos:
            for att in m.get("attachments") or []:
                fn = Path(str(att.get("filename") or "")).name
                if fn:
                    wanted_files.add(fn)
            if m.get("audio") and "/api/attachments/" in str(m["audio"]):
                wanted_files.add(Path(str(m["audio"]).split("/api/attachments/")[-1]).name)
        for fn in sorted(wanted_files):
            try:
                fp = safe_child(ATTACHMENTS_DIR, fn)
                if not fp.is_file():
                    continue
                size = fp.stat().st_size
                if size > 4_000_000 or total_bytes + size > 14_000_000:
                    continue
                mime = mimetypes.guess_type(fn)[0] or "application/octet-stream"
                embedded_assets[fn] = {
                    "mime": mime,
                    "dataB64": base64.b64encode(fp.read_bytes()).decode("ascii"),
                }
                total_bytes += size
            except Exception:
                continue

    pack = {
        "format": "verriera-notes-share",
        "version": 1,
        "title": title,
        "exportedAt": now_iso(),
        "includes": {
            "categories": sel_cats,
            "channels": sel_channels,
            "memos": sel_memos,
            "notes": sel_notes,
            "canvases": sel_canvases,
            "dailies": sel_dailies,
        },
        "attachments": embedded_assets,
    }
    fname = f"{slugify(title, 'verriera-notes-pack')}.verriera-notes.json"
    omitted = len(wanted_files) - len(embedded_assets) if include_attachments else 0
    return JSONResponse({"filename": fname, "pack": pack, "omitted": omitted})


async def api_share_import(request: Request):
    """Safely merge a .verriera-notes.json share pack into this vault without overwriting existing user data."""
    import base64

    body = await request.json()
    if not isinstance(body, dict):
        return JSONResponse({"error": "Invalid share pack"}, status_code=400)
    pack = body.get("pack") if isinstance(body.get("pack"), dict) else body
    if pack.get("format") not in ("verriera-notes-share", "atrium-share") or not isinstance(pack.get("includes"), dict):
        return JSONResponse({"error": "Invalid Verriera Notes share file (expected .verriera-notes.json)."}, status_code=400)

    inc = pack["includes"]
    for key in ("categories", "channels", "memos", "notes", "canvases", "dailies"):
        items = inc.get(key, [])
        if not isinstance(items, list) or not all(isinstance(item, dict) for item in items):
            return JSONResponse({"error": f"Invalid {key} in share pack"}, status_code=400)
    for m in inc.get("memos", []):
        if not isinstance(m.get("created", ""), str) or any(
            not isinstance(m[k], list) or not all(isinstance(v, kind) for v in m[k])
            for k, kind in (("attachments", dict), ("highlights", dict), ("tags", str)) if k in m
        ):
            return JSONResponse({"error": "Invalid entry in share pack"}, status_code=400)
        for url in [m.get("audio"), *(a.get("url") for a in m.get("attachments", []))]:
            if url and not re.fullmatch(r"/api/attachments/[\w.-]+", str(url)):
                return JSONResponse({"error": "Invalid attachment URL"}, status_code=400)
    for cv in inc.get("canvases", []):
        nodes = cv.get("nodes", [])
        if not isinstance(nodes, list) or not all(isinstance(n, dict) for n in nodes):
            return JSONResponse({"error": "Invalid canvas in share pack"}, status_code=400)
    assets = pack.get("attachments") if isinstance(pack.get("attachments"), dict) else {}

    counts = {"channels": 0, "memos": 0, "notes": 0, "canvases": 0, "dailies": 0, "attachments": 0, "skipped": 0}

    # 1. Attachments (capped per file, count, and total decoded size)
    ATTACHMENTS_DIR.mkdir(parents=True, exist_ok=True)
    imported_asset_bytes = 0
    for raw_name, meta in list(assets.items())[:MAX_IMPORT_ASSETS]:
        if not isinstance(meta, dict) or not meta.get("dataB64"):
            continue
        safe_name = Path(str(raw_name)).name
        if safe_name != raw_name or ":" in safe_name or Path(safe_name).is_reserved():
            continue
        ext = Path(safe_name).suffix.lower()
        if ext not in (".png", ".jpg", ".jpeg", ".webp", ".gif", ".svg", ".webm", ".wav", ".mp3", ".m4a", ".ogg", ".mp4", ".pdf", ".txt", ".md"):
            continue
        try:
            dest = safe_child(ATTACHMENTS_DIR, safe_name)
            if not dest.is_file():
                b64_str = str(meta["dataB64"])
                if len(b64_str) > 8_100_000:
                    continue
                raw = base64.b64decode(b64_str, validate=True)
                if len(raw) <= 6_000_000 and imported_asset_bytes + len(raw) <= MAX_IMPORT_TOTAL_BYTES:
                    dest.write_bytes(raw)
                    imported_asset_bytes += len(raw)
                    counts["attachments"] += 1
        except Exception:
            continue

    # 2. Categories & Channels (create missing, preserve existing!)
    ch_doc = load_channels_doc()
    existing_cats = {c["id"] for c in ch_doc.get("categories", [])}
    for cat in inc.get("categories") or []:
        if not isinstance(cat, dict) or not cat.get("id"):
            continue
        cid = slugify(str(cat["id"]), "shared")
        if cid not in existing_cats:
            ch_doc["categories"].append({
                "id": cid,
                "name": str(cat.get("name") or cid),
                "color": str(cat.get("color") or "#e5a94c"),
            })
            existing_cats.add(cid)

    existing_chs = {c["id"] for c in ch_doc.get("channels", [])}
    fallback_cat = ch_doc["categories"][0]["id"] if ch_doc.get("categories") else "daily"
    for ch in inc.get("channels") or []:
        if not isinstance(ch, dict) or not ch.get("id"):
            continue
        cid = slugify(str(ch["id"]), "shared-room")
        if cid not in existing_chs:
            cat_id = slugify(str(ch.get("category") or fallback_cat), fallback_cat)
            if cat_id not in existing_cats:
                cat_id = fallback_cat
            ch_doc["channels"].append({
                "id": cid,
                "category": cat_id,
                "name": slugify(str(ch.get("name") or cid), cid),
                "icon": str(ch.get("icon") or "hash"),
                "description": str(ch.get("description") or ""),
                "color": str(ch.get("color") or "#e5a94c"),
                "pinned": False,
                "archived": False,
                "unread": True,
            })
            existing_chs.add(cid)
            counts["channels"] += 1
    save_channels_doc(ch_doc)

    # 3. Entries / Memos (skip exact duplicate IDs so re-importing is idempotent!)
    existing_memo_ids = {m["id"] for m in list_memos()}
    fallback_ch = ch_doc["channels"][0]["id"] if ch_doc.get("channels") else "daily-dump"
    for m in inc.get("memos") or []:
        if not isinstance(m, dict):
            continue
        mid = memo_key(str(m.get("id") or short_id()))
        if mid and mid in existing_memo_ids:
            counts["skipped"] += 1
            continue
        target_ch = slugify(str(m.get("channel") or fallback_ch), fallback_ch)
        if target_ch not in existing_chs:
            ch_doc["channels"].append({
                "id": target_ch,
                "category": fallback_cat,
                "name": target_ch,
                "icon": "hash",
                "description": "Imported room",
                "color": "#38bdf8",
                "unread": True,
            })
            existing_chs.add(target_ch)
            save_channels_doc(ch_doc)
            counts["channels"] += 1
        try:
            create_memo({
                "id": mid or None,
                "channel": target_ch,
                "created": m.get("created") or now_iso(),
                "pinned": bool(m.get("pinned", False)),
                "kind": m.get("kind") or "text",
                "language": m.get("language"),
                "audio": m.get("audio"),
                "canvasRef": m.get("canvasRef"),
                "replyTo": m.get("replyTo"),
                "attachments": m.get("attachments") or [],
                "highlights": m.get("highlights") or [],
                "tags": m.get("tags") or [],
                "body": str(m.get("body") or ""),
            })
            if mid:
                existing_memo_ids.add(mid)
            counts["memos"] += 1
        except ValueError:
            continue

    # 4. Evergreen Notes (rename cleanly on slug collision if body differs)
    existing_notes = {n["id"]: n for n in list_notes()}
    for n in inc.get("notes") or []:
        if not isinstance(n, dict):
            continue
        title = str(n.get("title") or "Shared Note").strip()
        nid = slugify(str(n.get("id") or title), short_id("note"))
        body_txt = str(n.get("body") or "")
        if nid in existing_notes:
            if existing_notes[nid]["body"].strip() == body_txt.strip():
                counts["skipped"] += 1
                continue
            title = f"{title} (Shared)"
        target_ch = str(n.get("channel") or fallback_ch)
        if target_ch not in existing_chs:
            target_ch = fallback_ch
        saved = save_note(new_id(NOTES_DIR, nid), {"title": title, "channel": target_ch, "body": body_txt})
        existing_notes[saved["id"]] = saved
        counts["notes"] += 1

    # 5. Concept Canvases (rename cleanly on collision if content differs)
    existing_cvs = {c["id"] for c in list_canvases()}
    for cv in inc.get("canvases") or []:
        if not isinstance(cv, dict):
            continue
        title = str(cv.get("title") or "Shared Canvas").strip()
        cid = slugify(str(cv.get("id") or title), short_id("canvas"))
        if cid in existing_cvs:
            try:
                old = get_canvas(cid)
                if json.dumps(old.get("nodes", [])) == json.dumps(cv.get("nodes", [])):
                    counts["skipped"] += 1
                    continue
            except Exception:
                pass
            title = f"{title} (Shared)"
        target_ch = str(cv.get("channel") or fallback_ch)
        if target_ch not in existing_chs:
            target_ch = fallback_ch
        cid = new_id(CANVASES_DIR, cid)
        save_canvas(cid, {
            "title": title,
            "channel": target_ch,
            "description": str(cv.get("description") or ""),
            "background": str(cv.get("background") or "dots"),
            "viewport": cv.get("viewport") or {"x": 60, "y": 40, "zoom": 0.9},
            "nodes": cv.get("nodes") if isinstance(cv.get("nodes"), list) else [],
        })
        existing_cvs.add(cid)
        counts["canvases"] += 1

    # 6. Daily Notes (merge safely without erasing existing daily journal text!)
    for d in inc.get("dailies") or []:
        if not isinstance(d, dict):
            continue
        day = str(d.get("date") or "")
        if not re.match(r"^\d{4}-\d{2}-\d{2}$", day):
            continue
        p = DAILY_DIR / f"{day}.md"
        incoming_body = str(d.get("body") or "").strip()
        if p.is_file():
            meta, existing_body = parse_frontmatter(p.read_text(encoding="utf-8"))
            if incoming_body and incoming_body not in existing_body:
                merged_body = f"{existing_body.rstrip()}\n\n---\n\n_Shared note:_\n\n{incoming_body}" if existing_body.strip() else incoming_body
                save_daily_note(day, {
                    "focus": str(meta.get("focus") or d.get("focus") or ""),
                    "mood": str(meta.get("mood") or d.get("mood") or ""),
                    "body": merged_body,
                })
                counts["dailies"] += 1
            else:
                counts["skipped"] += 1
        elif incoming_body or d.get("focus"):
            save_daily_note(day, {
                "focus": str(d.get("focus") or ""),
                "mood": str(d.get("mood") or ""),
                "body": incoming_body,
            })
            counts["dailies"] += 1

    write_agents_and_index()
    sync_channel_hubs()
    return JSONResponse({
        "ok": True,
        "imported": counts,
        "channelsDoc": load_channels_doc(),
        "memos": list_memos(),
        "notes": list_notes(),
        "canvases": list_canvases(),
        "stats": build_heatmap_and_stats(),
    })


def _detect_lan_ip() -> str:
    import socket
    try:
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        s.connect(("8.8.8.8", 80))
        ip = s.getsockname()[0]
        s.close()
        return ip
    except Exception:
        return "127.0.0.1"


LAN_AUTH_FILE = VAULT_DIR / "lan_auth.json"


def _load_lan_auth() -> Dict[str, str]:
    if LAN_AUTH_FILE.is_file():
        try:
            data = json.loads(LAN_AUTH_FILE.read_text(encoding="utf-8"))
            if isinstance(data, dict) and data.get("pin") and data.get("token"):
                return {"pin": str(data["pin"]), "token": str(data["token"])}
        except (OSError, ValueError):
            pass
    return _rotate_lan_auth()


def _rotate_lan_auth() -> Dict[str, str]:
    auth = {
        "pin": f"{secrets.randbelow(900000) + 100000}",
        "token": secrets.token_urlsafe(32),
    }
    LAN_AUTH_FILE.parent.mkdir(parents=True, exist_ok=True)
    write_text_atomic(LAN_AUTH_FILE, json.dumps(auth, indent=2))
    return auth


def _is_loopback(request: Request) -> bool:
    host = (request.client.host if request.client else "") or ""
    return host in ("127.0.0.1", "::1", "localhost") or host == "::ffff:127.0.0.1"


def _lan_cookie_valid(request: Request) -> bool:
    import hmac
    cookie = request.cookies.get("verriera_notes_lan") or ""
    if not cookie or not cookie.isascii():
        return False
    auth = _load_lan_auth()
    return hmac.compare_digest(cookie, auth["token"])


async def api_auth_status(request: Request):
    remote = not _is_loopback(request)
    needs_pair = remote and not _lan_cookie_valid(request)
    return JSONResponse({"remote": remote, "needsPair": needs_pair})


_failed_pairs: Dict[str, List[float]] = {}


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
    resp = JSONResponse({"ok": True})
    resp.set_cookie(
        "verriera_notes_lan",
        auth["token"],
        max_age=60 * 60 * 24 * 30,
        httponly=True,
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
    url = f"http://{ip}:{port}"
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
    url = f"http://{ip}:{port}"
    return JSONResponse({"pin": auth["pin"], "pairUrl": f"{url}/#pair={auth['pin']}"})


_UVICORN_SERVER: Optional[Any] = None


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


async def api_launch_screenpen(request: Request):
    if not SCREENPEN_EXE or not SCREENPEN_EXE.is_file():
        return JSONResponse({"error": "No desktop screen pen path configured (set VERRIERA_NOTES_SCREENPEN)."}, status_code=404)
    try:
        subprocess.Popen([str(SCREENPEN_EXE)], cwd=str(SCREENPEN_EXE.parent))
        return JSONResponse({"ok": True, "path": str(SCREENPEN_EXE)})
    except Exception as exc:
        return JSONResponse({"error": str(exc)}, status_code=500)


async def api_open_vault(request: Request):
    try:
        target = VAULT_DIR
        select_file = None
        try:
            body = await request.json()
            ch_id = body.get("channel") if isinstance(body, dict) else None
            if ch_id:
                hub = safe_child(CHANNELS_DIR, f"{Path(str(ch_id)).name}.md")
                if hub.is_file():
                    select_file = hub
                else:
                    target = CHANNELS_DIR
        except Exception:
            pass
        if os.name == "nt":
            if select_file:
                subprocess.Popen(["explorer.exe", f"/select,{select_file}"])
            else:
                os.startfile(str(target))  # type: ignore[attr-defined]
        elif sys.platform == "darwin":
            subprocess.Popen(["open", "-R", str(select_file)] if select_file else ["open", str(target)])
        elif shutil.which("xdg-open"):
            subprocess.Popen(["xdg-open", str(select_file.parent if select_file else target)])
        return JSONResponse({"ok": True, "path": str(select_file or target)})
    except Exception as exc:
        return JSONResponse({"error": str(exc)}, status_code=500)


async def api_import_obsidian(request: Request):
    """Read-only import of Markdown notes from an external folder into vault/notes/."""
    body = await request.json()
    src_str = str(body.get("path") or "").strip().strip('"')
    if not src_str:
        return JSONResponse({"error": "Provide a folder path"}, status_code=400)
    src = Path(src_str)
    if not src.is_absolute() or src.drive.startswith("\\\\"):
        return JSONResponse({"error": "Choose a local folder using its full path."}, status_code=400)
    if not src.is_dir():
        return JSONResponse({"error": f"Folder not found: {src}"}, status_code=404)
    limit = min(int(body.get("limit") or 40), 100)
    channel = str(body.get("channel") or "ideas")
    imported = []
    for p in src.rglob("*.md"):
        if ".obsidian" in p.parts or ".trash" in p.parts or p.is_symlink() or VAULT_DIR in p.resolve().parents:
            continue
        if len(imported) >= limit:
            break
        try:
            text = p.read_text(encoding="utf-8", errors="ignore")
            meta, clean_body = parse_frontmatter(text)
            title = str(meta.get("title") or p.stem)
            save_note(new_id(NOTES_DIR, f"imp-{slugify(p.stem, 'note')}"), {
                "title": title,
                "channel": channel,
                "kind": "note",
                "body": clean_body,
            })
            imported.append(title)
        except Exception:
            continue
    return JSONResponse({"imported": len(imported), "titles": imported, "stats": build_heatmap_and_stats()})


async def spa_fallback(request: Request):
    req_path = request.url.path.lstrip("/")
    if req_path and DIST_DIR.is_dir():
        candidate = safe_child(DIST_DIR, req_path)
        if candidate.is_file():
            return FileResponse(candidate)
    index = DIST_DIR / "index.html"
    if index.is_file():
        return FileResponse(index)
    return Response("Verriera Notes frontend not built yet. Run `npm run build` in ./app.", status_code=503)


seed_vault_if_empty()
write_agents_and_index()

routes = [
    Route("/api/bootstrap", api_bootstrap, methods=["GET"]),
    Route("/api/settings", api_settings, methods=["GET", "PATCH", "PUT"]),
    Route("/api/channels", api_channels, methods=["GET", "POST", "PUT"]),
    Route("/api/categories", api_category_create, methods=["POST"]),
    Route("/api/categories/{category_id}", api_category_detail, methods=["PATCH", "DELETE"]),
    Route("/api/channels/{channel_id}", api_channel_detail, methods=["PATCH", "DELETE"]),
    Route("/api/channels/{channel_id}/fork", api_channel_fork, methods=["POST"]),
    Route("/api/channels/{channel_id}/clear", api_channel_clear, methods=["POST"]),
    Route("/api/channels/{channel_id}/export", api_channel_export, methods=["GET"]),
    Route("/api/memos", api_memos, methods=["GET", "POST"]),
    Route("/api/memos/{memo_id}", api_memo_detail, methods=["PATCH", "DELETE"]),
    Route("/api/notes", api_notes, methods=["GET", "POST"]),
    Route("/api/notes/{note_id}", api_note_detail, methods=["GET", "PUT", "PATCH", "DELETE"]),
    Route("/api/daily/{day}", api_daily, methods=["GET", "PUT"]),
    Route("/api/canvases", api_canvases, methods=["GET", "POST"]),
    Route("/api/canvases/{canvas_id}", api_canvas_detail, methods=["GET", "PUT", "PATCH", "DELETE"]),
    Route("/api/graph", api_graph, methods=["GET"]),
    Route("/api/search", api_search, methods=["GET"]),
    Route("/api/upload", api_upload, methods=["POST"]),
    Route("/api/attachments/{filename}", api_attachment, methods=["GET"]),
    Route("/api/hardware", api_hardware, methods=["GET"]),
    Route("/api/whisper/status", api_whisper_status, methods=["GET"]),
    Route("/api/whisper/warm", api_whisper_warm, methods=["POST"]),
    Route("/api/whisper/transcribe", api_whisper_transcribe, methods=["POST"]),
    Route("/api/whisper/cloud", api_cloud_whisper_config, methods=["GET", "PUT", "POST", "DELETE"]),
    Route("/api/whisper/cloud/transcribe", api_cloud_whisper_transcribe, methods=["POST"]),
    Route("/api/llm-bundle", api_llm_bundle, methods=["GET"]),
    Route("/api/share/export", api_share_export, methods=["POST"]),
    Route("/api/share/import", api_share_import, methods=["POST"]),
    Route("/api/link-preview", api_link_preview, methods=["GET"]),
    Route("/api/youtube/transcript", api_youtube_transcript, methods=["GET"]),
    Route("/api/youtube/transcript", api_youtube_transcript_save, methods=["POST"]),
    Route("/api/auth/status", api_auth_status, methods=["GET"]),
    Route("/api/auth/pair", api_auth_pair, methods=["POST"]),
    Route("/api/phone/info", api_phone_info, methods=["GET"]),
    Route("/api/phone/regenerate-pin", api_phone_regenerate_pin, methods=["POST"]),
    Route("/api/shutdown", api_shutdown, methods=["POST"]),
    Route("/api/screenpen/ink", api_screenpen_ink, methods=["GET", "PUT"]),
    Route("/api/screenpen/launch", api_launch_screenpen, methods=["POST"]),
    Route("/api/vault/open", api_open_vault, methods=["POST"]),
    Route("/api/vault/import", api_import_obsidian, methods=["POST"]),
    Route("/{path:path}", spa_fallback, methods=["GET"]),
]

from starlette.middleware.base import BaseHTTPMiddleware


class _LanAuthMiddleware(BaseHTTPMiddleware):
    async def dispatch(self, request: Request, call_next):
        path = request.url.path
        local = _is_loopback(request)
        server = request.scope.get("server")
        lan_on = bool(load_settings().get("lanAccess", False))
        hosts = {"localhost", "127.0.0.1", "::1"}
        if server and server[0] not in ("0.0.0.0", "::"):
            hosts.add(server[0])
        elif lan_on:
            hosts.add(_detect_lan_ip())
        try:
            if request.url.hostname not in hosts:
                return JSONResponse({"error": "Invalid host"}, status_code=403)
        except ValueError:
            return JSONResponse({"error": "Invalid host"}, status_code=400)
        if path.startswith("/api/"):
            origin = request.headers.get("origin")
            expected = f"{request.url.scheme}://{request.headers.get('host')}"
            if (origin and origin != expected) or request.headers.get("sec-fetch-site") == "cross-site":
                return JSONResponse({"error": "Use the app on this host"}, status_code=403)
            if not local:
                if not lan_on:
                    return JSONResponse({"error": "Phone access disabled"}, status_code=403)
                if path not in {"/api/auth/status", "/api/auth/pair"} and not _lan_cookie_valid(request):
                    return JSONResponse({"error": "Pairing PIN required", "needsPair": True}, status_code=401)
                if path in {"/api/vault/import", "/api/vault/open", "/api/screenpen/launch",
                            "/api/whisper/cloud", "/api/whisper/cloud/transcribe", "/api/shutdown"} or (
                    path == "/api/settings" and request.method != "GET"
                ):
                    return JSONResponse({"error": "Available only on the host PC"}, status_code=403)
        response = await call_next(request)
        response.headers["Referrer-Policy"] = "no-referrer"
        response.headers["X-Frame-Options"] = "DENY"
        if path.startswith("/api/"):
            response.headers["Cache-Control"] = "no-store"
        elif response.headers.get("content-type", "").startswith("text/html"):
            response.headers["Content-Security-Policy"] = (
                "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https: http:; "
                "media-src 'self' blob:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'"
            )
        return response


class _BodyLimitMiddleware:
    """Reject request bodies over the size limit before any endpoint parses them."""

    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http" or scope["method"] in ("GET", "HEAD", "OPTIONS"):
            await self.app(scope, receive, send)
            return
        limit = MAX_IMPORT_BODY_BYTES if scope["path"] == "/api/share/import" else MAX_REQUEST_BODY_BYTES
        too_large = JSONResponse({"error": "Request is too large."}, status_code=413)
        declared = dict(scope.get("headers") or []).get(b"content-length", b"")
        if declared.isdigit() and int(declared) > limit:
            await too_large(scope, receive, send)
            return
        chunks: List[bytes] = []
        size = 0
        more = True
        while more:
            message = await receive()
            if message["type"] == "http.disconnect":
                return
            chunk = message.get("body", b"")
            size += len(chunk)
            if size > limit:
                await too_large(scope, receive, send)
                return
            chunks.append(chunk)
            more = message.get("more_body", False)
        body = b"".join(chunks)
        replayed = False

        async def replay():
            nonlocal replayed
            if replayed:
                return await receive()
            replayed = True
            return {"type": "http.request", "body": body, "more_body": False}

        await self.app(scope, replay, send)


app = Starlette(routes=routes)
# The last middleware added runs first: host, origin and PIN checks happen before any body is read.
app.add_middleware(_BodyLimitMiddleware)
app.add_middleware(_LanAuthMiddleware)


if __name__ == "__main__":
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
    _UVICORN_SERVER = uvicorn.Server(config)
    _UVICORN_SERVER.run()
