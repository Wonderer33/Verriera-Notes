# Verriera Notes

Verriera Notes is a Windows notebook for capturing a thought, connecting it to other notes, and drawing out a plan. Write in rooms, follow [[wikilinks]] in a graph, sketch on a canvas, or keep a daily journal. The data lives in Markdown, JSON and attachment files.

## Standalone Windows x64 ZIP

Extract the entire **Verriera-Notes-Standalone-Windows-x64.zip** and double-click **Verriera Notes.exe**. Keep the Files folder next to it. A browser window opens automatically. No Python installation, administrator access or setup download is needed for the notebook. The launcher is unsigned.

Notes are saved in %LOCALAPPDATA%\Verriera Notes\vault. Use **Open Vault Folder** in the tray menu to find them. Replacing the standalone app folder preserves this vault. The standalone app uses port 4187 and keeps its data separate from the original setup-based edition.

Optional local speech recognition requires internet for installation and the first model download. Quit the app from the tray, open Files and run **Add Voice Recognition.cmd**, then restart. This add-on lives in the extracted folder. Voice clips work without the add-on.

## Original setup-based Windows ZIP

1. Install 64-bit Python 3.10 or later. Python 3.12 is the tested version. Enable the Python launcher or add Python to PATH.
2. Extract the whole Windows share ZIP into a writable folder. Run `Setup.cmd` to create a local Python environment. Installation requires internet access. Local speech recognition is optional.
3. Start `Verriera Notes.exe`. The tray menu opens the app or stops the server. The default address is http://127.0.0.1:4177. Run one copy at a time.

Press **Ctrl+K** to search and **Alt+P** to draw over the app. Type **[[** to link notes or **#** to add tags. The first launch creates a short tour in an empty vault.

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
- `server.py` contains the Starlette routes, file formats, import and export code, and optional speech features.
- `launcher/` contains the tray launcher. The in-app pen works without a separate desktop drawing program.
- `tests/` uses temporary vaults and simulated browser storage. Importing the server itself initializes the vault beside the script. Use an isolated copy for experiments.

If you use an AI coding assistant, give it a fresh checkout with sample data. The generated vault index and navigation guide are for your personal notes. Review any content before sending it to an external model.

## Data and privacy

Back up the entire `vault/` folder privately while the app is stopped. For the setup-based edition only, copy it beside the launcher before starting an upgrade. Never publish your working folder. Share packs can include private entries, audio and files. They omit settings and some large files, so use a separate backup.

New installations bind to localhost. Local users and programs on the PC can access the running service. Phone access is optional and uses unencrypted HTTP. Use a trusted private network only. A paired device can read and change the vault. Keep the PIN and QR code private and regenerate the PIN to revoke access.

Local and Auto voice modes use local Whisper or record a clip. Model downloads may be required. Browser dictation and some system voices may use online services. Cloud transcription sends audio to the selected provider. Its key is saved in plain text in `vault/cloud_key.json`. Rich previews are off on new installs. Enabling them contacts external websites and can disclose URLs. Requesting captions may contact YouTube. Previously saved settings are retained.

## License

Verriera Notes is released under the [MIT License](LICENSE). You can use, modify and redistribute it with the license notice. Bundled libraries have their own [notices](THIRD_PARTY_NOTICES.txt). Optional services and downloaded models have separate terms.
