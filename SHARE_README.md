# Verriera Notes for Windows

1. Install 64-bit Python 3.10 or newer from https://www.python.org/downloads/ with the launcher or PATH option. Python 3.12 is recommended.
2. Extract the entire ZIP into a writable folder. Double-click Setup.cmd once. It downloads dependencies into .venv. Press Enter to skip optional speech packages.
3. Double-click Verriera Notes.exe. Use its tray menu to reopen or quit. Run only one copy at a time. The local address is http://127.0.0.1:4177.

Ctrl+K opens search. Alt+P toggles the drawing overlay. Type [[ to link a note and # to add a tag.

## Protect your notes

Open each vault on one PC at a time. Quit Verriera and let OneDrive or Dropbox finish syncing on both PCs before switching. Local locks cannot coordinate different PCs.

Settings → Vault & Integrations shows the backup count and folder. Seven automatic daily ZIPs rotate in verriera-backups beside the vault. Manual backups remain until you delete them.

Quit before upgrading. Keep a private backup of the whole vault folder. Copy that folder into the new installation before launching. Never share your installed folder. Share packs can contain journal entries, files and audio. They have attachment limits of 4 MB per file and 14 MB total and omit settings.

Notes and backups are unencrypted on disk. A saved cloud key is encrypted for your Windows account. Other users and programs on this computer can access the local service. Phone access is off by default. It uses unencrypted HTTP and allows paired devices to read and edit the vault. Use only a trusted private network and keep the PIN and QR code private.

Local speech recognition can download models. Browser dictation, system voices and cloud transcription may send data online. Cloud mode sends audio to the selected provider. Enabling previews contacts linked sites. Caption requests may contact YouTube.

See LICENSE and THIRD_PARTY_NOTICES.txt for redistribution terms.
