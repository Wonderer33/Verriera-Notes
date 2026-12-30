"""RAM and graphics card detection used to pick a sensible Whisper model."""
from __future__ import annotations

import importlib.util
import os
import shutil
import subprocess
from pathlib import Path
from typing import Any, Dict, Optional, Tuple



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


def _detect_amd_gpu() -> Tuple[str, int]:
    """(name, memory in MB) of the AMD card with the most memory. One built into a processor reports little of its own."""
    if os.name != "nt":
        return "", 0
    best = ("", 0)
    try:
        import ctypes
        import winreg

        class Display(ctypes.Structure):
            _fields_ = [("size", ctypes.c_ulong), ("device", ctypes.c_wchar * 32), ("name", ctypes.c_wchar * 128),
                        ("flags", ctypes.c_ulong), ("id", ctypes.c_wchar * 128), ("key", ctypes.c_wchar * 128)]

        display = Display(size=ctypes.sizeof(Display))
        index = 0
        # Only cards that are in the PC now: the registry also keeps old ones.
        while ctypes.windll.user32.EnumDisplayDevicesW(None, index, ctypes.byref(display), 0):
            index += 1
            if "VEN_1002" not in display.id.upper():
                continue
            memory = 0
            try:
                path = display.key.split("\\Machine\\", 1)[-1]
                with winreg.OpenKey(winreg.HKEY_LOCAL_MACHINE, path) as key:
                    memory = int(winreg.QueryValueEx(key, "HardwareInformation.qwMemorySize")[0]) // (1024 * 1024)
            except (OSError, ValueError, TypeError):
                pass
            if not best[0] or memory > best[1]:
                best = (display.name, memory)
    except Exception:
        pass
    return best


MIN_CARD_MB = 4000  # Less memory cannot hold the large model. A card below it is used only when the user chooses it.
_HW_CACHE: Optional[Dict[str, Any]] = None


def detect_hardware(force: bool = False) -> Dict[str, Any]:
    """Classify the PC into gpu | balanced | light so Verriera Notes adapts features automatically."""
    global _HW_CACHE
    from . import amd_voice
    if _HW_CACHE is not None and not force:
        return _HW_CACHE
    cpu_cores = os.cpu_count() or 2
    ram_gb = _detect_ram_gb()
    gpu_name, vram_mb = _detect_nvidia_gpu()
    amd_name, amd_mb = _detect_amd_gpu()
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
        recommended_model = "large-v3"
        recommended_engine = "local" if whisper_installed else "browser"
    elif amd_mb >= MIN_CARD_MB and amd_voice.installed():
        tier = "gpu"
        recommended_model = "large-v3-turbo"
        recommended_engine = "local" if whisper_installed else "browser"
    elif cpu_cores >= 6 and (ram_gb == 0 or ram_gb >= 10):
        tier = "balanced"
        recommended_model = "small"
        recommended_engine = "browser"
    else:
        tier = "light"
        recommended_model = "base"
        recommended_engine = "record"

    _HW_CACHE = {
        "cpuCores": cpu_cores,
        "ramGb": ram_gb,
        "gpuName": gpu_name,
        "gpuVramMb": vram_mb,
        "amdName": amd_name,
        "amdVramMb": amd_mb,
        "cuda": cuda_ct2,
        "whisperInstalled": whisper_installed,
        "tier": tier,
        "recommendedModel": recommended_model,
        "recommendedEngine": recommended_engine,
    }
    return _HW_CACHE
