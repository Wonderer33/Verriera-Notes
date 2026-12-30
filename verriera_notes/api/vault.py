"""HTTP handlers for rooms, memos, notes, daily notes, canvases, uploads and vault tools."""
from __future__ import annotations

import hashlib
import json
import mimetypes
import os
import re
import secrets
import shutil
import subprocess
import tempfile
import zipfile
import sys
from datetime import datetime
from pathlib import Path
from typing import Any, Dict, List

from starlette.exceptions import HTTPException
from starlette.requests import Request
from starlette.responses import FileResponse, JSONResponse, StreamingResponse

from . import json_object
from ..config import (
    APP_ROOT,
    STORE_EDITION,
    ATTACHMENT_TYPES,
    ATTACHMENTS_DIR,
    CANVASES_DIR,
    CHANNELS_DIR,
    MAX_AUDIO_BYTES,
    MAX_UPLOAD_BYTES,
    NOTES_DIR,
    SCREENPEN_EXE,
    SCREENPEN_INK_FILE,
    VAULT_DIR,
)
from ..ai import build_bundle, read_about, save_about
from ..graph import build_graph, build_heatmap_and_stats, search_all
from ..helpers import (
    patch_header,
    read_json,
    memo_key,
    new_id,
    now_iso,
    parse_frontmatter,
    safe_child,
    short_id,
    slugify,
    write_bytes_atomic,
    write_text_atomic,
)
from .. import security, writers
from ..room_zip import NOT_INCLUDED, attachment_names
from ..security import _is_loopback, get_scope_info
from ..settings import load_settings, save_settings
from ..transcription import audio_filename_from_url, check_local_transcription_ready, transcription_queue
from ..vault import (
    MemoConflictError,
    SaveConflictError,
    VAULT_LOCK,
    _find_memo_file,
    _memo_path,
    _parse_memo_file,
    _parse_note_file,
    create_memo,
    delete_canvas,
    delete_channel_memos,
    delete_memo,
    delete_note,
    free_room_id,
    get_canvas,
    get_daily_note,
    guides_once,
    is_memo_deleted,
    list_canvases,
    list_memos,
    list_notes,
    load_channels_doc,
    save_canvas,
    save_channels_doc,
    save_daily_note,
    save_note,
    sync_channel_hubs,
    update_memo,
    update_memo_transcript,
    write_agents_and_index,
)
from ..voice_install import voice_status



def _new_vault_info(settings) -> dict | None:
    """Tells the app it is running on a vault it just created, so an updating user can find their notes."""
    if not settings.get("newVaultNotice"):
        return None
    standalone = (APP_ROOT / "python").is_dir()
    other = ""
    local = os.environ.get("LOCALAPPDATA")
    if (not standalone or STORE_EDITION) and local:
        # The standalone edition keeps its notes here; someone switching editions may be looking for them.
        candidate = Path(local) / "Verriera Notes" / "vault"
        try:
            if (candidate / "channels.json").is_file() and candidate.resolve() != VAULT_DIR.resolve():
                other = str(candidate)
        except OSError:
            pass
    return {"edition": "standalone" if standalone else "setup", "otherVault": other}


async def api_bootstrap(request: Request):
    if request.query_params.get("revision") == "1":
        return JSONResponse({"revision": security.REVISION})
    settings = load_settings()
    return JSONResponse({
        "revision": security.REVISION,
        **get_scope_info(request),
        "pendingTranscripts": transcription_queue.pending_count(),
        "settings": settings,
        "channelsDoc": load_channels_doc(),
        "memos": list_memos(),
        "notes": list_notes(),
        "canvases": list_canvases(),
        "stats": build_heatmap_and_stats(),
        "whisper": voice_status(),
        "vaultPath": str(VAULT_DIR) if _is_loopback(request) else "",
        "otherWriter": writers.status(),
        "newVault": _new_vault_info(settings) if _is_loopback(request) else None,
        # Where this edition gets its updates. A phone uses the PC's app, so it has nothing to update.
        "updates": ("store" if STORE_EDITION else "github") if _is_loopback(request) else None,
        # Null on a phone. Without a device there is nothing to sync, so the Sync button shows how to connect one.
        "deviceConnected": (bool(settings.get("lanAccess")) and security.device_connected()) if _is_loopback(request) else None,
        "screenPenAvailable": bool(SCREENPEN_EXE and SCREENPEN_EXE.is_file()),
    })


async def api_settings(request: Request):
    if request.method == "GET":
        return JSONResponse(load_settings())
    return JSONResponse(save_settings(await json_object(request)))


