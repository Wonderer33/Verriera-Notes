"""Speech on an AMD card with whisper.cpp (Vulkan). Runs as a process of its own, started by amd_voice.py.

A fault in a graphics driver ends the process it happens in. Here that is this one, never the notebook.
It uses only the standard library, and talks over stdin and stdout: a length, JSON, and the samples of a recording.
"""
from __future__ import annotations

import ctypes as C
import json
import math
import os
import struct
import sys

AMD_VENDOR = 0x1002
SECOND = 16000
B, I, F, P, S = C.c_bool, C.c_int, C.c_float, C.c_void_p, C.c_char_p


class ContextParams(C.Structure):  # the first fields of whisper_context_params
    _fields_ = [("use_gpu", B), ("flash_attn", B), ("gpu_device", I)]


class FullParams(C.Structure):  # the first fields of whisper_full_params in whisper.cpp 1.9.6
    _fields_ = [
        ("strategy", I), ("n_threads", I), ("n_max_text_ctx", I), ("offset_ms", I), ("duration_ms", I),
        ("translate", B), ("no_context", B), ("no_timestamps", B), ("single_segment", B), ("print_special", B),
        ("print_progress", B), ("print_realtime", B), ("print_timestamps", B), ("token_timestamps", B),
        ("thold_pt", F), ("thold_ptsum", F), ("max_len", I), ("split_on_word", B), ("max_tokens", I), ("debug_mode", B),
        ("audio_ctx", I), ("tdrz_enable", B), ("suppress_regex", S), ("initial_prompt", S), ("carry_initial_prompt", B),
        ("prompt_tokens", P), ("prompt_n_tokens", I), ("language", S), ("detect_language", B),
    ]


def amd_card() -> tuple:
    """(index, name) of the AMD card among this PC's Vulkan devices, a separate card before a built-in one."""
    try:
        vk = C.WinDLL("vulkan-1.dll")
    except OSError:
        raise RuntimeError("The graphics driver has no Vulkan support. Update the AMD driver.") from None

    class InstanceInfo(C.Structure):
        _fields_ = [("sType", I), ("pNext", P), ("flags", C.c_uint32), ("app", P), ("layers", C.c_uint32), ("layerNames", P),
                    ("extensions", C.c_uint32), ("extensionNames", P)]

    instance, count = P(), C.c_uint32()
    if vk.vkCreateInstance(C.byref(InstanceInfo(sType=1)), None, C.byref(instance)):
        raise RuntimeError("Vulkan does not start.")
    vk.vkEnumeratePhysicalDevices(instance, C.byref(count), None)
    devices = (P * count.value)()
    vk.vkEnumeratePhysicalDevices(instance, C.byref(count), devices)
    found = []
    for index, device in enumerate(devices):
        raw = C.create_string_buffer(4096)
        vk.vkGetPhysicalDeviceProperties(P(device), raw)
        _, _, vendor, _, kind = struct.unpack_from("<5I", raw.raw)
        if vendor == AMD_VENDOR and kind in (1, 2):  # 1 = built into the processor, 2 = separate card
            found.append((-kind, index, raw.raw[20:276].split(b"\0")[0].decode("utf-8", "replace")))
    vk.vkDestroyInstance(instance, None)
    if not found:
        raise RuntimeError("No AMD card with a Vulkan driver was found.")
    return min(found)[1:]


def load_library(folder: str):
    os.add_dll_directory(folder)
    try:
        lib = C.CDLL(os.path.join(folder, "whisper.dll"))
    except OSError:  # usually vcomp140.dll or msvcp140.dll, which not every PC has
        raise RuntimeError("Microsoft's Visual C++ runtime is missing. Install it from "
                           "https://aka.ms/vs/17/release/vc_redist.x64.exe") from None
    lib.whisper_context_default_params_by_ref.restype = C.POINTER(ContextParams)
    lib.whisper_full_default_params_by_ref.restype = C.POINTER(FullParams)
    # C passes these two structures by value. On 64-bit Windows that is a pointer.
    lib.whisper_init_from_file_with_params.restype = P
    lib.whisper_init_from_file_with_params.argtypes = [S, C.POINTER(ContextParams)]
    lib.whisper_full.argtypes = [P, C.POINTER(FullParams), C.POINTER(F), I]
    lib.whisper_pcm_to_mel.argtypes = [P, C.POINTER(F), I, I]
    lib.whisper_lang_auto_detect.argtypes = [P, I, I, C.POINTER(F)]
    lib.whisper_lang_str.restype = S
    lib.whisper_full_n_segments.argtypes = [P]
    lib.whisper_full_get_segment_text.restype = S
    lib.whisper_full_get_segment_text.argtypes = [P, I]
    lib.whisper_full_n_tokens.argtypes = [P, I]
    lib.whisper_full_get_token_id.argtypes = [P, I, I]
    lib.whisper_full_get_token_p.restype = F
    lib.whisper_full_get_token_p.argtypes = [P, I, I]
    lib.whisper_token_eot.argtypes = [P]
    lib.whisper_is_multilingual.argtypes = [P]
    return lib


