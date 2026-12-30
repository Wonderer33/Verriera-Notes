"""Local speech-to-text with faster-whisper (reuses cached Hugging Face models)."""
from __future__ import annotations

import importlib.util
import io
import logging
import math
import os
import threading
import time
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence, Tuple

from . import amd_voice
from .cloud_voice import public_cloud_status
from .config import MAX_AUDIO_BYTES, MAX_SECONDS, SAMPLE_RATE, VOICE_PROMPT, WHISPER_LANGUAGES
from .hardware import MIN_CARD_MB, detect_hardware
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


def auto_languages(ui_language: str, spoken: Any = None) -> Optional[Tuple[str, ...]]:
    """Languages auto-detect chooses between: the ones the user speaks, when they are set.

    Otherwise English and the interface language, or any (None) for an English UI.

    Narrowing the choice keeps short, code-switched clips (for example English and Bulgarian) from being
    mistaken for a close neighbour such as Russian or Macedonian.
    """
    chosen = [lang for lang in spoken if lang in WHISPER_LANGUAGES] if isinstance(spoken, list) else []
    if chosen:
        return tuple(dict.fromkeys(chosen))
    if ui_language in WHISPER_LANGUAGES and ui_language != "en":
        return ("en", ui_language)
    return None


class VoiceSettingsError(RuntimeError):
    """A language or model choice the user can correct (answered with HTTP 400, not 500)."""


# A phone or an imported pack may only ask for one of these: WhisperModel also takes any Hugging Face
# repository or folder, and would fetch and load it.
WHISPER_MODELS = frozenset((
    "tiny", "tiny.en", "base", "base.en", "small", "small.en", "medium", "medium.en",
    "large", "large-v1", "large-v2", "large-v3", "large-v3-turbo", "turbo",
    "distil-small.en", "distil-medium.en", "distil-large-v2", "distil-large-v3", "distil-large-v3.5",
))


def chosen_model(requested: Any) -> str:
    """The requested model if it is a known one, else the one in Settings (only this PC can change it)."""
    name = str(requested or "").strip()
    return name if name in WHISPER_MODELS else str(load_settings().get("whisperModel") or "")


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


# Whisper reads 30 seconds at a time and invents text ("Thank you", "Bye. Bye.") when it is given silence or a scrap
# of speech without context, so recordings are cut into nearly full windows that contain speech only.
WINDOW_SECONDS = 29
# Shorter samples are too little to tell the language: a two-second Bulgarian phrase often scores as Spanish.
LANGUAGE_SECONDS = 10
SWITCH_COST = 2.0
SHORT_CLIP_SECONDS = 6.0
# Below this share the sound of a short clip does not settle its language, so the two likeliest are both tried.
SURE_SHARE = 0.8

Span = Tuple[int, int]


def _speech_spans(audio) -> List[Span]:
    """Stretches of speech as (start, end) samples, leaving out the pauses between them."""
    from faster_whisper.vad import get_speech_timestamps
    found = get_speech_timestamps(
        audio, min_silence_duration_ms=288, speech_pad_ms=300, max_speech_duration_s=WINDOW_SECONDS - 1
    )
    return [(int(s["start"]), int(s["end"])) for s in found]


def _windows(spans: Sequence[Span], seconds: float) -> List[List[Span]]:
    """Group spans into windows of at most `seconds` of speech, cutting at the longest pause in a window's second half."""
    limit = seconds * SAMPLE_RATE
    groups = []
    first = 0
    while first < len(spans):
        total = 0
        best_pause = -1
        cut = last = first
        for i in range(first, len(spans)):
            length = spans[i][1] - spans[i][0]
            if i > first and total + length > limit:
                break
            total += length
            last = i
            if i + 1 < len(spans) and total >= limit / 2:
                pause = spans[i + 1][0] - spans[i][1]
                if pause >= best_pause:
                    best_pause, cut = pause, i
        if last == len(spans) - 1 or best_pause < 0:
            cut = last
        groups.append(list(spans[first:cut + 1]))
        first = cut + 1
    return groups