def _reorder_rooms(body: dict) -> JSONResponse:
    """Put categories and rooms in the given order, and rooms in new categories.

    Only ids are sent, so a room added or renamed on another device in the meantime is kept:
    ids that are not listed stay after the listed ones, in their old order.
    """
    order = body.get("order")
    moves = body.get("moves") or {}
    if not isinstance(order, dict) or not isinstance(moves, dict):
        return JSONResponse({"error": "Invalid order"}, status_code=400)
    lists = {group: order.get(group) or [] for group in ("categories", "channels")}
    if any(not isinstance(ids, list) or not all(isinstance(i, str) for i in ids) for ids in lists.values()):
        return JSONResponse({"error": "Invalid order"}, status_code=400)
    with VAULT_LOCK:
        doc = load_channels_doc()
        cat_ids = {c["id"] for c in doc["categories"]}
        for ch in doc["channels"]:
            target = moves.get(ch["id"])
            if isinstance(target, str) and target in cat_ids:
                ch["category"] = target
        for group, ids in lists.items():
            rank = {cid: i for i, cid in enumerate(dict.fromkeys(ids))}
            rows = doc[group]
            doc[group] = sorted(rows, key=lambda row, n=len(rank): (rank.get(row["id"], n), rows.index(row)))
        save_channels_doc(doc)
        write_agents_and_index()
    return JSONResponse({"channelsDoc": doc})


def _phone_room_id(body: Dict[str, Any]) -> str:
    """The id a phone gave a room or category it created, perhaps while this PC was off. Entries may already use it,
    and sending it again must not create a second one."""
    given = body.get("id")
    # Only what slugify would make itself, so the id is always a safe file name.
    return given if isinstance(given, str) and given and slugify(given) == given else ""


async def api_channels(request: Request):
    if request.method == "GET":
        return JSONResponse(load_channels_doc())
    body = await json_object(request)
    if "order" in body:
        return _reorder_rooms(body)
    doc = load_channels_doc()
    name = str(body.get("name") or "").strip()
    if not name:
        return JSONResponse({"error": "Channel name required"}, status_code=400)
    given = _phone_room_id(body)
    known = next((c for c in doc["channels"] if given and c["id"].casefold() == given.casefold()), None)
    if known:
        return JSONResponse({"channel": known, "channelsDoc": doc}, status_code=201)
    cid = free_room_id(given or slugify(name, short_id("ch")), doc)
    cat_id = str(body.get("category") or (doc["categories"][0]["id"] if doc["categories"] else "daily"))
    if given and doc["categories"] and all(c["id"] != cat_id for c in doc["categories"]):
        cat_id = doc["categories"][0]["id"]  # Deleted here while the phone was away.
    cat_color = next((c.get("color", "#e5a94c") for c in doc["categories"] if c["id"] == cat_id), "#e5a94c")
    new_ch = {
        "id": cid,
        "category": cat_id,
        "name": name,
        "literalName": True,
        "icon": body.get("icon") or "hash",
        "description": str(body.get("description") or "").strip(),
        "color": body.get("color") or cat_color,
    }
    at = len(doc["channels"])
    if isinstance(body.get("todo"), bool):
        new_ch["todo"] = body["todo"]
        if body["todo"]:
            # A to-do list goes first in its section.
            at = next((i for i, c in enumerate(doc["channels"]) if c.get("category") == cat_id), at)
    doc["channels"].insert(at, new_ch)
    save_channels_doc(doc)
    write_agents_and_index()
    return JSONResponse({"channel": new_ch, "channelsDoc": doc}, status_code=201)


async def api_category_create(request: Request):
    body = await json_object(request)
    name = str(body.get("name") or "").strip()
    if not name:
        return JSONResponse({"error": "Category name required"}, status_code=400)
    doc = load_channels_doc()
    given = _phone_room_id(body)
    known = next((c for c in doc["categories"] if given and c["id"].casefold() == given.casefold()), None)
    if known:
        return JSONResponse({"category": known, "channelsDoc": doc}, status_code=201)
    cid = given or slugify(name, short_id("cat"))
    if any(c["id"] == cid for c in doc["categories"]):
        cid = f"{cid}-{secrets.token_hex(2)}"
    cat = {"id": cid, "name": name, "color": body.get("color") or "#e5a94c",
           "icon": str(body.get("icon") or "none")[:128]}
    doc["categories"].append(cat)
    save_channels_doc(doc)
    write_agents_and_index()
    return JSONResponse({"category": cat, "channelsDoc": doc}, status_code=201)


async def api_channel_detail(request: Request):
    cid = request.path_params["channel_id"]
    doc = load_channels_doc()
    if request.method == "PATCH":
        patch = await json_object(request)
        doc = load_channels_doc()  # another change may have been saved while the request came in
        for ch in doc["channels"]:
            if ch["id"] == cid:
                for k in ("name", "description", "category", "color", "icon", "pinned", "unread", "archived"):
                    if k in patch:
                        if k == "name":
                            name = str(patch[k] or "").strip()
                            if not name:
                                return JSONResponse({"error": "Channel name required"}, status_code=400)
                            ch.update(name=name, literalName=True)
                        else:
                            ch[k] = patch[k]
                if isinstance(patch.get("todo"), bool):
                    ch["todo"] = patch["todo"]
                save_channels_doc(doc)
                write_agents_and_index()
                return JSONResponse({"channel": ch, "channelsDoc": doc, "stats": build_heatmap_and_stats()})
        return JSONResponse({"error": "Not found"}, status_code=404)
    if request.method == "DELETE":
        purge = request.query_params.get("purge") == "1"
        deleted_ids: List[str] = []
        if purge:
            deleted_ids = delete_channel_memos(cid)
            hub = CHANNELS_DIR / f"{Path(cid).name}.md"
            if hub.is_file():
                hub.unlink()
        doc["channels"] = [c for c in doc["channels"] if c["id"] != cid]
        save_channels_doc(doc)
        write_agents_and_index()
        return JSONResponse({"channelsDoc": doc, "deletedMemoIds": deleted_ids, "stats": build_heatmap_and_stats()})
    return JSONResponse({"error": "Method not allowed"}, status_code=405)


