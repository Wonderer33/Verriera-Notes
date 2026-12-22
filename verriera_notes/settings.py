"""User settings: defaults, loading and saving settings.json."""
from __future__ import annotations

import json
from typing import Any, Dict

from .config import APP_ROOT, SETTINGS_FILE
from .hardware import detect_hardware
from .helpers import write_text_atomic



def default_settings() -> Dict[str, Any]:
    from .voice import whisper_service  # voice reads settings too, so import it when first needed

    hw = detect_hardware()
    installed = whisper_service.installed_models()
    if (APP_ROOT / "python" / "python314._pth").is_file() and not installed:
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
        "startupScreen": "home",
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
        "spokenLanguages": [],  # auto-detect chooses only between these; empty: see voice.auto_languages
        "whisperMixed": True,
        "saveAudioClips": True,
        "streamOrder": "chat",  # "chat" (oldest->newest) or "feed" (newest->oldest)
        "accent": "amber",
        "userName": "Wanderer",
        "ttsEnabled": True,
        "ttsRate": 1.0,
        "screenPenShortcut": "Alt+P",
        # True only in a vault this app just created, until the "new vault" notice is closed.
        "newVaultNotice": False,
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