class Engine:
    def __init__(self, folder: str, model: str) -> None:
        index, self.card = amd_card()
        os.environ["GGML_VK_VISIBLE_DEVICES"] = str(index)  # before the library loads
        self.lib = lib = load_library(folder)
        log = []
        self._logger = C.CFUNCTYPE(None, I, S, P)(lambda level, text, data: log.append(text or b""))
        lib.whisper_log_set(self._logger, None)
        context = lib.whisper_context_default_params_by_ref()
        context.contents.use_gpu = True
        self.ctx = lib.whisper_init_from_file_with_params(os.fsencode(model), context)
        if not self.ctx:
            raise RuntimeError("The speech model could not be loaded on the card.")
        if b"using Vulkan" not in b"".join(log):
            raise RuntimeError("The card was not used.")  # it would run on the processor, slower than the usual engine
        self.params = lib.whisper_full_default_params_by_ref(1).contents  # 1 = beam search, as on other PCs
        if self.params.strategy != 1 or self.params.language not in (None, b"en"):
            raise RuntimeError("This version of the speech library is not supported.")
        self.params.no_context = True
        self.params.print_progress = False
        self.params.n_threads = 4
        self.hear(bytes(4 * SECOND), None, None)  # the driver prepares itself on first use, which takes seconds
        self.hear(bytes(4 * SECOND), "en", None)
        log.clear()

    def hear(self, audio: bytes, language, prompt) -> dict:
        audio += bytes(max(0, 4 * SECOND * 11 // 10 - len(audio)))  # it ignores recordings under a second
        count = len(audio) // 4
        samples = (F * count).from_buffer_copy(audio)
        lib = self.lib
        if language is None:
            if not lib.whisper_is_multilingual(self.ctx):
                return {"languages": [["en", 1.0]], "segments": []}
            chances = (F * (lib.whisper_lang_max_id() + 1))()
            if lib.whisper_pcm_to_mel(self.ctx, samples, count, 4) or lib.whisper_lang_auto_detect(self.ctx, 0, 4, chances) < 0:
                raise RuntimeError("The language could not be detected.")
            return {"languages": [[lib.whisper_lang_str(i).decode(), p] for i, p in enumerate(chances)], "segments": []}
        self.params.language = language.encode()
        self.params.initial_prompt = prompt.encode() if prompt else None
        if lib.whisper_full(self.ctx, C.byref(self.params), samples, count):
            raise RuntimeError("The recording could not be transcribed on the card.")
        segments, end = [], lib.whisper_token_eot(self.ctx)
        for i in range(lib.whisper_full_n_segments(self.ctx)):
            sure = [lib.whisper_full_get_token_p(self.ctx, i, j) for j in range(lib.whisper_full_n_tokens(self.ctx, i))
                    if lib.whisper_full_get_token_id(self.ctx, i, j) < end]
            segments.append([(lib.whisper_full_get_segment_text(self.ctx, i) or b"").decode("utf-8", "replace"),
                             sum(math.log(max(p, 1e-9)) for p in sure) / len(sure) if sure else 0.0])
        return {"languages": [], "segments": segments}


def main() -> None:
    import msvcrt
    # The library may print. Its text must not end up between the answers.
    answers = os.fdopen(os.dup(1), "wb")
    os.dup2(os.open(os.devnull, os.O_WRONLY), 1)
    msvcrt.setmode(answers.fileno(), os.O_BINARY)
    questions = sys.stdin.buffer

    def answer(value: dict) -> None:
        data = json.dumps(value).encode()
        answers.write(struct.pack("<I", len(data)) + data)
        answers.flush()

    try:
        if sys.argv[1] == "--check":  # after the installation, before there is a model
            card = amd_card()[1]
            load_library(sys.argv[2])
            return answer({"card": card})
        engine = Engine(sys.argv[1], sys.argv[2])
    except (OSError, RuntimeError, AttributeError) as exc:
        return answer({"error": str(exc)[:200]})
    answer({"card": engine.card})
    while len(size := questions.read(4)) == 4:  # ends with the notebook, which closes this pipe
        question = json.loads(questions.read(struct.unpack("<I", size)[0]))
        audio = questions.read(question["bytes"])
        try:
            answer(engine.hear(audio, question["language"], question["prompt"]))
        except RuntimeError as exc:
            answer({"error": str(exc)[:200]})


if __name__ == "__main__":
    main()