async def api_channel_fork(request: Request):
    cid = request.path_params["channel_id"]
    doc = load_channels_doc()
    src = next((c for c in doc["channels"] if c["id"] == cid), None)
    if not src:
        return JSONResponse({"error": "Channel not found"}, status_code=404)
    try:
        body = await json_object(request)
    except HTTPException:
        body = {}
    doc = load_channels_doc()  # another change may have been saved while the request came in
    source_name = src["name"] if src.get("literalName") else src["name"].replace("-", " ")
    desired = str(body.get("name") or "").strip() or f"{source_name} fork"
    new_id = free_room_id(slugify(desired, f"{cid}-fork"), doc)
    new_ch = {
        "id": new_id,
        "category": body.get("category") or src.get("category") or "daily",
        "name": desired,
        "literalName": True,
        "icon": src.get("icon") or "hash",
        "description": src.get("description") or f"Forked from #{src['name']}",
        "color": src.get("color") or "#e5a94c",
        "pinned": False,
        "archived": False,
        "unread": False,
    }
    if isinstance(src.get("todo"), bool):
        new_ch["todo"] = src["todo"]
    try:
        entries = [m for m in list_memos(channel=cid, strict=True) if m["channel"] == cid]
    except (OSError, ValueError, TypeError):
        return JSONResponse({"error": "Unreadable memo. Fork cancelled."}, status_code=409)
    ids = {m["id"]: short_id("m") for m in entries}
    if len(ids) != len(entries):
        return JSONResponse({"error": "Duplicate memo IDs in this room."}, status_code=409)
    created_memos = []
    written = []
    try:
        for m in entries:
            original = safe_child(VAULT_DIR, m["path"]).read_bytes().decode("utf-8")
            changes = {"id": ids[m["id"]], "channel": new_id}
            if isinstance(m.get("replyTo"), str) and m["replyTo"] in ids:
                changes["replyTo"] = ids[m["replyTo"]]
            target = _memo_path(changes["id"], m["created"])
            with target.open("xb") as out:
                written.append(target)
                out.write(patch_header(original, changes).encode("utf-8"))
            created_memos.append(_parse_memo_file(target))
        doc["channels"].append(new_ch)
        save_channels_doc(doc)
    except Exception:
        # save_channels_doc writes the registry before refreshing generated hubs.
        if not any(ch["id"] == new_id for ch in load_channels_doc()["channels"]):
            for path in written:
                path.unlink(missing_ok=True)
        raise
    write_agents_and_index()
    sync_channel_hubs(doc)
    return JSONResponse({
        "channel": new_ch,
        "channelsDoc": doc,
        "memos": created_memos,
        "stats": build_heatmap_and_stats(),
    }, status_code=201)


async def api_channel_clear(request: Request):
    cid = request.path_params["channel_id"]
    deleted = delete_channel_memos(cid)
    write_agents_and_index()
    sync_channel_hubs()
    return JSONResponse({"deletedMemoIds": deleted, "stats": build_heatmap_and_stats()})


def channel_archive(ch, memos):
    """Preserve native paths and bytes without including unrelated rooms or secrets.

    What is lost or damaged is listed in a text file in the ZIP, so it does not keep the rest from being exported.
    """
    archive = tempfile.SpooledTemporaryFile(max_size=4 * 1024 * 1024)
    try:
        with zipfile.ZipFile(archive, "w", zipfile.ZIP_DEFLATED) as z:
            z.writestr("channel.json", json.dumps(ch, ensure_ascii=False, indent=2))
            notes = [n for n in list_notes(strict=True) if n["channel"] == ch["id"]]
            paths = {item["path"] for item in [*memos, *notes]}
            linked = set().union(*(attachment_names(item["body"]) for item in [*memos, *notes]))
            damaged = 0
            for p in CANVASES_DIR.glob("*.canvas.json"):
                try:
                    text = p.read_text(encoding="utf-8")
                    room = json.loads(text).get("channel") or "projects"
                except (ValueError, AttributeError, RecursionError):
                    damaged += 1
                    continue
                if room != ch["id"]:
                    continue
                linked |= attachment_names(text)
                paths.add(f"canvases/{p.name}")
                outline = p.name.replace(".canvas.json", ".md")
                if (CANVASES_DIR / outline).is_file():
                    paths.add(f"canvases/{outline}")
            # A text can mention a file that is long gone. Only an entry's own files are missed.
            paths.update(f"attachments/{name}" for name in linked if (ATTACHMENTS_DIR / name).is_file())
            lost = set()
            for memo in memos:
                for url in [memo.get("audio"), *(a.get("url") for a in memo["attachments"] if isinstance(a, dict))]:
                    if url and re.fullmatch(r"/api/attachments/[\w.-]+", str(url)):
                        path = VAULT_DIR / url[5:]
                        (paths if path.exists() or path.is_symlink() else lost).add(url[5:])
            # No name of a damaged canvas: it can be from another room, and this ZIP may go to someone else.
            missing = [f"{name} (the file is no longer in the vault)" for name in sorted(lost)]
            if damaged:
                missing.append(f"Damaged canvases in the vault, which may or may not be from this room: {damaged}")
            if missing:
                z.writestr(NOT_INCLUDED, "\r\n".join(["Not included in this ZIP:", "", *missing, ""]))
            for name in sorted(paths):
                path = VAULT_DIR / name
                if path.is_symlink() or path.resolve() != VAULT_DIR.resolve() / name:
                    raise OSError("Linked file")
                if not path.resolve().is_relative_to(VAULT_DIR.resolve()):
                    raise OSError("Outside vault")
                z.write(path, name)
        archive.seek(0)
    except Exception:
        archive.close()
        raise

    def chunks():
        with archive:
            while chunk := archive.read(128 * 1024):
                yield chunk

    name = slugify(ch["id"]).encode("ascii", "ignore").decode() or "channel"
    return StreamingResponse(chunks(), media_type="application/zip", headers={
        "Content-Disposition": f'attachment; filename="{name}.zip"', "Cache-Control": "no-store",
    })


