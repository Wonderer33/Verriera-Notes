"""Paths, limits and constants shared by the whole backend."""
from __future__ import annotations

import os
import sys
from pathlib import Path
from typing import Optional


# The project folder (server.py, app/, vault/), one level above this package.
APP_ROOT = Path(__file__).resolve().parent.parent

VAULT_DIR = Path(os.environ.get("VERRIERA_NOTES_DATA") or APP_ROOT) / "vault"

# The Microsoft Store package has this file. Its own folder is read-only.
STORE_EDITION = (APP_ROOT / "store-edition").is_file()

# So its speech add-on is installed beside the notes (see voice_install.py). Last, so the bundled packages win.
VOICE_HOME = VAULT_DIR.parent if STORE_EDITION else APP_ROOT
if STORE_EDITION:
    sys.path.append(str(VOICE_HOME / "voice"))

# Asked for the newest version (see api_updates), only when the user wants that.
LATEST_RELEASE_URL = "https://api.github.com/repos/Wonderer33/Verriera-Notes/releases/latest"

DIST_DIR = APP_ROOT / "app" / "dist"

MEMOS_DIR = VAULT_DIR / "memos"

NOTES_DIR = VAULT_DIR / "notes"

DAILY_DIR = VAULT_DIR / "daily"

CANVASES_DIR = VAULT_DIR / "canvases"

# Long-form documents; sub-folders are the user's doc folders.
DOCS_DIR = VAULT_DIR / "docs"

# Deleted docs wait here until restored or deleted for good.
DOCS_TRASH_DIR = VAULT_DIR / "trash" / "docs"

# Doc folders can be nested this deep (for example Writing/Essays/Drafts).
MAX_DOC_FOLDER_DEPTH = 4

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

# Other uploads are kept as .bin, which is only ever downloaded.
ATTACHMENT_TYPES = (".png", ".jpg", ".jpeg", ".webp", ".gif", ".svg", ".webm", ".wav", ".mp3", ".m4a", ".ogg", ".opus",
                    ".aac", ".flac", ".3gp", ".amr", ".mp4", ".pdf", ".txt", ".md", ".bin")

MAX_IMPORT_ASSETS = 100

MAX_IMPORT_TOTAL_BYTES = 50_000_000

# Request bodies: the largest upload (25 MB) plus multipart overhead, and share packs whose
# attachments arrive base64-encoded (50 MB decoded is ~67 MB) next to their notes.
MAX_REQUEST_BODY_BYTES = 32_000_000

MAX_IMPORT_BODY_BYTES = 80_000_000

# A room's ZIP is written to disk as it arrives, so it can be larger. The other limits are for what is inside.
MAX_ROOM_ZIP_BYTES = 500_000_000

MAX_ROOM_ZIP_UNPACKED_BYTES = 1_000_000_000

MAX_ROOM_ZIP_TEXT_BYTES = 100_000_000

MAX_ROOM_ZIP_FILES = 20_000

# Pairing only sends a 6-digit PIN.
MAX_PAIR_BODY_BYTES = 4_096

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

# Shown to Whisper before English speech so it writes full, punctuated sentences. Keep it neutral: a word such as
# "YouTube" here makes it invent video outros ("please subscribe") whenever the speaker pauses.
VOICE_PROMPT = "Voice note, Verriera Notes. Punctuated, with commas and full stops."

LAN_AUTH_FILE = VAULT_DIR / "lan_auth.json"

VAULT_ID_FILE = VAULT_DIR / "vault-id.json"

DELETED_MEMOS_FILE = VAULT_DIR / "deleted-memos.json"

TRANSCRIPTION_JOBS_FILE = VAULT_DIR / "transcription-jobs.json"
