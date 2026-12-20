"""Local speech-to-text with faster-whisper (reuses cached Hugging Face models)."""
from __future__ import annotations

import importlib.util
import io
import os
import re
import threading
import time
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence, Tuple

from .cloud_voice import public_cloud_status
from .config import DEFAULT_VOCAB, MAX_AUDIO_BYTES, MAX_SECONDS, SAMPLE_RATE, WHISPER_LANGUAGES
from .hardware import detect_hardware
from .settings import load_settings


_DLL_HANDLES: list = []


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


class VoiceSettingsError(RuntimeError):
    """A language or model choice the user can correct (answered with HTTP 400, not 500)."""


def is_english_only(model_name: str) -> bool:
    """Whisper's *.en models (base.en, small.en) only transcribe English."""
    return str(model_name or "").endswith(".en")


def pick_language(probabilities, allowed: Optional[Sequence[str]] = None) -> Tuple[str, float]:
    probs = {str(lang): float(p) for lang, p in (probabilities or [])}
    if allowed is None:
        allowed = [lang for lang in probs if lang in WHISPER_LANGUAGES] or ["en"]
    scores = {lang: probs.get(lang, 0.0) for lang in allowed}
    best = max(allowed, key=lambda lang: scores[lang])
    total = sum(scores.values())
    return best, (scores[best] / total if total > 0 else 0.0)