async def api_channel_export(request: Request):
    cid = request.path_params["channel_id"]
    doc = load_channels_doc()
    ch = next((c for c in doc["channels"] if c["id"] == cid), None)
    if not ch:
        return JSONResponse({"error": "Channel not found"}, status_code=404)
    if request.query_params.get("format") == "zip":
        try:
            entries = [m for m in list_memos(channel=cid, strict=True) if m["channel"] == cid]
            return channel_archive(ch, entries)
        except (OSError, ValueError, TypeError, AttributeError):
            return JSONResponse({"error": "Missing or inaccessible channel file."}, status_code=409)
    ch_memos = [m for m in list_memos() if m["channel"] == cid]
    lines = [
        f"# #{ch['name']}",
        "",
        ch.get("description") or "",
        "",
        f"_Exported from Verriera Notes · {now_iso()} · {len(ch_memos)} entries_",
        "",
        "---",
        "",
    ]
    for m in ch_memos:
        lines.append(f"### [{m['created']}] (`{m['id']}`)")
        if m["body"]:
            lines.append(m["body"])
        spoken = (m.get("transcriptCorrection") or m.get("transcript") or "").strip()
        if spoken:
            lines.append(f"> **Transcript:** {spoken}")
        lines.append("")
    return JSONResponse({"channel": ch, "filename": f"{ch['id']}.md", "markdown": "\n".join(lines)})


async def api_category_detail(request: Request):
    cat_id = request.path_params["category_id"]
    doc = load_channels_doc()
    if request.method == "PATCH":
        patch = await json_object(request)
        doc = load_channels_doc()
        for c in doc["categories"]:
            if c["id"] == cat_id:
                if "name" in patch and str(patch["name"]).strip():
                    c["name"] = str(patch["name"]).strip()
                if "color" in patch:
                    c["color"] = patch["color"]
                if "icon" in patch:
                    c["icon"] = str(patch["icon"] or "none")[:128]
                if isinstance(patch.get("tasksHome"), bool):
                    c["tasksHome"] = patch["tasksHome"]
                save_channels_doc(doc)
                write_agents_and_index()
                return JSONResponse({"category": c, "channelsDoc": doc})
        return JSONResponse({"error": "Category not found"}, status_code=404)
    if request.method == "DELETE":
        if not any(c["id"] == cat_id for c in doc["categories"]):
            return JSONResponse({"error": "Category not found"}, status_code=404)
        if len(doc["categories"]) <= 1:
            return JSONResponse({"error": "Keep at least one category"}, status_code=400)
        fallback = next(c["id"] for c in doc["categories"] if c["id"] != cat_id)
        for ch in doc["channels"]:
            if ch.get("category") == cat_id:
                ch["category"] = fallback
        doc["categories"] = [c for c in doc["categories"] if c["id"] != cat_id]
        save_channels_doc(doc)
        write_agents_and_index()
        return JSONResponse({"channelsDoc": doc})
    return JSONResponse({"error": "Method not allowed"}, status_code=405)


async def api_memos(request: Request):
    if request.method == "GET":
        qp = request.query_params
        items = list_memos(
            channel=qp.get("channel"),
            date_filter=qp.get("date"),
            tag=qp.get("tag"),
            query=qp.get("q"),
            pinned_only=qp.get("pinned") == "true",
        )
        return JSONResponse({"memos": items, "stats": build_heatmap_and_stats()})
    try:
        payload = await json_object(request)
        # Importing an emergency copy and retrying an offline send share the same ID.
        raw_id = str(payload.get("id") or "")
        payload["source"] = "desktop-memo" if _is_loopback(request) else "lan-memo"
        # Check and save under one lock, so two identical retries arriving together
        # get the same saved entry instead of one of them failing.
        with VAULT_LOCK:
            if re.fullmatch(r"offline-\d+-[a-z0-9]+", raw_id):
                key = memo_key(raw_id)
                if is_memo_deleted(key):
                    return JSONResponse({"ok": True, "deleted": True, "id": key, "stats": build_heatmap_and_stats()})
                path = _find_memo_file(key)
                if path:
                    saved = _parse_memo_file(path)
                    matches = (
                        saved["body"].strip() == str(payload.get("body") or "").strip().replace("\r\n", "\n")
                        and saved["channel"] == (payload.get("channel") or "inbox")
                        and saved["attachments"] == (payload.get("attachments") or [])
                        and saved["highlights"] == (payload.get("highlights") or [])
                        and all(saved[k] == payload.get(k) for k in ("audio", "canvasRef", "replyTo", "language"))
                    )
                    if not matches:
                        return JSONResponse({"error": "Offline entry differs from the vault copy."}, status_code=409)
                    return JSONResponse({"memo": saved, "stats": build_heatmap_and_stats()})
            memo = create_memo(payload)
        return JSONResponse({"memo": memo, "stats": build_heatmap_and_stats()}, status_code=201)
    except ValueError as exc:
        return JSONResponse({"error": str(exc)}, status_code=400)


