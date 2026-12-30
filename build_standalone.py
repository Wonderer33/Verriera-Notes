"""Build a self-contained x64 Windows ZIP after the launcher and frontend builds."""
import hashlib
from pathlib import Path
import re
import subprocess
import sys
import tempfile
import urllib.request
import zipfile

ROOT = Path(__file__).resolve().parent
VERSION = "3.14.11"
RUNTIME = f"python-{VERSION}-embed-amd64.zip"
DIGEST = "52b9775fe08eb7344068fb2ea161482cd78fdccbbe921603271cd60aaaec5964"
OUTPUT = ROOT / "Verriera-Notes-Standalone-Windows-x64.zip"


def build():
    runtime = ROOT / RUNTIME
    if not runtime.exists():
        urllib.request.urlretrieve(f"https://www.python.org/ftp/python/{VERSION}/{RUNTIME}", runtime)
    if hashlib.sha256(runtime.read_bytes()).hexdigest() != DIGEST:
        raise ValueError(f"Bad runtime checksum. Remove {runtime} and retry.")
    with tempfile.TemporaryDirectory(dir=ROOT) as temp:
        stage = Path(temp)
        packages = stage / "packages"
        lockfile = ROOT / "requirements-standalone.txt"
        pip_cmd = [
            sys.executable, "-m", "pip", "--disable-pip-version-check", "install",
            "--only-binary=:all:", "--no-compile", "--ignore-installed", "--no-warn-script-location",
            "--python-version", "3.14", "--target", str(packages),
        ]
        if lockfile.is_file():
            # Enforce full wheel SHA-256 verification when hash lockfile is present.
            pip_cmd += ["--require-hashes", "-r", str(lockfile)]
        else:
            raise FileNotFoundError(
                f"Missing {lockfile.name}. Provide a --require-hashes lockfile before building standalone releases."
            )
        subprocess.run(pip_cmd, check=True)
        archive = stage / OUTPUT.name
        with zipfile.ZipFile(archive, "w", zipfile.ZIP_DEFLATED) as out:
            out.write(ROOT / "Verriera Notes.exe", "Verriera Notes.exe")
            for name in ("server.py", "LICENSE", "THIRD_PARTY_NOTICES.txt",
                         "Add Voice Recognition.cmd", "install_voice.py", "requirements-voice.txt",
                         "requirements-voice-gpu.txt"):
                out.write(ROOT / name, "Files/" + name)
            for path in sorted((ROOT / "verriera_notes").rglob("*.py")):
                out.write(path, "Files/" + path.relative_to(ROOT).as_posix())
            dist = ROOT / "app" / "dist"
            assets = re.findall(r'"/(assets/index-[\w-]+\.(?:css|js))"', (dist / "index.html").read_text("utf8"))
            if len(assets) != 2:
                raise ValueError("Expected two frontend bundles")
            for name in ["index.html", "manifest.json", "favicon.svg", "icon-192.png",
                         "icon-512.png", "sw.js", "pcm-worklet.js", *assets]:
                out.write(dist / name, "Files/app/dist/" + name)
            packed = {name.removeprefix("Files/app/dist/") for name in out.namelist()}
            missing = [path.name for path in dist.rglob("*") if path.is_file() and path.relative_to(dist).as_posix() not in packed]
            if missing:
                raise ValueError(f"Frontend files left out of the ZIP: {missing}")
            with zipfile.ZipFile(runtime) as embedded:
                for name in embedded.namelist():
                    if not name.endswith(("._pth", ".cat")):
                        out.writestr("Files/python/" + name, embedded.read(name))
            out.writestr("Files/python/python314._pth", "python314.zip\n.\npackages\n../voice\n")
            for path in packages.rglob("*"):
                rel = path.relative_to(packages)
                if path.is_file() and rel.parts[0] not in ("bin", "Scripts"):
                    out.write(path, "Files/python/packages/" + rel.as_posix())
        archive.replace(OUTPUT)
    print(OUTPUT, hashlib.sha256(OUTPUT.read_bytes()).hexdigest())


if __name__ == "__main__":
    build()
