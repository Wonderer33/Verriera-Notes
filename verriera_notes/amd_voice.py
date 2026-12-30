"""Lets voice.py use an AMD card in the same way as faster-whisper, which supports only NVIDIA cards.

The engine is whisper.cpp. install_voice.py downloads it on a PC with an AMD card, and amd_worker.py runs it.
"""
from __future__ import annotations

import json
import os
import struct
import subprocess
import sys
import threading
from pathlib import Path
from types import SimpleNamespace
from typing import Any, Dict, List, Optional

from .config import VOICE_HOME

REPO = "ggerganov/whisper.cpp"
REVISION = "5359861c739e955e79d9a303bcbc70fb988958b1"
FILES = {
    "base": "ggml-base-q8_0.bin", "base.en": "ggml-base.en-q8_0.bin",
    "small": "ggml-small-q8_0.bin", "small.en": "ggml-small.en-q8_0.bin",
    "medium": "ggml-medium-q5_0.bin", "medium.en": "ggml-medium.en-q5_0.bin",
    "large-v3-turbo": "ggml-large-v3-turbo-q5_0.bin", "turbo": "ggml-large-v3-turbo-q5_0.bin",
    "large-v3": "ggml-large-v3-q5_0.bin", "large": "ggml-large-v3-q5_0.bin",
}
OFFERED = ("small", "large-v3-turbo", "large-v3")
START_SECONDS = 180
ANSWER_SECONDS = 120  # for at most half a minute of speech


def engine_folder() -> Path:
    return VOICE_HOME / "voice" / "amd"


def installed() -> bool:
    return os.name == "nt" and (engine_folder() / "whisper.dll").is_file()


def model_file(name: str) -> str:
    """The model's path. Downloads it on first use, like faster-whisper does."""
    from huggingface_hub import hf_hub_download
    where = dict(repo_id=REPO, filename=FILES[name], revision=REVISION)
    try:
        return hf_hub_download(**where, local_files_only=True)
    except Exception:
        return hf_hub_download(**where)


class CardFailed(RuntimeError):
    """The card or its driver stopped. The recording is fine, and the processor can transcribe it."""


class AmdModel:
    """The part of faster_whisper.WhisperModel that voice.py uses."""

    def __init__(self, model: str, folder: Optional[Path] = None) -> None:
        self._process = subprocess.Popen(
            [sys.executable, str(Path(__file__).with_name("amd_worker.py")), str(folder or engine_folder()), model],
            stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        )
        self.card = str(self._answer(START_SECONDS)["card"])

    def close(self) -> None:
        self._process.kill()
        for pipe in (self._process.stdin, self._process.stdout):
            try:
                pipe.close()
            except OSError:
                pass  # unsent samples of a recording the process no longer reads
        self._process.wait(5)

    def _answer(self, seconds: float, question: bytes = b"") -> Dict[str, Any]:
        # A driver can hang without failing. Ending the process also ends the reading below.
        timer = threading.Timer(seconds, self._process.kill)
        timer.start()
        try:
            if question:
                self._process.stdin.write(question)
                self._process.stdin.flush()
            size = self._process.stdout.read(4)
            data = self._process.stdout.read(struct.unpack("<I", size)[0]) if len(size) == 4 else b""
            answer = json.loads(data)
        except (OSError, ValueError):
            answer = {"error": "The graphics driver stopped or took too long."}
        finally:
            timer.cancel()
        if "error" in answer:
            self.close()
            raise CardFailed(answer["error"])
        return answer

    def transcribe(self, audio, language: Optional[str] = None, initial_prompt: Optional[str] = None, **_: Any):
        import numpy as np
        samples = np.asarray(audio, dtype=np.float32).tobytes()
        head = json.dumps({"bytes": len(samples), "language": language, "prompt": initial_prompt}).encode()
        answer = self._answer(ANSWER_SECONDS, struct.pack("<I", len(head)) + head + samples)
        segments: List[Any] = [SimpleNamespace(text=text, avg_logprob=sure) for text, sure in answer["segments"]]
        return segments, SimpleNamespace(language=language, all_language_probs=answer["languages"])