def _parse_json_list_field(raw: object) -> list:
    if raw is None or raw == "":
        return []
    try:
        val = json.loads(str(raw))
        return val if isinstance(val, list) else []
    except (ValueError, TypeError):
        return []


async def api_voice_memo(request: Request):
    """Durably store an uploaded voice recording + memo and queue local Whisper without waiting for inference."""
    ctype = request.headers.get("content-type", "")
    if "multipart/form-data" not in ctype:
        return JSONResponse({"error": "Send voice memos as multipart/form-data."}, status_code=400)
    form = await request.form()
    file = form.get("file") or form.get("audio")
    raw_id = str(form.get("id") or "").strip()
    is_offline_id = bool(re.fullmatch(r"offline-\d+-[a-z0-9]+", raw_id))
    mid = memo_key(raw_id) if raw_id else short_id("m")
    channel = str(form.get("channel") or "inbox").strip() or "inbox"
    body = str(form.get("body") or "").strip()
    created = str(form.get("created") or "").strip() or now_iso()
    tz = str(form.get("timezone") or "").strip() or None
    st = load_settings()
    language = str(form.get("language") or st.get("whisperLanguage") or "auto").strip() or "auto"
    model_name = str(form.get("model") or st.get("whisperModel") or "").strip() or None
    mixed_raw = form.get("mixed")
    mixed = bool(st.get("whisperMixed", True)) if mixed_raw is None else str(mixed_raw) not in ("0", "false", "False")
    pinned = str(form.get("pinned") or "") in ("1", "true", "True")
    reply_to = str(form.get("replyTo") or "").strip() or None
    canvas_ref = str(form.get("canvasRef") or "").strip() or None
    attachments = _parse_json_list_field(form.get("attachments"))
    highlights = _parse_json_list_field(form.get("highlights"))
    tags = [str(x) for x in _parse_json_list_field(form.get("tags"))]

    if is_offline_id and is_memo_deleted(mid):
        return JSONResponse({"ok": True, "deleted": True, "id": mid, "stats": build_heatmap_and_stats()})

    audio_bytes = b""
    orig_name = "recording.webm"
    if file is not None and hasattr(file, "read"):
        audio_bytes = await file.read(MAX_AUDIO_BYTES + 1)
        orig_name = Path(getattr(file, "filename", "") or "recording.webm").name
    if len(audio_bytes) > MAX_AUDIO_BYTES:
        return JSONResponse({"error": "Audio exceeds 25 MB limit. Recording kept on your device."}, status_code=413)
    audio_sha = hashlib.sha256(audio_bytes).hexdigest() if audio_bytes else ""

    with VAULT_LOCK:
        existing_path = _find_memo_file(mid)
        if existing_path:
            saved = _parse_memo_file(existing_path)
            if is_offline_id:
                same_audio = bool(audio_sha and saved.get("audioSha256") and saved.get("audioSha256") == audio_sha)
                same_fields = (
                    saved["channel"] == channel
                    and saved["body"].strip() == body.replace("\r\n", "\n")
                )
                if same_audio or (not saved.get("audioSha256") and saved.get("audio") and same_fields):
                    return JSONResponse({"memo": saved, "stats": build_heatmap_and_stats(), "duplicate": True})
            return JSONResponse({"error": "Offline voice entry differs from the vault copy."}, status_code=409)

        if not audio_bytes:
            return JSONResponse({"error": "Missing or empty audio recording."}, status_code=400)

        ext = Path(orig_name).suffix.lower()
        if ext not in (".webm", ".wav", ".mp3", ".m4a", ".ogg", ".opus", ".aac", ".flac", ".3gp", ".amr", ".mp4"):
            ctype_guess = mimetypes.guess_extension(getattr(file, "content_type", "") or "") or ".webm"
            ext = ctype_guess if ctype_guess in (".webm", ".wav", ".mp3", ".m4a", ".ogg", ".opus", ".aac", ".flac", ".3gp", ".amr", ".mp4") else ".webm"
        fname = f"voice_{datetime.now().strftime('%Y%m%d_%H%M%S')}_{secrets.token_hex(3)}{ext}"
        ATTACHMENTS_DIR.mkdir(parents=True, exist_ok=True)
        dest = safe_child(ATTACHMENTS_DIR, fname)
        # Durable fsync before creating memo or returning ack.
        write_bytes_atomic(dest, audio_bytes)

        ready_error = check_local_transcription_ready(language, model_name)
        memo = create_memo({
            "id": mid,
            "source": "desktop-memo" if _is_loopback(request) else "lan-memo",
            "channel": channel,
            "body": body,
            "created": created,
            "timezone": tz,
            "pinned": pinned,
            "kind": "voice",
            "audio": f"/api/attachments/{fname}",
            "audioSha256": audio_sha,
            "language": None if language == "auto" else language,
            "transcriptStatus": "failed" if ready_error else "queued",
            "transcriptError": ready_error,
            "transcriptModel": model_name,
            "transcriptLanguage": language,
            "transcriptMixed": mixed,
            "canvasRef": canvas_ref,
            "replyTo": reply_to,
            "attachments": attachments,
            "highlights": highlights,
            "tags": tags,
        })

    queued = False
    if not ready_error:
        transcription_queue.enqueue(memo["id"], language=language, model=model_name, mixed=mixed)
        queued = True
    security.bump_revision()
    return JSONResponse({"memo": memo, "stats": build_heatmap_and_stats(), "jobQueued": queued}, status_code=201)


