"""Cloud transcription (Groq / OpenAI) and the DPAPI-protected API key file."""
from __future__ import annotations

import json
import mimetypes
import os
import secrets
import time
from pathlib import Path
from typing import Any, Dict, List, Optional

from .config import CLOUD_KEY_FILE, CLOUD_PROVIDERS, MAX_AUDIO_BYTES, WHISPER_LANGUAGES
from .helpers import external_language_code, write_text_atomic



# Cloud services name the language they heard in English. The app stores Whisper's code for it.
_LANGUAGE_NAMES = dict(zip((
    "english", "chinese", "german", "spanish", "russian", "korean", "french", "japanese", "portuguese", "turkish",
    "polish", "catalan", "dutch", "arabic", "swedish", "italian", "indonesian", "hindi", "finnish", "vietnamese",
    "hebrew", "ukrainian", "greek", "malay", "czech", "romanian", "danish", "hungarian", "tamil", "norwegian",
    "thai", "urdu", "croatian", "bulgarian", "lithuanian", "latin", "maori", "malayalam", "welsh", "slovak",
    "telugu", "persian", "latvian", "bengali", "serbian", "azerbaijani", "slovenian", "kannada", "estonian", "macedonian",
    "breton", "basque", "icelandic", "armenian", "nepali", "mongolian", "bosnian", "kazakh", "albanian", "swahili",
    "galician", "marathi", "punjabi", "sinhala", "khmer", "shona", "yoruba", "somali", "afrikaans", "occitan",
    "georgian", "belarusian", "tajik", "sindhi", "gujarati", "amharic", "yiddish", "lao", "uzbek", "faroese",
    "haitian creole", "pashto", "turkmen", "nynorsk", "maltese", "sanskrit", "luxembourgish", "myanmar", "tibetan", "tagalog",
    "malagasy", "assamese", "tatar", "hawaiian", "lingala", "hausa", "bashkir", "javanese", "sundanese", "cantonese",
), WHISPER_LANGUAGES, strict=True))


def _language_code(heard: Any, chosen: str) -> str:
    name = str(heard or "").strip().lower()
    code = _LANGUAGE_NAMES.get(name) or ("jw" if name == "jv" else name)
    if code in WHISPER_LANGUAGES:
        return code
    return chosen if chosen in WHISPER_LANGUAGES else ""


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
        add_field("language", external_language_code(language))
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
        "language": _language_code(payload.get("language"), language),
        "confidence": 1.0,
        "auto": language == "auto",
        "audioSeconds": round(float(payload.get("duration") or 0.0), 2),
        "elapsed": round(time.monotonic() - started, 2),
        "model": model,
        "device": f"cloud:{prov}",
    }
