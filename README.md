# Verriera Notes

Verriera Notes is a local-first notebook for capturing a thought, connecting it to other notes, and drawing out a plan. Write in rooms, follow [[wikilinks]] in a graph, sketch on a canvas, or keep a daily journal. The data lives in Markdown, JSON and attachment files.

**[Download for Windows](https://github.com/Wonderer33/Verriera-Notes/releases/latest)** (latest release). The ready-made downloads are for **Windows x64**. **macOS and Linux** support is experimental: you can run it from source, see [macOS and Linux](#macos-and-linux-run-from-source).

Already using Verriera Notes? See [Updating to a new version](#updating-to-a-new-version-your-notes-stay-safe). Your notes are kept.

## Standalone Windows x64 ZIP

Extract the entire **Verriera-Notes-Standalone-Windows-x64.zip** and double-click **Verriera Notes.exe**. Keep the Files folder next to it. A browser window opens automatically. No Python installation, administrator access or setup download is needed for the notebook. The launcher is unsigned.

Notes are saved in %LOCALAPPDATA%\Verriera Notes\vault. Use **Open Vault Folder** in the tray menu to find them. Replacing the standalone app folder preserves this vault. The standalone app uses port 4187 and keeps its data separate from the original setup-based edition.

Optional local speech recognition requires internet for installation and the first model download. Quit the app from the tray, open Files and run **Add Voice Recognition.cmd**, then restart. This add-on lives in the extracted folder. Voice clips work without the add-on. On a PC with an NVIDIA card (4 GB of memory or more) the add-on also installs NVIDIA's cuBLAS library, about 630 MB, so Whisper runs on the card. Then choose `large-v3` under **Settings → Local Whisper Model** for the best transcripts. If you installed the add-on before this was included, run **Add Voice Recognition.cmd** again to add it. On a PC with an AMD card the add-on also installs a speech engine for it ([whisper.cpp](https://github.com/ggml-org/whisper.cpp) with Vulkan, about 40 MB). A card with 4 GB of memory or more is then used by itself, and `large-v3-turbo` is a good model for it. A Radeon built into the processor is used only when you choose it under **Settings → Voice → Speech runs on**. If the card or its driver fails, the processor takes over and no recording is lost. With a strong card (about 6 GB of memory or more) you can turn on **Live text** in the same place, so words appear while you speak. The Microsoft Store edition has no such file: there, press **Download** under **Settings → Voice**. It puts the add-on in `%USERPROFILE%\Verriera Notes\voice`, beside your notes.

## Original setup-based Windows ZIP

1. Install 64-bit Python 3.10 or later. Python 3.12 is the tested version. Enable the Python launcher or add Python to PATH.
2. Extract the whole Windows share ZIP into a writable folder. Run `Setup.cmd` to create a local Python environment. Installation requires internet access. Local speech recognition is optional.
3. Start `Verriera Notes.exe`. The tray menu opens the app or stops the server. The default address is http://127.0.0.1:4177. Run one copy at a time.

Use **Room menu → More → Original files (.zip)** for a file-preserving export. It contains the room definition, the original Markdown files of its entries and notes, its canvases, and the audio and attachments they use. To bring it back, here or on another PC, open **Share & Import** from the search box (**Ctrl+K**), choose **Import Pack** and pick the ZIP. You first see what it would add. An import never changes or replaces what is already in the vault: entries, notes and canvases that differ from yours are listed, and you can add the ZIP's versions as copies. Unsafe or damaged files are left out. A ZIP can be up to 500 MB, with files of up to 25 MB each. The single Markdown export combines entries for reading. Fork copies stream entries with new IDs and a new room, remaps replies within the room and keeps wikilinks and custom metadata. Links keep their original targets, so a link outside the room still needs its destination.

New entries record their source in frontmatter. Search for values such as `lan-memo` or `obsidian-import`. Daily files use `daily-entry`. The browser stores unsent drafts and queued entries locally. Return to the same address, room and browser to recover them. Failed voice clips can be retried or discarded there. If the browser restricts microphone access on HTTP, use an audio file. Keep the app open until recording stops.

**One writer per vault.** A local file lock prevents a second server on this computer. When using OneDrive or Dropbox, quit Verriera and let both PCs finish syncing before opening the other copy. A local lock cannot coordinate separate PCs, so each running PC also keeps a small file with its computer name and a last-seen time in the vault's hidden `.verriera-writers` folder. If another PC had the synced vault open in the last five minutes, the app shows a warning naming it. The file is removed when Verriera quits and ignored after five minutes without an update, so a crash never blocks the vault. It is a warning only and is left out of backups.

Press **Ctrl+K** to search and **Alt+P** to draw over the app. Type **[[** to link notes or **#** to add tags. The first launch creates a short tour in an empty vault.

## To-do lists

Any section can have its own to-do list, and none has to. Right-click a section in the sidebar and choose **Add a to-do list**, or tick **Use as this section's to-do list** when you create or edit a room. A room named "to do list" is recognized by itself.

- Type a task and press **Enter**. Press **Shift+Enter** for more lines: the first line becomes the title of the list and the rest are its tasks.
- Tags are optional. **Hot** tasks come first. **Daily** tasks also show in the Daily Routine on Home and open again every day. **Horizon** tasks are for later and stay in the list.
- Home shows one small box per section with open tasks. Clear **Show on Home** in a list to keep that section's tasks off Home.

Tasks are ordinary Markdown checkboxes, such as `- [ ] Do backtest #hot`, so checkboxes in the section's other rooms are in the list too.

## Docs

**Docs** is for longer writing. The gear at the top right of a document holds its page settings, saved on each device: where the page numbers go (bottom center to begin with, or none), whether they show the total or skip the first page, one page or two side by side, text size, typeface and the spelling check.

- **Footnotes:** press **Ctrl+Alt+F**, use the toolbar button, or right-click and choose **Insert**. The note opens at the foot of the page and the numbers follow the text by themselves. **Esc** goes back to where you were.
- Footnotes and page numbers are kept in Word files. When you print or save as PDF, the footnotes are listed at the end of the document. In the Markdown file they use the common `[^1]` form.

## Canvas

Select shapes and press **Ctrl+C**, then **Ctrl+V** on the same canvas or another one. They stay shapes you can move and edit, and the arrows between them stay connected. The copied text is JSON, so an AI assistant can also write shapes for you to paste: `{"nodes": [{"id": "a", "type": "ellipse", "x": 0, "y": 0, "w": 200, "h": 120, "text": "Idea"}]}`.

Double-click a shape to edit its text. A toolbar appears with the typeface, size, bold, italic, underline, colour, alignment and spacing for all the text of that shape.

## Second Brain

**Brain** puts everything you write on one map. Each colour is a section, each dot is something you wrote, and a bright line joins two ideas you connected.

- Click a dot to read it beside the map. **Open** takes you to where it is stored, and **Connect to…** links it to another entry, note, doc, canvas or room.
- **View** sets what the map shows, how far apart things are and how it looks.
- Notes save themselves while you write.

### For your AI

This is optional. If you want an AI assistant to know what you are working on, you can choose **For your AI** in Brain, write a few lines about yourself and your goals, and pick the sections it may read. Then copy the text into a chat or save it as a file. Verriera Notes sends nothing by itself, but an online AI receives whatever you paste into it.

An AI app that can read files on your computer can use the vault folder directly. Ask it to start with `AGENTS.md`. Your own introduction is in `ABOUT-ME.md`.

## Updating to a new version (your notes stay safe)

You never need to delete or re-create your notes to update. The app and your notes are stored separately: you replace the app and keep the notes.

To hear about new versions, turn on **Settings → General → Tell me about new versions**. It is off to begin with, and your version number is shown in the same place. The Microsoft Store edition is updated by the Store.

New to GitHub? The downloads are on the [Releases page](https://github.com/Wonderer33/Verriera-Notes/releases/latest). Scroll to **Assets** at the bottom of the newest release and click the ZIP to download it. You do not need a GitHub account.

**Before you start (recommended):** in the app, open **Settings → Vault & Integrations** and press **Back up now**. This makes an extra ZIP of all your notes that stays until you delete it.

### Standalone Windows ZIP (a `Verriera Notes.exe` with a `Files` folder next to it)

1. Quit the old version. Right-click the Verriera Notes icon in the system tray, near the clock, and choose **Quit Verriera Notes**.
2. Download **Verriera-Notes-Standalone-Windows-x64.zip** from the latest release. Extract the whole ZIP into a **new, empty folder**. Do not extract it over the old folder.
3. Your notes are already safe. This edition keeps them in `%LOCALAPPDATA%\Verriera Notes\vault`, outside the app folder, so the new version finds them by itself. To see them, paste `%LOCALAPPDATA%\Verriera Notes` into the File Explorer address bar.
4. Optional, to save time: if you installed voice recognition, copy the `Files\voice` folder from the old folder into the new `Files` folder, so you do not have to install it again. If you have a `Files\phone-https.txt`, copy it too.
5. Open **Verriera Notes.exe** from the new folder. If a desktop, taskbar or startup shortcut points to the old folder, change it to the new one.
6. Check that your notes are all there. Then you can delete the old folder.

### Setup-based Windows ZIP (the one with `Setup.cmd`)

This edition keeps your notes **inside** the app folder, in a folder named `vault`. Step 3 is the one that matters.

1. Quit the old version from the tray icon (**Quit Verriera Notes**).
2. Download **Verriera-Notes-Share.zip** from the latest release and extract it into a **new, empty folder**.
3. **Copy the `vault` folder** from the old folder into the new folder, next to `Verriera Notes.exe`. Copy it, do not move it, so the old folder stays as a spare copy.
4. In the new folder, double-click `Setup.cmd` once, then start `Verriera Notes.exe`.
5. Check that your notes are all there. Then you can delete the old folder.

**Seeing starter notes instead of yours?** If the app opens with a strip saying **This is a new vault with starter notes**, it did not find your notes, and they are still in the old folder. Quit Verriera Notes, replace the new `vault` folder with the one from your old folder (step 3 above), then start it again. The strip also appears the first time anyone uses the app. Press **Got it** to close it for good.

### On your phone

After the PC is updated, refresh the page on your phone, or tap **Update ready → Refresh** when it appears. If you added the app to your home screen, close it and open it again. You do not need to pair again unless the PC's address changed, you made a new PIN, or the phone was unused for 30 days.

### Running from source with Git

Quit the app, then run these in the project folder and start the app again:

~~~bash
git pull
npm --prefix app ci
npm --prefix app run build
~~~

Your `vault/` folder is not tracked by Git, so `git pull` does not touch your notes.

### If something looks wrong

Do not delete anything. Quit the new version and start `Verriera Notes.exe` from the old folder again; your notes are untouched. To restore from a backup ZIP, see **Restore** under [Data and privacy](#data-and-privacy).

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

## Interface languages

English, Bulgarian, Spanish, Russian, German, French, Italian, Brazilian Portuguese and Polish. Choose one under **Settings → General → Interface Language**. Your own writing is never translated.

**The translations are made with AI, and corrections are welcome.** If you are a native speaker and something sounds wrong or unnatural, please [open an issue](https://github.com/Wonderer33/Verriera-Notes/issues) with the text you see and what it should say, or edit the file and send a pull request. French, Italian, Portuguese and Polish are in `app/src/lib/locales/`, the other languages in `app/src/lib/i18n.ts`, and the starter guide in `app/src/lib/starterText.ts`.

## Voice languages

When speech to text is set up, a microphone appears beside the places you write: tasks, routines, notes, documents, the calendar and more. It adds what you say to the text and keeps no audio. Without speech to text these buttons are hidden, and Stream can still save a voice clip.

Transcription accepts every language Whisper supports (about 100). Pick one under **Settings → Default Language**, or click the language button next to the microphone. **Retry** on a voice entry offers the same list. What **Auto-detect** does depends on the voice engine:

| Engine | Auto-detect |
|---|---|
| Local Whisper | Chooses between the languages under **Settings → Languages I speak**, which keeps short phrases and mixed-language dictation (for example English and Bulgarian) accurate. With none added, it chooses between English and the interface language, or any language when the interface is English. |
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

To build the Microsoft Store package from the standalone ZIP, run `powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\build_store.ps1`. For a submission, pass `-Identity`, `-Publisher` and `-PublisherName` with the values from Partner Center. The Store edition keeps its notes in `%USERPROFILE%\Verriera Notes`, uses port 4197 and comes without the voice recognition add-on.

To create the original setup-based Windows ZIP after building both parts, run `powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\build_share_zip.ps1`. Build from a clean checkout. Inspect the archive before distributing it.

## Working on the code

- `app/src/` contains the React and TypeScript interface. `api.ts` defines the client requests.
- `server.py` starts the server. The backend lives in the `verriera_notes/` package:
  - `config.py` holds paths and limits, `helpers.py` small text and file helpers, and `settings.py` user settings.
  - `vault.py` reads and writes rooms, memos, notes, daily notes and canvases. `graph.py` builds the graph, stats and search. `seed.py` creates the first-run tour.
  - `voice.py` (local Whisper), `transcription.py` (durable background local transcription queue), `cloud_voice.py` (Groq and OpenAI) and `hardware.py` handle speech. `web_fetch.py` fetches link previews and YouTube captions.
  - `security.py` holds phone pairing, vault/pairing scoping and the request checks. `api/` contains the HTTP handlers by feature, and `app.py` wires up the routes.
- `launcher/` contains the tray launcher. The in-app pen works without a separate desktop drawing program.
- `tests/` uses temporary vaults and simulated browser storage. Importing the server itself initializes the vault beside the script. Use an isolated copy for experiments.

If you use an AI coding assistant, give it a fresh checkout with sample data. The generated vault index and navigation guide are for your personal notes. Review any content before sending it to an external model.

## Data and privacy

In short: your notes stay on your PC. See the [privacy policy](PRIVACY.md) for every feature that goes online.

**Storage and recovery.** Saved notes live in the PC vault. After the first online setup (and pairing on a phone), the browser keeps a versioned app shell and a searchable snapshot in IndexedDB so the app can cold-open offline and show your rooms and notes right away. Pressing **Drop** or stopping a voice recording commits the entry (and audio blob, including recoverable chunks during capture) into IndexedDB immediately — even when the PC is unreachable. Once the PC receives a voice recording, it saves the audio durably in the vault and queues local Whisper transcription in the background; unfinished jobs resume automatically after a server restart, and transcripts stay separate from your typed text and manual transcript corrections. Browser storage is isolated by vault and pairing ID so entries are never sent silently to a different vault or revoked pairing. When entries are pending, use **Download copy** before clearing site data or changing browsers. Browsers cannot guarantee sending after the app is closed on mobile; unsynced items resume automatically on next launch. Clearing browser storage removes local-only entries and audio. Browser persistence is requested where available and does not prevent deliberate deletion. Home checkmarks are merged into `vault/home-checks.json` when you open Home online. Existing vault values take priority over older browser data.

**Settings → Vault & Integrations** shows the browser storage estimate and persistence status. On the host PC it also shows the vault size and backup location. While the server runs, it checks at startup and hourly for a missing daily backup. It keeps seven daily ZIPs in `verriera-backups/` beside the vault. **Back up now** makes an additional copy that stays until you delete it. Backups contain private data in unencrypted ZIPs. They exclude the cloud key and pairing credentials. Keep a separate copy on another drive.

**Restore** by stopping the app, preserving the existing vault under a different name, and extracting the ZIP's `vault/` folder to the original location. Restart, check your notes, then reconfigure any cloud key and pair your devices again.

Back up the entire `vault/` folder privately while the app is stopped. For the setup-based edition only, copy it beside the launcher before starting an upgrade. Never publish your working folder. Share packs can include private entries, audio and files. They omit settings and some large files, so use a separate backup.

New installations bind to localhost and work fully as a desktop app without Tailscale, a cloud account, an NVIDIA GPU, or any paid service. Optional local Whisper falls back to CPU when there is no supported NVIDIA or AMD card (slower on large models; `base` or `small` is recommended on CPU).

### Phone connectivity modes (Tailscale is optional)

Local users and programs on the PC can access the running desktop service. A paired phone can read and change the vault, so keep the PIN and QR code private. Making a new PIN in Settings disconnects every paired device at once; there is no way to disconnect just one. A device you use stays paired, and one left unused for 30 days asks for the PIN again. After 50 wrong PINs in an hour, pairing pauses until the hour passes or you make a new PIN; devices that are already paired keep working.

| Mode | Setup | Text capture & sync | Offline queue (tab open) | Native recorder / audio file + PC Whisper | Direct browser mic | Offline cold launch & installable PWA | Away from home |
| --- | --- | --- | --- | --- | --- | --- | --- |
| **1. Standard local Wi-Fi (HTTP)** | Enable Phone Access, scan QR + PIN on same Wi-Fi | Yes | Yes | Yes (`<input capture>` / file picker) | No (browser security) | No (requires HTTPS) | No |
| **2. Optional trusted HTTPS** | `phone-https.txt` + your own trusted TLS proxy on this PC → port `4188` only | Yes | Yes | Yes | Yes | Yes | LAN only (unless routed privately) |
| **3. Optional Tailscale HTTPS** | Tailscale + `phone-https.txt` + `tailscale serve` → `4188` | Yes | Yes | Yes | Yes | Yes | Yes (private tailnet) |

On Android Chrome/Brave and iOS Safari over ordinary HTTP LAN addresses:
- Direct `getUserMedia` microphone capture, Service Workers, offline cold launches from the home-screen icon, and full installable PWAs are blocked by browser security rules (not a Verriera limitation). Do **not** disable TLS validation or rely on unsafe browser flags.
- Tapping **Voice** on plain HTTP opens the device's native recorder or audio picker (`<input type="file" accept="audio/*" capture>`), and the separate **Audio file** button lets you select any existing recording (`.m4a`, `.mp4`, `.aac`, `.3gp`, `.amr`, `.ogg`, `.opus`, `.wav`, `.flac`, `.mp3`, `.webm`). Uploaded recordings still save durably with any typed text and trigger local Whisper background transcription on the PC.
- Never forward an external proxy to the privileged desktop port (`4177` / `4187`). Forward only to the dedicated phone listener (`4188`).
- For mode 2, put the address phones open, such as `notes.example.home:8443`, in `phone-https.txt` (leave out the port if it is 443), then restart. The proxy must run on this PC and pass the original `Host` header on. Port 4188 is open only while this file exists. A mistake in the file turns phone access off and Settings says so.

**The easy way to start:** press **Sync** at the top left. Until a device is connected, it opens the steps for connecting one. Your notes stay on the PC: a phone or laptop opens them in its browser, so do not install the app there too.

### If the phone does not connect

1. After turning on Phone Access, restart Verriera: right-click its icon near the clock and choose **Restart Server**. The QR code appears only when the PC is ready for it.
2. Put both devices on the same Wi-Fi, not a guest network. Pause any VPN and try again.
3. In Windows, set the Wi-Fi network to **Private**, and allow Verriera Notes (it may be listed as Python) on private networks in Windows Firewall.
4. If it worked before, the router may have given the PC a new address. Scan the QR code again. To stop this from happening, reserve an address for the PC in your router's settings. Browsers keep unsent entries with the old address, so if some were waiting, give the PC its old address back in the router and open the old page to send them.

### When the PC is off

You can keep reading and writing entries on the phone while the page is open. They are saved on the phone, sent when the PC answers again, and shown as waiting until then. If the same entry changed on both devices, you choose which version to keep. Notes, canvases and documents need the PC to save. If one of them was changed on another device after you opened it, your save does not replace that change: you choose your version or the other one, and for notes you can keep both.

### Private HTTPS for phone recording (optional Tailscale mode)

This optional setup requires Tailscale on both devices, HTTPS enabled for the tailnet, and a PC running Verriera with local Whisper installed. The PC must be awake and reachable for transcription and sync. Finish syncing pending entries on the old address first. Browser drafts and offline queues stay with the address where you created them.

1. Quit Verriera. Put a plain UTF-8 file named `phone-https.txt` next to `server.py` (inside `Files` for the portable build). Its only line should be your PC's full Tailscale DNS name and port, for example `my-pc.example.ts.net:8443`. Keep this file private. Use only a host whose other HTTPS services you trust, because browsers share cookies across ports.
2. Enable Phone Access in desktop Settings and restart Verriera. In this mode the desktop and phone listeners bind to loopback only. Keep the desktop port separate from the dedicated phone listener on 4188.
3. Check `tailscale serve status` for conflicts. For an unused port, run `tailscale serve --bg --https=8443 http://127.0.0.1:4188`. Only forward to the phone listener. Forwarding to the desktop port would give the proxy host privileges. Restrict tailnet policy to the intended phone and PC on TCP 8443. See [Tailscale Serve](https://tailscale.com/kb/1312/serve) and [access grants](https://tailscale.com/docs/reference/syntax/grants).
4. Scan the new QR code from Settings → Phone Access (or tap **Install app** from the browser menu to add it to your home screen). In Stream, tap Voice, allow the microphone, speak, then tap Stop to save the playable entry immediately alongside any typed text. When connected, the PC durably stores the recording and runs local Whisper transcription in the background so you can close the phone or keep capturing. Reopening, foregrounding, or reconnecting triggers sync with exponential backoff; visible idle Home and Stream views check for changes every five seconds.

### Optional Windows sign-in launch

To start Verriera automatically when you sign into Windows, create or update a Task Scheduler task for your current user with **Run only when user is logged on** (interactive, limited privilege), trigger **At log on**, **Program/script** pointing to your chosen `Verriera Notes.exe`, and **Start in** set to the folder containing that executable. Always back up an existing task definition before changing it, and avoid running two launchers against the same vault.

To remove this route, run `tailscale serve --https=8443 off`, disable Phone Access, quit Verriera and remove `phone-https.txt` before restarting. Remove any access grant you added solely for this port.

Local and Auto voice modes use local Whisper or record a clip. Model downloads may be required. Browser dictation and some system voices may use online services. Cloud transcription sends audio to the selected provider. On Windows its key is encrypted for your user account with DPAPI in `vault/cloud_key.json`; on macOS and Linux it is saved there in plain text. Rich previews are off on new installs. Enabling them contacts external websites and can disclose URLs. Requesting captions may contact YouTube. Previously saved settings are retained.

## License

Verriera Notes is released under the [MIT License](LICENSE). You can use, modify and redistribute it with the license notice. Bundled libraries have their own [notices](THIRD_PARTY_NOTICES.txt). Optional services and downloaded models have separate terms.