async def api_memo_transcribe(request: Request):
    """Queue (or retry) local Whisper transcription for an existing voice memo without altering user text."""
    mid = request.path_params["memo_id"]
    p = _find_memo_file(mid)
    if not p:
        return JSONResponse({"error": "Memo not found"}, status_code=404)
    memo = _parse_memo_file(p)
    fname = audio_filename_from_url(memo.get("audio"))
    if not fname:
        return JSONResponse({"error": "Memo has no stored recording."}, status_code=400)
    try:
        audio_path = safe_child(ATTACHMENTS_DIR, fname)
    except ValueError:
        return JSONResponse({"error": "Invalid audio reference."}, status_code=400)
    if not audio_path.is_file():
        return JSONResponse({"error": "Recording file not found on PC."}, status_code=404)

    try:
        payload = await json_object(request)
    except HTTPException:
        payload = {}

    st = load_settings()
    language = str(payload.get("language") or memo.get("transcriptLanguage") or st.get("whisperLanguage") or "auto").strip() or "auto"
    model_name = str(payload.get("model") or memo.get("transcriptModel") or st.get("whisperModel") or "").strip() or None
    mixed = bool(payload["mixed"]) if "mixed" in payload else bool(
        memo["transcriptMixed"] if isinstance(memo.get("transcriptMixed"), bool) else st.get("whisperMixed", True)
    )

    ready_error = check_local_transcription_ready(language, model_name)
    if ready_error:
        updated = update_memo_transcript(mid, {
            "transcriptStatus": "failed",
            "transcriptError": ready_error,
            "transcriptModel": model_name,
            "transcriptLanguage": language,
            "transcriptMixed": mixed,
            "transcriptUpdated": now_iso(),
        })
        security.bump_revision()
        return JSONResponse({"error": ready_error, "memo": updated or memo, "stats": build_heatmap_and_stats()}, status_code=400)

    updated = update_memo_transcript(mid, {
        "transcriptStatus": "queued",
        "transcriptError": None,
        "transcriptModel": model_name,
        "transcriptLanguage": language,
        "transcriptMixed": mixed,
        "transcriptUpdated": now_iso(),
    })
    transcription_queue.enqueue(mid, language=language, model=model_name, mixed=mixed)
    security.bump_revision()
    return JSONResponse({"memo": updated or memo, "stats": build_heatmap_and_stats(), "jobQueued": True}, status_code=202)


async def api_memo_detail(request: Request):
    mid = request.path_params["memo_id"]
    if request.method == "PATCH":
        try:
            patch = await json_object(request)
            expected = patch.pop("expectedUpdated", None)
            memo = update_memo(mid, patch, expected_updated=str(expected) if expected else None)
            return JSONResponse({"memo": memo, "stats": build_heatmap_and_stats()})
        except MemoConflictError as exc:
            return JSONResponse({"error": str(exc), "conflict": True, "current": exc.current}, status_code=409)
        except FileNotFoundError:
            return JSONResponse({"error": "Memo not found"}, status_code=404)
    if request.method == "DELETE":
        ok = delete_memo(mid)
        if not ok:
            return JSONResponse({"error": "Memo not found"}, status_code=404)
        return JSONResponse({"ok": True, "stats": build_heatmap_and_stats()})
    return JSONResponse({"error": "Method not allowed"}, status_code=405)


async def api_notes(request: Request):
    if request.method == "GET":
        return JSONResponse({"notes": list_notes()})
    payload = await json_object(request)
    payload["source"] = "note" if _is_loopback(request) else "lan-note"
    note = save_note(new_id(NOTES_DIR, payload.get("id") or payload.get("title") or "untitled-note"), payload)
    return JSONResponse({"note": note, "stats": build_heatmap_and_stats()}, status_code=201)