def _probe_audio_duration(data: bytes) -> Optional[float]:
    try:
        import av
        with av.open(io.BytesIO(data), mode="r") as container:
            if container.duration is not None:
                return max(0.0, float(container.duration) / float(av.time_base))
            stream = next((s for s in container.streams if s.type == "audio"), None)
            if stream is not None and stream.duration is not None and stream.time_base is not None:
                return max(0.0, float(stream.duration * stream.time_base))
    except Exception:
        pass
    return None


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
            if ctranslate2.get_cuda_device_count() <= 0:
                return False
            if os.name == "nt":
                # CTranslate2 can load the model before trying cuBLAS on the first audio frame.
                import ctypes
                _add_cuda_dlls()
                ctypes.WinDLL("cublas64_12.dll")
            return True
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
        if all(is_english_only(m) for m in models_offered):
            # Only English-only models are cached: still offer a multilingual one (downloads on first use).
            models_offered = models_offered + [fallback]
        return {
            "available": self.available(),
            "cuda": self.cuda_available(),
            "loaded": self._model is not None,
            "loading": self._loading,
            "activeModel": self._model_name or preferred,
            "device": self._device,
            "models": list(dict.fromkeys(models_offered)),
            "cachedModels": models,
            "languages": ["auto", *WHISPER_LANGUAGES],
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
            from faster_whisper import WhisperModel
            self._model = None
            local_only = model_name in self.installed_models()
            if self.cuda_available():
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
            raise VoiceSettingsError("Unsupported language. Use auto or a Whisper language code such as en, es or de.")

        st = load_settings()
        candidates = auto_languages(str(st.get("uiLanguage") or "en"))
        installed = self.installed_models()
        target_model = model_name or st.get("whisperModel") or (installed[0] if installed else detect_hardware()["recommendedModel"])
        english_only = is_english_only(target_model)
        if english_only and lang_arg not in (None, "en"):
            raise VoiceSettingsError(
                f"The {target_model} model only understands English. Pick a multilingual model "
                "(for example base or small) under Settings → Local Model, or set the language to English or Auto."
            )
        started = time.monotonic()
        probed_seconds = _probe_audio_duration(data)
        audio = decode_audio(data)
        truncated = len(audio) > MAX_SECONDS * SAMPLE_RATE or (
            probed_seconds is not None and probed_seconds > MAX_SECONDS + 0.5
        )
        raw_seconds = len(audio) / SAMPLE_RATE
        original_seconds = round(max(raw_seconds, probed_seconds or 0.0), 2)
        if len(audio) > MAX_SECONDS * SAMPLE_RATE:
            audio = audio[:MAX_SECONDS * SAMPLE_RATE]
        audio_seconds = len(audio) / SAMPLE_RATE
        if audio_seconds < 0.25:
            return {
                "text": "", "language": lang_arg or "", "confidence": 0.0,
                "audioSeconds": round(audio_seconds, 2), "originalSeconds": original_seconds,
                "truncated": truncated, "elapsed": 0.0,
                "model": target_model, "device": self._device, "auto": lang_arg is None,
            }

        with self._lock:
            model = self._ensure(target_model)
            auto = lang_arg is None
            share = 1.0
            detected = "en" if english_only else lang_arg
            try:
                use_prompt = audio_seconds > 4.0
                use_vad = audio_seconds > 6.0
                if auto and not english_only:
                    _, info = model.transcribe(audio, language=None)
                    probs = getattr(info, "all_language_probs", None)
                    detected, share = pick_language(probs, candidates)
                    raw_prob = dict((str(k), float(v)) for k, v in (probs or [])).get(detected, share)
                    # On very short clips (< 4.5s) with unrestricted auto-detect, a weak guess
                    # (e.g. ro=0.38 or cs=0.41) often hijacks English/accented speech; fall back to English UI.
                    if candidates is None and audio_seconds < 4.5 and (share < 0.65 or raw_prob < 0.65):
                        detected = "en"
                if auto and mixed and not english_only:
                    parts = list(_phrases(audio)) if audio_seconds > 4.0 else [audio]
                    texts = []
                    for part in parts:
                        part_lang = detected
                        if len(parts) > 1:
                            _, info = model.transcribe(part, language=None)
                            best, pshare = pick_language(getattr(info, "all_language_probs", None), candidates)
                            if pshare >= 0.72:
                                part_lang = best
                        kwargs = dict(
                            language=part_lang,
                            vad_filter=use_vad if len(parts) == 1 else False,
                            beam_size=5,
                            condition_on_previous_text=False,
                        )
                        if use_prompt:
                            kwargs["initial_prompt"] = DEFAULT_VOCAB
                        segments, _ = model.transcribe(part, **kwargs)
                        heard = " ".join(s.text.strip() for s in segments).strip()
                        if use_prompt and re.fullmatch(r"Verriera Notes[,\s]+Markdown[,\s]+canvas[,\s]+YouTube[.!?]?", heard, re.I):
                            kwargs.pop("initial_prompt", None)
                            segments, _ = model.transcribe(part, **kwargs)
                            heard = " ".join(s.text.strip() for s in segments).strip()
                        if heard:
                            texts.append(heard)
                    text = " ".join(texts).strip()
                else:
                    kwargs = dict(
                        language=detected,
                        vad_filter=use_vad,
                        beam_size=5,
                        condition_on_previous_text=False,
                    )
                    if use_prompt:
                        kwargs["initial_prompt"] = DEFAULT_VOCAB
                    segments, info = model.transcribe(audio, **kwargs)
                    text = " ".join(s.text.strip() for s in segments).strip()
                    # Report the language the engine actually used, not just the one requested.
                    detected = getattr(info, "language", None) or detected
                self._last_used = time.monotonic()
            except Exception as exc:
                failed_device = self._device
                self._error = f"{type(exc).__name__}: {exc}"[:260]
                if failed_device == "cuda":
                    self._model = None
                    self._model_name = ""
                    self._device = ""
                    raise RuntimeError(f"GPU transcription failed ({self._error}). Retry to try again.")
                raise RuntimeError(f"Local transcription failed ({self._error}).")

        return {
            "text": text,
            "language": detected,
            "confidence": round(share, 2),
            "auto": auto,
            "audioSeconds": round(audio_seconds, 2),
            "originalSeconds": original_seconds,
            "truncated": truncated,
            "elapsed": round(time.monotonic() - started, 2),
            "model": self._model_name,
            "device": self._device,
        }

whisper_service = WhisperService()