def _join(audio, spans: Sequence[Span]):
    import numpy as np
    return np.concatenate([audio[start:end] for start, end in spans])


def cpu_threads() -> int:
    """Threads for speech on the processor. The engine's own choice (0) is 4 on every PC, however many it has."""
    logical = os.cpu_count() or 4
    return 0 if logical <= 4 else max(4, min(12, logical * 3 // 4))  # every thread at once is slower again


def _listening_once(engine):
    """The engine's model class, but audio it needs twice is heard once: to tell the language, then to write the text.

    Listening is most of the work on a processor.
    """
    class Model(engine):
        heard: Optional[List[Tuple[Any, Any]]] = None  # a list while one recording is transcribed

        def encode(self, features):
            for seen, output in self.heard or ():
                # faster-whisper leaves out the last hundredth of a second only when it writes the text.
                if seen.shape == features.shape and (seen != features).reshape(-1, seen.shape[-1]).any(axis=0).sum() <= 1:
                    return output
            output = super().encode(features)
            if self.heard is not None and len(self.heard) < 12:  # up to about 8 MB each with a large model
                self.heard.append((features, output))
            return output

    return Model


def _language_probs(model, audio) -> Dict[str, float]:
    _, info = model.transcribe(audio, language=None)
    return {str(lang): float(p) for lang, p in (getattr(info, "all_language_probs", None) or [])}


def _language_runs(model, audio, spans, languages: Sequence[str]) -> List[Tuple[str, List[Span]]]:
    """Split speech where the speaker changes between `languages`.

    One phrase alone is weak evidence, so each is judged with the seconds around it, and a change of language has to
    outweigh SWITCH_COST (Viterbi over the phrases).
    """
    best = {lang: (0.0, []) for lang in languages}
    for start, end in spans:
        middle = (start + end) // 2
        evidence = dict.fromkeys(languages, 0.0)
        for reach in (3 * SAMPLE_RATE, 5 * SAMPLE_RATE):
            probs = _language_probs(model, audio[max(0, middle - reach):middle + reach])
            total = sum(probs.get(lang, 0.0) for lang in languages) or 1.0
            for lang in languages:
                evidence[lang] += math.log(max(probs.get(lang, 0.0) / total, 0.02))
        step = {}
        for lang in languages:
            came_from = max(languages, key=lambda prev: best[prev][0] - (SWITCH_COST if prev != lang else 0.0))
            score, path = best[came_from]
            score -= SWITCH_COST if came_from != lang else 0.0
            step[lang] = (score + evidence[lang], path + [lang])
        best = step
    runs: List[Tuple[str, List[Span]]] = []
    for lang, span in zip(max(best.values(), key=lambda b: b[0])[1], spans):
        if runs and runs[-1][0] == lang:
            runs[-1][1].append(span)
        else:
            runs.append((lang, [span]))
    return runs


def _hear(model, audio, language: str, prompt: bool = True, beam: int = 5) -> Tuple[str, str, float]:
    """Transcribe one window; returns the text, the language the engine used and its confidence (mean log probability)."""
    kwargs: Dict[str, Any] = dict(language=language, vad_filter=False, beam_size=beam, condition_on_previous_text=False)
    if prompt and language == "en":
        kwargs["initial_prompt"] = VOICE_PROMPT
    while True:
        segments, info = model.transcribe(audio, **kwargs)
        segments = list(segments)
        text = " ".join(s.text.strip() for s in segments).strip()
        # Unclear audio can make Whisper repeat the prompt instead of listening.
        if text and "initial_prompt" in kwargs and text.strip(" .!?").lower() in VOICE_PROMPT.lower():
            del kwargs["initial_prompt"]
            continue
        scores = [getattr(s, "avg_logprob", 0.0) for s in segments]
        return text, getattr(info, "language", None) or language, (sum(scores) / len(scores) if scores else -10.0)


def _confirmed_runs(model, audio, runs, main: str) -> List[Tuple[str, List[Span]]]:
    """Keep a switch away from `main` only where Whisper is surer of it, and rejoin the speech around rejected ones.

    Given the wrong language Whisper translates instead of transcribing, but with less confidence.
    """
    kept: List[Tuple[str, List[Span]]] = []
    for lang, spans in runs:
        if lang != main:
            sample = _join(audio, _windows(spans, WINDOW_SECONDS)[0])
            if _hear(model, sample, main)[2] >= _hear(model, sample, lang)[2]:
                lang = main
        if kept and kept[-1][0] == lang:
            kept[-1][1].extend(spans)
        else:
            kept.append((lang, list(spans)))
    return kept


def _surer_language(model, audio, first: str, second: str) -> str:
    """The language Whisper writes this clip in with more confidence; `first` when they are equal."""
    other = _hear(model, audio, second, prompt=False)[2]
    return second if other > _hear(model, audio, first, prompt=False)[2] else first


# Text while the user speaks. The client sends the speech that is not final yet, again and again.
LIVE_PAUSE_SECONDS = 0.5  # beside the 0.3 s that _speech_spans adds at each side of a pause
LIVE_PHRASE_SECONDS = 12


def _live_parts(spans: Sequence[Span], length: int) -> Tuple[List[Span], List[Span]]:
    """Splits speech into what is final, because a pause follows or it is long enough, and what may still change."""
    pause = LIVE_PAUSE_SECONDS * SAMPLE_RATE
    cut = 0
    for i, (_, end) in enumerate(spans):
        if (spans[i + 1][0] if i + 1 < len(spans) else length) - end >= pause:
            cut = i + 1
    if not cut:
        groups = _windows(spans, LIVE_PHRASE_SECONDS)
        cut = len(groups[0]) if len(groups) > 1 else 0
    return list(spans[:cut]), list(spans[cut:])


def _live_language(model, audio, candidates: Optional[Sequence[str]], before: str, mixed: bool, final: bool) -> str:
    """The language of one phrase. `before` is that of the phrase before it, which a short or unclear phrase keeps."""
    if before and not mixed:
        return before
    probs = _language_probs(model, audio)
    found, share = pick_language(probs.items(), candidates)
    if candidates is None and (share < 0.35 or len(audio) < 4.5 * SAMPLE_RATE and share < 0.65):
        return before or "en"
    if share >= SURE_SHARE or found == before:
        return found
    if not final or not candidates:
        return before or found
    # The wrong choice would not garble the words but translate them.
    other = before or pick_language(probs.items(), [lang for lang in candidates if lang != found])[0]
    return _surer_language(model, audio, other, found)


def new_amd_model(name: str) -> amd_voice.AmdModel:
    return amd_voice.AmdModel(amd_voice.model_file(name if name in amd_voice.FILES else "small"))


AMD_RETRY_SECONDS = 600  # after a fault, for example when the PC slept while the card was working


class WhisperService:
    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._model = None
        self._model_name = ""
        self._device = ""
        self._last_used = 0.0
        self._loading = False
        self._error = ""
        self._chosen = ""
        self._amd_failed = 0.0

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

    def reset(self) -> None:
        """Forgets the loaded model and library folders, after the add-on changed on disk."""
        with self._lock:
            self._drop()
            self._amd_failed = 0.0
            _DLL_HANDLES.clear()

    def _drop(self) -> None:
        if isinstance(self._model, amd_voice.AmdModel):
            self._model.close()
        self._model = None
        self._model_name = ""
        self._device = ""
        self._chosen = ""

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

    def cards(self) -> Dict[str, str]:
        """Graphics cards speech can run on now, as {device: name}."""
        hw = detect_hardware()
        found = {}
        if self.cuda_available():
            found["cuda"] = hw["gpuName"] or "NVIDIA"
        if hw["amdName"] and amd_voice.installed():
            found["amd"] = hw["amdName"]
        return found

    def device(self) -> str:
        """Where speech runs: the user's choice when it is possible, else the fastest that is safe to expect."""
        chosen, cards = load_settings().get("voiceDevice"), self.cards()
        if self._amd_failed and time.monotonic() - self._amd_failed < AMD_RETRY_SECONDS:
            cards.pop("amd", None)
        if chosen == "cpu" or chosen in cards:
            return str(chosen)
        if "cuda" in cards:
            return "cuda"
        # A card built into the processor can be slower than the processor itself, so that one has to be chosen.
        return "amd" if "amd" in cards and detect_hardware()["amdVramMb"] >= MIN_CARD_MB else "cpu"

    def status(self) -> Dict[str, Any]:
        models = self.installed_models()
        hw = detect_hardware()
        st = load_settings()
        fallback = hw["recommendedModel"]
        preferred = st.get("whisperModel") or (models[0] if models else fallback)
        cards, device = self.cards(), self.device()
        cuda = device == "cuda"
        # Ensure sensible CPU-safe choice when no models exist locally
        if not cuda and not models:
            models_offered = ["base", "small"]
        else:
            models_offered = models if models else ([hw["recommendedModel"]] + (["large-v3-turbo", "small"] if hw["tier"] == "gpu" else ["base"]))
        if cuda and models and hw["gpuVramMb"] >= 4000 and not any(m.startswith("large") for m in models):
            # A small model was downloaded first: the card can run a better one (downloads on first use).
            models_offered = models_offered + ["large-v3", "large-v3-turbo"]
        if device == "amd":
            models_offered = ([preferred] if preferred in amd_voice.FILES else []) + list(amd_voice.OFFERED)
        if all(is_english_only(m) for m in models_offered):
            # Only English-only models are cached: still offer a multilingual one (downloads on first use).
            models_offered = models_offered + [fallback]
        return {
            "available": self.available(),
            "cuda": cuda,
            "gpu": device if device != "cpu" else "",
            "cards": cards,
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
        device = self.device()
        if self._model is not None and self._model_name == model_name and self._chosen in ("", device):
            return self._model
        self._loading = True
        self._error = ""
        self._drop()
        self._chosen = device
        try:
            if device == "amd":
                try:
                    self._model = new_amd_model(model_name)
                    self._device = "amd"
                    self._model_name = model_name
                    return self._model
                except Exception as exc:
                    self._amd_error(exc)
                    self._chosen = device = "cpu"
            if device == "cpu" and self._amd_failed and "large" in model_name and model_name not in self.installed_models():
                raise amd_voice.CardFailed(self._error)  # transcribe() asks again for a model the processor can carry
            _add_cuda_dlls()
            from faster_whisper import WhisperModel
            WhisperModel = _listening_once(WhisperModel)
            local_only = model_name in self.installed_models()
            if device == "cuda":
                try:
                    self._model = WhisperModel(
                        model_name, device="cuda", compute_type="float16", local_files_only=local_only
                    )
                    self._device = "cuda"
                except Exception:
                    self._model = WhisperModel(
                        model_name, device="cpu", compute_type="int8", cpu_threads=cpu_threads(),
                        local_files_only=local_only
                    )
                    self._device = "cpu"
            else:
                self._model = WhisperModel(
                    model_name, device="cpu", compute_type="int8", cpu_threads=cpu_threads(),
                    local_files_only=local_only
                )
                self._device = "cpu"
            self._model_name = model_name
            return self._model
        except amd_voice.CardFailed:
            raise
        except Exception as exc:
            self._error = f"{type(exc).__name__}: {exc}"[:260]
            raise RuntimeError(f"Could not load Whisper model '{model_name}': {self._error}")
        finally:
            self._loading = False

    def _amd_error(self, exc: Exception) -> None:
        self._amd_failed = time.monotonic()
        self._error = f"AMD: {exc}"[:260]
        logging.warning("Speech on the AMD card failed, using the processor: %s", type(exc).__name__)

    def warm(self, model_name: Optional[str] = None) -> None:
        if not self.available():
            return
        installed = self.installed_models()
        target = chosen_model(model_name) or (installed[0] if installed else detect_hardware()["recommendedModel"])
        def _bg():
            with self._lock:
                try:
                    self._ensure(target)
                    self._last_used = time.monotonic()
                except Exception:
                    pass

        threading.Thread(target=_bg, daemon=True, name="verriera-notes-whisper-warm").start()

    def live(
        self, pcm: bytes, language: str = "auto", model_name: Optional[str] = None, mixed: bool = False,
        before: str = "", last: bool = False,
    ) -> Dict[str, Any]:
        """Text for speech that is still going on. `pcm` is 16-bit mono sound that is not final yet.

        Returns the text that will not change any more, how many samples it covers, and the text that still can.
        While the engine is loading or busy, the answer is only {"busy": True}; the last request waits instead.
        """
        import numpy as np
        if not self.available():
            raise RuntimeError("faster-whisper is not available in this Python environment.")
        if language not in ("auto", *WHISPER_LANGUAGES):
            raise VoiceSettingsError("Unsupported language. Use auto or a Whisper language code such as en, es or de.")
        audio = np.frombuffer(pcm[:len(pcm) // 2 * 2], np.int16).astype(np.float32) / 32768.0
        settings = load_settings()
        installed = self.installed_models()
        name = chosen_model(model_name) or (installed[0] if installed else detect_hardware()["recommendedModel"])
        candidates = auto_languages(str(settings.get("uiLanguage") or "en"), settings.get("spokenLanguages"))
        fixed = "en" if is_english_only(name) else language if language != "auto" else \
            candidates[0] if candidates and len(candidates) == 1 else ""
        before = before if before in WHISPER_LANGUAGES else ""
        spans = _speech_spans(audio) if len(audio) >= SAMPLE_RATE // 4 else []
        final, open_ = (list(spans), []) if last else _live_parts(spans, len(audio))
        # Silence is dropped, except the last moment: a word may just have started there.
        used = final[-1][1] if final else max(0, (spans[0][0] if spans else len(audio)) - SAMPLE_RATE // 2)
        answer: Dict[str, Any] = {"text": "", "used": len(audio) if last else used, "partial": "", "language": before or fixed}
        if not spans:
            return answer
        if not self._lock.acquire(timeout=60 if last else 0.05):
            return {"busy": True}
        model = None
        try:
            model = self._ensure(name)
            model.heard = []
            texts = []
            for window in _windows(final, WINDOW_SECONDS):
                sound = audio[window[0][0]:window[-1][1]] if len(window) == 1 else _join(audio, window)
                before = fixed or _live_language(model, sound, candidates, before, mixed, True)
                texts.append(_hear(model, sound, before, prompt=len(sound) > 4 * SAMPLE_RATE)[0])
            answer.update(text=" ".join(t for t in texts if t), language=before or fixed)
            if open_:
                sound = _join(audio, open_)
                now = fixed or _live_language(model, sound, candidates, before, mixed, False)
                answer["partial"] = _hear(model, sound, now, prompt=len(sound) > 4 * SAMPLE_RATE, beam=1)[0]
            self._last_used = time.monotonic()
            return answer
        except amd_voice.CardFailed as exc:
            self._amd_error(exc)
            self._drop()
            raise RuntimeError(str(exc))
        except Exception:
            if self._device == "cuda":
                self._drop()  # as in _transcribe: the next try loads it again
            raise
        finally:
            if model is not None:
                model.heard = None
            self._lock.release()

    def transcribe(
        self, data: bytes, language: str = "auto", model_name: Optional[str] = None, mixed: bool = False,
    ) -> Dict[str, Any]:
        try:
            return self._transcribe(data, language, model_name, mixed)
        except amd_voice.CardFailed:
            # Not the large model for the card: on the processor it would take minutes.
            wanted = chosen_model(model_name)
            if "large" in wanted and wanted not in self.installed_models():
                model_name = "small"
            return self._transcribe(data, language, model_name, mixed)

    def _transcribe(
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
        candidates = auto_languages(str(st.get("uiLanguage") or "en"), st.get("spokenLanguages"))
        installed = self.installed_models()
        target_model = chosen_model(model_name) or (installed[0] if installed else detect_hardware()["recommendedModel"])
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
            model.heard = []
            auto = lang_arg is None
            share = 1.0
            detected = "en" if english_only else lang_arg
            try:
                short = audio_seconds <= SHORT_CLIP_SECONDS
                spans = [(0, len(audio))] if short else _speech_spans(audio)
                others: List[str] = []
                if auto and not english_only and candidates and len(candidates) == 1:
                    detected = candidates[0]  # The user speaks one language: there is nothing to tell apart.
                elif auto and not english_only and spans:
                    totals: Dict[str, float] = {}
                    windows = []
                    sampled = 0
                    # Shorter windows only help to find a change of language. The others are the ones written below.
                    for window in ([spans] if short else _windows(spans, LANGUAGE_SECONDS if mixed else WINDOW_SECONDS)):
                        sample = audio if short else _join(audio, window)
                        probs = _language_probs(model, sample)
                        windows.append((window, probs))
                        sampled += len(sample)
                        for lang, p in probs.items():
                            totals[lang] = totals.get(lang, 0.0) + p * len(sample)
                    detected, share = pick_language(totals.items(), candidates)
                    raw_prob = totals.get(detected, 0.0) / sampled
                    # On very short clips (< 4.5s) with unrestricted auto-detect, a weak guess
                    # (e.g. ro=0.38 or cs=0.41) often hijacks English/accented speech; fall back to English UI.
                    if candidates is None and audio_seconds < 4.5 and (share < 0.65 or raw_prob < 0.65):
                        detected = "en"
                    elif candidates is None and share < 0.35:
                        detected = "en"  # No language stands out at any length: that is a guess, not a detection.
                    if short and candidates and len(candidates) > 1 and share < SURE_SHARE:
                        # The wrong choice here would not garble the words but translate them.
                        second, _ = pick_language(totals.items(), [lang for lang in candidates if lang != detected])
                        detected = _surer_language(model, audio, detected, second)
                    if mixed:
                        heard = (pick_language(probs.items(), candidates) for _, probs in windows)
                        others = sorted({lang for lang, p in heard if p >= 0.3 and lang != detected})
                if short:
                    text, used, _ = _hear(model, audio, detected, prompt=audio_seconds > 4.0)
                    if not (auto and mixed):
                        detected = used
                else:
                    runs = [(detected, spans)]
                    if others:
                        runs = _language_runs(model, audio, spans, (detected, *others))
                        runs = _confirmed_runs(model, audio, runs, detected)
                    texts = []
                    for lang, run in runs:
                        for window in _windows(run, WINDOW_SECONDS):
                            texts.append(_hear(model, _join(audio, window), lang)[0])
                    text = " ".join(t for t in texts if t)
                self._last_used = time.monotonic()
            except amd_voice.CardFailed as exc:
                self._amd_error(exc)
                self._drop()
                raise
            except Exception as exc:
                failed_device = self._device
                self._error = f"{type(exc).__name__}: {exc}"[:260]
                if failed_device == "cuda":
                    self._model = None
                    self._model_name = ""
                    self._device = ""
                    raise RuntimeError(f"GPU transcription failed ({self._error}). Retry to try again.")
                raise RuntimeError(f"Local transcription failed ({self._error}).")
            finally:
                model.heard = None

        return {
            "text": text,
            "language": detected or "",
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