async def api_note_detail(request: Request):
    nid = request.path_params["note_id"]
    if request.method == "GET":
        p = safe_child(NOTES_DIR, f"{Path(nid).name}.md")
        if not p.is_file():
            return JSONResponse({"error": "Not found"}, status_code=404)
        return JSONResponse({"note": _parse_note_file(p)})
    if request.method in ("PUT", "PATCH"):
        payload = await json_object(request)
        if nid != slugify(nid) or not (NOTES_DIR / f"{nid}.md").is_file():
            return JSONResponse({"error": "note not found"}, status_code=404)
        try:
            note = save_note(nid, payload, expected_updated=str(payload.get("expectedUpdated") or "") or None)
        except SaveConflictError as exc:
            return JSONResponse({"error": str(exc), "conflict": True, "current": exc.current}, status_code=409)
        return JSONResponse({"note": note, "stats": build_heatmap_and_stats()})
    if request.method == "DELETE":
        ok = delete_note(nid)
        return JSONResponse({"ok": ok, "stats": build_heatmap_and_stats()}, status_code=200 if ok else 404)
    return JSONResponse({"error": "Method not allowed"}, status_code=405)


async def api_daily(request: Request):
    day = request.path_params["day"]
    try:
        if request.method == "GET":
            return JSONResponse(get_daily_note(day))
        payload = await json_object(request)
        saved = save_daily_note(day, payload)
        saved["stats"] = build_heatmap_and_stats()
        return JSONResponse(saved)
    except ValueError as exc:
        return JSONResponse({"error": str(exc)}, status_code=400)


async def api_canvases(request: Request):
    if request.method == "GET":
        return JSONResponse({"canvases": list_canvases()})
    payload = await json_object(request)
    doc = save_canvas(new_id(CANVASES_DIR, payload.get("id") or payload.get("title") or "untitled-canvas"), payload)
    return JSONResponse({"canvas": doc, "list": list_canvases(), "stats": build_heatmap_and_stats()}, status_code=201)


async def api_canvas_detail(request: Request):
    cid = request.path_params["canvas_id"]
    if request.method == "GET":
        try:
            return JSONResponse({"canvas": get_canvas(cid)})
        except FileNotFoundError:
            return JSONResponse({"error": "Canvas not found"}, status_code=404)
    if request.method in ("PUT", "PATCH"):
        payload = await json_object(request)
        if cid != slugify(cid) or not (CANVASES_DIR / f"{cid}.canvas.json").is_file():
            return JSONResponse({"error": "canvas not found"}, status_code=404)
        try:
            doc = save_canvas(cid, payload, expected_updated=str(payload.get("expectedUpdated") or "") or None)
        except SaveConflictError as exc:
            return JSONResponse({"error": str(exc), "conflict": True, "current": exc.current}, status_code=409)
        return JSONResponse({"canvas": doc, "list": list_canvases(), "stats": build_heatmap_and_stats()})
    if request.method == "DELETE":
        ok = delete_canvas(cid)
        return JSONResponse({"ok": ok, "list": list_canvases(), "stats": build_heatmap_and_stats()}, status_code=200 if ok else 404)
    return JSONResponse({"error": "Method not allowed"}, status_code=405)


async def api_graph(request: Request):
    return JSONResponse(build_graph())


async def api_search(request: Request):
    return JSONResponse(search_all(request.query_params.get("q", "")))


async def api_upload(request: Request):
    form = await request.form()
    file = form.get("file")
    if not hasattr(file, "read"):
        return JSONResponse({"error": "No file uploaded"}, status_code=400)
    data = await file.read(MAX_UPLOAD_BYTES + 1)
    if not data or len(data) > MAX_UPLOAD_BYTES:
        return JSONResponse({"error": "File empty or larger than 25 MB"}, status_code=400)
    orig = Path(getattr(file, "filename", "upload.bin") or "upload.bin").name
    ext = Path(orig).suffix.lower() or mimetypes.guess_extension(getattr(file, "content_type", "") or "") or ".bin"
    if ext not in ATTACHMENT_TYPES:
        ext = ".bin"
    safe_stem = slugify(Path(orig).stem, "asset")[:40]
    fname = f"{datetime.now().strftime('%Y%m%d_%H%M%S')}_{secrets.token_hex(3)}_{safe_stem}{ext}"
    ATTACHMENTS_DIR.mkdir(parents=True, exist_ok=True)
    dest = safe_child(ATTACHMENTS_DIR, fname)
    dest.write_bytes(data)
    return JSONResponse({
        "name": orig,
        "filename": fname,
        "url": f"/api/attachments/{fname}",
        "mime": getattr(file, "content_type", "") or mimetypes.guess_type(fname)[0] or "application/octet-stream",
        "size": len(data),
    })


async def api_attachment(request: Request):
    fname = Path(request.path_params["filename"]).name
    p = safe_child(ATTACHMENTS_DIR, fname)
    if not p.is_file():
        return JSONResponse({"error": "Not found"}, status_code=404)
    inline = p.suffix.lower() in {".png", ".jpeg", ".jpg", ".gif", ".webp", ".mp3", ".wav", ".m4a", ".webm", ".ogg", ".opus", ".aac", ".flac", ".3gp", ".amr", ".mp4"}
    return FileResponse(p, filename=None if inline else fname, headers={
        "Content-Security-Policy": "default-src 'none'; sandbox",
        "X-Content-Type-Options": "nosniff",
    })


