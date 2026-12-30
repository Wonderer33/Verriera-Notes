"""User settings: defaults, loading and saving settings.json."""
from __future__ import annotations

import json
import threading
from typing import Any, Dict

from .config import APP_ROOT, SETTINGS_FILE
from .hardware import detect_hardware
from .helpers import read_json, write_text_atomic

_SAVING = threading.Lock()


def default_settings() -> Dict[str, Any]:
    from .voice import whisper_service  # voice reads settings too, so import it when first needed

    hw = detect_hardware()
    installed = whisper_service.installed_models()
    if hw["recommendedModel"] == "large-v3-turbo":  # an AMD card, which does not use the models below
        preferred = "large-v3-turbo"
    elif (APP_ROOT / "python" / "python314._pth").is_file() and not installed:
        preferred = "base"
    elif hw["tier"] == "gpu" and "large-v3" in installed:
        preferred = "large-v3"
    elif installed:
        # Prefer a multilingual model; English-only (*.en) ones cannot follow other languages.
        preferred = next((m for m in installed if not m.endswith(".en")), installed[0])
    else:
        preferred = hw["recommendedModel"]
    return {
        "uiLanguage": "en",  # "en" | "bg" | "es" | "ru" | "de" | "fr" | "it" | "pt" | "pl"
        "richLinkPreviews": False,
        "updateCheck": False,  # opt-in: asks GitHub once a day for the newest version
        "startupScreen": "home",
        "timeFormat": "auto",  # "auto" (as usual in the interface language) | "12" (AM/PM) | "24"
        "dateFormat": "auto",  # the same, or one of DATE_FORMATS in app/src/lib/clock.ts
        "weekStart": "monday",  # "monday" | "sunday"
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
        "voiceDevice": "auto",  # "auto" | "cuda" (NVIDIA) | "amd" | "cpu"
        "whisperLanguage": "auto",
        "spokenLanguages": [],  # auto-detect chooses only between these; empty: see voice.auto_languages
        "whisperMixed": True,
        "voiceLive": False,  # text appears while speaking; needs a strong graphics card
        "saveAudioClips": True,
        "streamOrder": "chat",  # "chat" (oldest->newest) or "feed" (newest->oldest)
        "accent": "amber",
        "userName": "Wanderer",
        "ttsEnabled": True,
        "ttsRate": 1.0,
        # True only in a vault this app just created, until the "new vault" notice is closed.
        "newVaultNotice": False,
    }


def _with_defaults(loaded: Any) -> Dict[str, Any]:
    return {**default_settings(), **(loaded if isinstance(loaded, dict) else {})}


def load_settings() -> Dict[str, Any]:
    try:
        return _with_defaults(read_json(SETTINGS_FILE))
    except OSError:
        return default_settings()


def save_settings(patch: Dict[str, Any]) -> Dict[str, Any]:
    with _SAVING:
        # Not load_settings: when the file cannot be read, saving the defaults would lose every other choice.
        st = _with_defaults(read_json(SETTINGS_FILE))
        allowed = set(default_settings().keys()) | {"ttsVoice"}
        for k, v in patch.items():
            if k in allowed:
                st[k] = v
        SETTINGS_FILE.parent.mkdir(parents=True, exist_ok=True)
        write_text_atomic(SETTINGS_FILE, json.dumps(st, indent=2, ensure_ascii=False))
        return st
