"""Optional speech add-on. Run only on request, using the embedded interpreter.

Safe to run again: it adds only what is missing, such as graphics card support on an older installation.
"""
import hashlib
import os
from pathlib import Path
import shutil
import sys
import subprocess
import tempfile
import urllib.request

PIP = "https://files.pythonhosted.org/packages/81/58/267b69da183283de67d6f1567dca30b7725f556a5a96451a096e426097e4/pip-26.3.1-py3-none-any.whl"
SHA = "5a08f47025d7d2502ca1434017098ba9ad26ab253cbfde8065aa4accc0d22afb"
MIN_VRAM_MB = 4000  # The same limit as hardware.py: less memory cannot hold the large model.
root = Path(__file__).resolve().parent


def pip_install(tmp: Path, lockfile: Path, target: Path) -> None:
    if not lockfile.is_file():
        sys.exit(f"Missing {lockfile.name}; reinstall Verriera Notes.")
    wheel = tmp / "pip.whl"
    if not wheel.is_file():
        urllib.request.urlretrieve(PIP, wheel)
        if hashlib.sha256(wheel.read_bytes()).hexdigest() != SHA:
            wheel.unlink()
            sys.exit("Download verification failed.")
    subprocess.run([
        sys.executable, "-c",
        "import sys, runpy; sys.path.insert(0, sys.argv.pop(1)); runpy.run_module('pip', run_name='__main__')",
        str(wheel), "--isolated", "--disable-pip-version-check", "--no-cache-dir", "install", "--target", str(target),
        "--only-binary=:all:", "--no-compile", "--no-warn-script-location",
        # Every wheel, including transitive dependencies, must match its locked SHA-256.
        "--require-hashes", "-r", str(lockfile),
    ], check=True)


def nvidia_card() -> str:
    """Name of an NVIDIA card with enough memory for the large model, or an empty string."""
    sys.path.insert(0, str(root))
    from verriera_notes.hardware import _detect_nvidia_gpu
    name, vram_mb = _detect_nvidia_gpu()
    return name if vram_mb >= MIN_VRAM_MB else ""


def install_speech(tmp: Path, target: Path) -> None:
    packages = tmp / "packages"
    pip_install(tmp, root / "requirements-voice.txt", packages)
    # Close native libraries before renaming their directory on Windows.
    subprocess.run([sys.executable, "-c",
                    "import sys; sys.path.append(sys.argv[1]); from faster_whisper import WhisperModel",
                    str(packages)], check=True)
    packages.rename(target)


def install_gpu(tmp: Path, target: Path) -> None:
    packages = tmp / "gpu"
    pip_install(tmp, root / "requirements-voice-gpu.txt", packages)
    subprocess.run([sys.executable, "-c",
                    "import ctypes, os, sys; os.add_dll_directory(sys.argv[1]); ctypes.WinDLL('cublas64_12.dll')",
                    str(packages / "nvidia" / "cublas" / "bin")], check=True)
    (target / "nvidia").mkdir(exist_ok=True)
    # cublas goes last: its presence is what marks the library as installed.
    for part in ("cuda_nvrtc", "cublas"):
        if not (target / "nvidia" / part).exists():
            (packages / "nvidia" / part).rename(target / "nvidia" / part)
    for info in packages.glob("nvidia_*.dist-info"):  # NVIDIA's licence texts
        if not (target / info.name).exists():
            info.rename(target / info.name)


def main() -> None:
    # The Store edition's own folder is read-only: there the add-on goes beside the notes.
    home = Path(os.environ.get("VERRIERA_NOTES_VOICE_HOME") or root)
    target = home / "voice"
    for left in home.glob("voice-download-*"):  # an earlier download that was interrupted
        shutil.rmtree(left, ignore_errors=True)
    card = nvidia_card()
    needs_speech = not target.exists()
    needs_gpu = bool(card) and not (target / "nvidia" / "cublas").exists()
    if not needs_speech and not needs_gpu:
        sys.exit("Voice add-on already installed. Restart Verriera Notes.")
    with tempfile.TemporaryDirectory(dir=home, prefix="voice-download-") as folder:
        tmp = Path(folder)
        if needs_speech:
            install_speech(tmp, target)
            print("Voice add-on installed.")
        if needs_gpu:
            print(f"Found {card}. Downloading NVIDIA's library so speech can use it (about 630 MB)...")
            try:
                install_gpu(tmp, target)
            except (OSError, subprocess.CalledProcessError, SystemExit) as exc:
                print(f"Graphics card support was not installed ({exc}).")
                print("Speech recognition still works on the processor. Run this again to retry.")
            else:
                print("Graphics card support installed. For the best transcripts, choose large-v3 under")
                print("Settings, Local Whisper Model (about 3 GB, downloaded once).")
    print("Restart Verriera Notes. The first transcription downloads the speech model.")


if __name__ == "__main__":
    main()