async def api_llm_bundle(request: Request):
    """The chosen notes as Markdown, for pasting into any AI. Without parameters: everything."""
    q = request.query_params
    days = q.get("days") or ""
    picked = q.get("sections")
    bundle = build_bundle(
        None if picked is None else {x for x in picked.split(",") if x},
        docs=q.get("docs") != "0", calendar=q.get("calendar") != "0",
        days=int(days) if re.fullmatch(r"[1-9]\d{0,3}", days) else None)
    return JSONResponse({"vaultPath": str(VAULT_DIR) if _is_loopback(request) else "", **bundle})


async def api_about_me(request: Request):
    if request.method == "PUT":
        body = await json_object(request)
        try:
            save_about(str(body.get("text") or ""))
        except ValueError as exc:
            return JSONResponse({"error": str(exc)}, status_code=400)
    return JSONResponse({"text": read_about()})


async def api_screenpen_ink(request: Request):
    """Persist permanent Screen Pen overlay ink inside vault/screenpen.json."""
    if request.method == "GET":
        # An unreadable file is an error, not an empty page: the pen would save its next line over the old ones.
        data = read_json(SCREENPEN_INK_FILE)
        data = data if isinstance(data, dict) else {}
        return JSONResponse({
            "permanent": bool(data.get("permanent", True)),
            "strokes": data.get("strokes") if isinstance(data.get("strokes"), list) else [],
        })
    payload = await json_object(request)
    permanent = bool(payload.get("permanent", True))
    strokes = payload.get("strokes") if isinstance(payload.get("strokes"), list) else []
    SCREENPEN_INK_FILE.parent.mkdir(parents=True, exist_ok=True)
    doc = {"permanent": permanent, "updated": now_iso(), "strokes": strokes}
    write_text_atomic(SCREENPEN_INK_FILE, json.dumps(doc, ensure_ascii=False))
    return JSONResponse({"ok": True, "permanent": permanent, "count": len(strokes)})


async def api_launch_screenpen(request: Request):
    if not SCREENPEN_EXE or not SCREENPEN_EXE.is_file():
        return JSONResponse({"error": "No desktop screen pen path configured (set VERRIERA_NOTES_SCREENPEN)."}, status_code=404)
    try:
        subprocess.Popen([str(SCREENPEN_EXE)], cwd=str(SCREENPEN_EXE.parent))
        return JSONResponse({"ok": True, "path": str(SCREENPEN_EXE)})
    except Exception as exc:
        return JSONResponse({"error": str(exc)}, status_code=500)


async def api_open_vault(request: Request):
    try:
        target = VAULT_DIR
        select_file = None
        try:
            body = await json_object(request)
            ch_id = body.get("channel") if isinstance(body, dict) else None
            if ch_id:
                hub = safe_child(CHANNELS_DIR, f"{Path(str(ch_id)).name}.md")
                if hub.is_file():
                    select_file = hub
                else:
                    target = CHANNELS_DIR
        except Exception:
            pass
        if os.name == "nt":
            if select_file:
                subprocess.Popen(["explorer.exe", f"/select,{select_file}"])
            else:
                os.startfile(str(target))  # type: ignore[attr-defined]
        elif sys.platform == "darwin":
            subprocess.Popen(["open", "-R", str(select_file)] if select_file else ["open", str(target)])
        elif shutil.which("xdg-open"):
            subprocess.Popen(["xdg-open", str(select_file.parent if select_file else target)])
        else:
            folder = select_file.parent if select_file else target
            return JSONResponse({"error": f"No file manager found. Open this folder yourself: {folder}",
                                 "path": str(folder)}, status_code=501)
        return JSONResponse({"ok": True, "path": str(select_file or target)})
    except Exception as exc:
        return JSONResponse({"error": str(exc)}, status_code=500)


async def api_import_obsidian(request: Request):
    """Read-only import of Markdown notes from an external folder into vault/notes/."""
    body = await json_object(request)
    src_str = str(body.get("path") or "").strip().strip('"')
    if not src_str:
        return JSONResponse({"error": "Provide a folder path"}, status_code=400)
    src = Path(src_str)
    if not src.is_absolute() or src.drive.startswith("\\\\"):
        return JSONResponse({"error": "Choose a local folder using its full path."}, status_code=400)
    if not src.is_dir():
        return JSONResponse({"error": f"Folder not found: {src}"}, status_code=404)
    limit = body.get("limit")
    limit = min(limit, 100) if type(limit) is int and limit > 0 else 40
    channel = str(body.get("channel") or "ideas")
    imported = []
    with guides_once():
        for p in src.rglob("*.md"):
            if ".obsidian" in p.parts or ".trash" in p.parts or p.is_symlink() or VAULT_DIR in p.resolve().parents:
                continue
            if len(imported) >= limit:
                break
            try:
                text = p.read_text(encoding="utf-8", errors="ignore")
                meta, clean_body = parse_frontmatter(text)
                title = str(meta.get("title") or p.stem)
                save_note(new_id(NOTES_DIR, f"imp-{slugify(p.stem, 'note')}"), {
                    "title": title,
                    "channel": channel,
                    "kind": "note",
                    "body": clean_body,
                    "source": "obsidian-import",
                })
                imported.append(title)
            except Exception:
                continue
    return JSONResponse({"imported": len(imported), "titles": imported, "stats": build_heatmap_and_stats()})
