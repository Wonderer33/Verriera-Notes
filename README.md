# Verriera Notes

Verriera Notes is a local-first notebook for capturing a thought, connecting it to other notes, and drawing out a plan. Write in rooms, follow [[wikilinks]] in a graph, sketch on a canvas, or keep a daily journal. The data lives in Markdown, JSON and attachment files.

**[Download for Windows](https://github.com/Wonderer33/Verriera-Notes/releases/latest)** (latest release). The ready-made downloads are for **Windows x64**. **macOS and Linux** support is experimental: you can run it from source, see [macOS and Linux](#macos-and-linux-run-from-source).

## Standalone Windows x64 ZIP

Extract the entire **Verriera-Notes-Standalone-Windows-x64.zip** and double-click **Verriera Notes.exe**. Keep the Files folder next to it. A browser window opens automatically. No Python installation, administrator access or setup download is needed for the notebook. The launcher is unsigned.

Notes are saved in %LOCALAPPDATA%\Verriera Notes\vault. Use **Open Vault Folder** in the tray menu to find them. Replacing the standalone app folder preserves this vault. The standalone app uses port 4187 and keeps its data separate from the original setup-based edition.

Optional local speech recognition requires internet for installation and the first model download. Quit the app from the tray, open Files and run **Add Voice Recognition.cmd**, then restart. This add-on lives in the extracted folder. Voice clips work without the add-on.

## Original setup-based Windows ZIP

1. Install 64-bit Python 3.10 or later. Python 3.12 is the tested version. Enable the Python launcher or add Python to PATH.
2. Extract the whole Windows share ZIP into a writable folder. Run `Setup.cmd` to create a local Python environment. Installation requires internet access. Local speech recognition is optional.
3. Start `Verriera Notes.exe`. The tray menu opens the app or stops the server. The default address is http://127.0.0.1:4177. Run one copy at a time.

Press **Ctrl+K** to search and **Alt+P** to draw over the app. Type **[[** to link notes or **#** to add tags. The first launch creates a short tour in an empty vault.

## macOS and Linux (run from source)

**Experimental.** The app is a Python server (Starlette) plus a React interface that runs in your browser, so it is designed to run on macOS and Linux too, but it has not been tested on them yet. There is no installer, tray launcher or standalone ZIP for these systems. Please open an issue if something breaks.

You need Python 3.10 or later and Node.js 20 or later. From the project folder:

~~~bash
python3 -m venv .venv
.venv/bin/pip install -r requirements.txt
npm --prefix app ci
npm --prefix app run build
.venv/bin/python server.py
~~~

Then open http://127.0.0.1:4177. Stop the server with Ctrl+C. Notes are saved in `vault/` inside the project folder; to keep them elsewhere, set `VERRIERA_NOTES_DATA` to another folder and the vault is created inside it.

Optional local speech recognition: `.venv/bin/pip install faster-whisper==1.2.1`. It runs on the CPU (NVIDIA GPUs are used on Linux when CUDA is installed). Voice clips, browser dictation and cloud transcription work without it.

Differences from Windows: the cloud transcription key is stored in plain text in `vault/cloud_key.json` (Windows encrypts it for your user account), and the external screen pen program is Windows-only. The in-app pen works everywhere.

## Voice languages

Transcription accepts every language Whisper supports (about 100). Pick one under **Settings → Default Language**, or use the language chip next to the voice button to switch between Auto, English and your interface language. What **Auto-detect** does depends on the voice engine:

| Engine | Auto-detect |
|---|---|
| Local Whisper | Chooses between English and the interface language, which keeps mixed-language dictation (for example English and Bulgarian) accurate. With an English interface it detects any language. |
| Cloud (Groq or OpenAI) | The provider detects the language. |
| Browser live dictation | Listens in English. Pick a language to dictate in anything else. |

A language you pick explicitly is used by all three engines.

Two limits: the English-only Whisper models (`base.en`, `small.en`, marked "English only" in Settings) transcribe only English, so pick a multilingual model such as `base` or `small` for other languages. Browser live dictation supports whichever languages your browser's speech service offers.

Local Whisper recording stops after five minutes. For longer audio files, only the first five minutes are transcribed. Split longer files into shorter clips for a complete transcript.

## Build from source

Use Windows x64, PowerShell, 64-bit Python 3.12 and Node.js 24 with npm. From the project root, run these commands individually and stop if any fails.

~~~powershell
.\Setup.cmd
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\build_exe.ps1
npm.cmd --prefix app ci
npm.cmd --prefix app run build
.\.venv\Scripts\python.exe -m unittest discover -s tests -v
node tests/frontend.cjs
.\StartVerrieraNotes.cmd
~~~

The launcher build uses the Windows .NET Framework C# compiler and regenerates the icons before the web build. To run without the launcher, build the web interface, run `.\.venv\Scripts\python.exe server.py` and open the local address above. For UI development, run `npm.cmd --prefix app run dev` alongside the server. Vite proxies API requests to port 4177.

To build the standalone ZIP after compiling the launcher and frontend, run `.\.venv\Scripts\python.exe build_standalone.py`. The script downloads the official Python embeddable runtime, verifies its checksum and includes the required packages.

To create the original setup-based Windows ZIP after building both parts, run `powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\build_share_zip.ps1`. Build from a clean checkout. Inspect the archive before distributing it.

## Working on the code

- `app/src/` contains the React and TypeScript interface. `api.ts` defines the client requests.
- `server.py` starts the server. The backend lives in the `verriera_notes/` package:
  - `config.py` holds paths and limits, `helpers.py` small text and file helpers, and `settings.py` user settings.
  - `vault.py` reads and writes rooms, memos, notes, daily notes and canvases. `graph.py` builds the graph, stats and search. `seed.py` creates the first-run tour.
  - `voice.py` (local Whisper), `cloud_voice.py` (Groq and OpenAI) and `hardware.py` handle speech. `web_fetch.py` fetches link previews and YouTube captions.
  - `security.py` holds phone pairing and the request checks. `api/` contains the HTTP handlers by feature, and `app.py` wires up the routes.
- `launcher/` contains the tray launcher. The in-app pen works without a separate desktop drawing program.
- `tests/` uses temporary vaults and simulated browser storage. Importing the server itself initializes the vault beside the script. Use an isolated copy for experiments.

If you use an AI coding assistant, give it a fresh checkout with sample data. The generated vault index and navigation guide are for your personal notes. Review any content before sending it to an external model.

## Data and privacy

**Storage and recovery.** Saved notes live in the PC vault. Unsynced Stream entries live only in the current browser until Sync succeeds. When entries are pending, use **Download copy** before clearing site data or changing browsers. The recovery file can be imported through Share after a loss. It contains entry text and attachment references, not the attachment files. A damaged queue is downloaded as raw JSON for manual recovery. Browser persistence is requested where available and does not prevent deliberate deletion. Home checkmarks are merged into `vault/home-checks.json` when you open Home online. Existing vault values take priority over older browser data.

**Settings → Vault & Integrations** shows the browser storage estimate and persistence status. On the host PC it also shows the vault size and backup location. While the server runs, it checks at startup and hourly for a missing daily backup. It keeps seven daily ZIPs in `verriera-backups/` beside the vault. **Back up now** makes an additional copy that stays until you delete it. Backups contain private data in unencrypted ZIPs. They exclude the cloud key and pairing credentials. Keep a separate copy on another drive.

**Restore** by stopping the app, preserving the existing vault under a different name, and extracting the ZIP's `vault/` folder to the original location. Restart, check your notes, then reconfigure any cloud key and pair your devices again.

Back up the entire `vault/` folder privately while the app is stopped. For the setup-based edition only, copy it beside the launcher before starting an upgrade. Never publish your working folder. Share packs can include private entries, audio and files. They omit settings and some large files, so use a separate backup.

New installations bind to localhost. Local users and programs on the PC can access the running service. Phone access is optional and uses unencrypted HTTP. Use a trusted private network only. A paired device can read and change the vault. Keep the PIN and QR code private and regenerate the PIN to revoke access.

Local and Auto voice modes use local Whisper or record a clip. Model downloads may be required. Browser dictation and some system voices may use online services. Cloud transcription sends audio to the selected provider. On Windows its key is encrypted for your user account with DPAPI in `vault/cloud_key.json`; on macOS and Linux it is saved there in plain text. Rich previews are off on new installs. Enabling them contacts external websites and can disclose URLs. Requesting captions may contact YouTube. Previously saved settings are retained.

## License

Verriera Notes is released under the [MIT License](LICENSE). You can use, modify and redistribute it with the license notice. Bundled libraries have their own [notices](THIRD_PARTY_NOTICES.txt). Optional services and downloaded models have separate terms.
