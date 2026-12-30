"""Optional speech add-on. Run only on request, using the embedded interpreter.

Safe to run again: it adds only what is missing, such as graphics card support on an older installation.
"""
import hashlib
import json
import os
from pathlib import Path
import shutil
import sys
import subprocess
import tempfile
import urllib.request
import zipfile

PIP = "https://files.pythonhosted.org/packages/81/58/267b69da183283de67d6f1567dca30b7725f556a5a96451a096e426097e4/pip-26.3.1-py3-none-any.whl"
SHA = "5a08f47025d7d2502ca1434017098ba9ad26ab253cbfde8065aa4accc0d22afb"
# whisper.cpp built with Vulkan, for AMD cards: https://www.nuget.org/packages/Whisper.net.Runtime.Vulkan/1.9.6
AMD_ENGINE = "https://api.nuget.org/v3-flatcontainer/whisper.net.runtime.vulkan/1.9.6/whisper.net.runtime.vulkan.1.9.6.nupkg"
AMD_SHA = "d2fcb589269d1a70ae164f1402adba977aad3504579dfb50fe993674527be11e"
AMD_LICENCE = """whisper.cpp and ggml: Copyright (c) 2023-2026 The ggml authors
Whisper.net: Copyright (c) Sandro Hanea

MIT License

Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated
documentation files (the "Software"), to deal in the Software without restriction, including without limitation the
rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit
persons to whom the Software is furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or substantial portions of the
Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE
WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR
COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR
OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
"""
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


def amd_card() -> tuple:
    """(name, memory in MB) of an AMD card, or ("", 0)."""
    sys.path.insert(0, str(root))
    from verriera_notes.hardware import _detect_amd_gpu
    return _detect_amd_gpu()


def install_amd(tmp: Path, target: Path) -> None:
    package, engine = tmp / "amd.zip", tmp / "amd"
    urllib.request.urlretrieve(AMD_ENGINE, package)
    if hashlib.sha256(package.read_bytes()).hexdigest() != AMD_SHA:
        sys.exit("Download verification failed.")
    engine.mkdir()
    with zipfile.ZipFile(package) as content:
        for name in content.namelist():
            if name.startswith("build/win-x64/") and name.endswith(".dll"):
                (engine / name.rsplit("/", 1)[1]).write_bytes(content.read(name))
    (engine / "LICENSE.txt").write_text(AMD_LICENCE, encoding="utf-8")
    # Loads it once in a process of its own, so a driver without Vulkan is found now.
    checked = subprocess.run([sys.executable, str(root / "verriera_notes" / "amd_worker.py"), "--check", str(engine)],
                             stdout=subprocess.PIPE, timeout=60)
    answer = json.loads(checked.stdout[4:] or b"{}")
    if "card" not in answer:
        raise OSError(answer.get("error", "The engine does not start on this PC."))
    engine.rename(target / "amd")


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
    amd, amd_mb = amd_card()
    needs_amd = bool(amd) and not (target / "amd" / "whisper.dll").exists()
    if not needs_speech and not needs_gpu and not needs_amd:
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
        if needs_amd:
            print(f"Found {amd}. Downloading the speech engine for AMD cards (about 40 MB)...")
            try:
                install_amd(tmp, target)
            except (OSError, subprocess.SubprocessError, zipfile.BadZipFile, ValueError, SystemExit) as exc:
                print(f"AMD graphics card support was not installed. {exc}")
                print("Speech recognition still works on the processor. Run this again to retry.")
            else:
                print("AMD graphics card support installed.")
                if amd_mb >= MIN_VRAM_MB:
                    print("For better transcripts, choose large-v3-turbo under Settings, Voice, Local Whisper Model")
                    print("(about 570 MB, downloaded once).")
                else:
                    print("This card is built into the processor. To use it, choose it under Settings, Voice.")
    print("Restart Verriera Notes. The first transcription downloads the speech model.")


if __name__ == "__main__":
    main()
