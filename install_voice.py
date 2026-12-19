"""Optional speech add-on. Run only on request, using the embedded interpreter."""
import hashlib
from pathlib import Path
import sys
import subprocess
import tempfile
import urllib.request

PIP = "https://files.pythonhosted.org/packages/81/58/267b69da183283de67d6f1567dca30b7725f556a5a96451a096e426097e4/pip-26.3.1-py3-none-any.whl"
SHA = "5a08f47025d7d2502ca1434017098ba9ad26ab253cbfde8065aa4accc0d22afb"
root = Path(__file__).resolve().parent
target = root / "voice"
lockfile = root / "requirements-voice.txt"
if target.exists():
    sys.exit("Voice add-on already installed. Restart Verriera Notes.")
if not lockfile.is_file():
    sys.exit(f"Missing {lockfile.name}; reinstall Verriera Notes.")
with tempfile.TemporaryDirectory(dir=root) as tmp:
    wheel = Path(tmp) / "pip.whl"
    urllib.request.urlretrieve(PIP, wheel)
    if hashlib.sha256(wheel.read_bytes()).hexdigest() != SHA:
        sys.exit("Download verification failed.")
    packages = Path(tmp) / "packages"
    subprocess.run([
        sys.executable, "-c",
        "import sys, runpy; sys.path.insert(0, sys.argv.pop(1)); runpy.run_module('pip', run_name='__main__')",
        str(wheel), "--isolated", "--disable-pip-version-check", "install", "--target", str(packages),
        "--only-binary=:all:", "--no-compile", "--no-warn-script-location",
        # Every wheel, including transitive dependencies, must match its locked SHA-256.
        "--require-hashes", "-r", str(lockfile),
    ], check=True)
    # Close native libraries before renaming their directory on Windows.
    subprocess.run([sys.executable, "-c",
                    "import sys; sys.path.append(sys.argv[1]); from faster_whisper import WhisperModel",
                    str(packages)], check=True)
    packages.rename(target)
print("Voice add-on installed. Restart Verriera Notes. First transcription downloads the model.")
