"""HTTP handlers for exporting and importing .verriera-notes.json share packs, and for importing a room's ZIP."""
from __future__ import annotations

import asyncio
import json
import mimetypes
import re
import tempfile
import traceback
from pathlib import Path
from typing import IO, Any, Dict, Optional, Tuple

from starlette.exceptions import HTTPException
from starlette.requests import ClientDisconnect, Request
from starlette.responses import JSONResponse

from . import json_object
from ..config import (
    ATTACHMENTS_DIR,
    CANVASES_DIR,
    DAILY_DIR,
    MAX_IMPORT_ASSETS,
    MAX_IMPORT_TOTAL_BYTES,
    MAX_ROOM_ZIP_BYTES,
    NOTES_DIR,
)
from ..graph import build_heatmap_and_stats
from ..helpers import memo_key, new_id, now_iso, parse_frontmatter, safe_child, short_id, slugify
from ..room_zip import RoomZip, RoomZipError, drop_bad_colours, is_colour, preview, read_room_zip, store
from ..vault import (
    guides_once,
    create_memo,
    get_canvas,
    list_canvases,
    list_memos,
    list_notes,
    load_channels_doc,
    save_canvas,
    save_channels_doc,
    save_daily_note,
    save_note,
    sync_channel_hubs,
    write_agents_and_index,
)



async def api_share_export(request: Request):
    """Export selected rooms, entries, notes, canvases, and daily notes into one portable .verriera-notes.json pack."""
    import base64

    body = await json_object(request)
    title = str(body.get("title") or "Verriera Notes Share Pack").strip()
    channel_ids = set(body.get("channels") or [])
    memo_ids = set(body.get("memos") or [])
    note_ids = set(body.get("notes") or [])
    canvas_ids = set(body.get("canvases") or [])
    daily_dates = list(dict.fromkeys(body.get("dailies") or []))
    include_all = bool(body.get("all"))
    include_attachments = bool(body.get("includeAttachments", True))

    ch_doc = load_channels_doc()
    all_memos = list_memos()
    all_notes = list_notes()
    all_canvases = list_canvases()

    if include_all:
        sel_channels = ch_doc.get("channels", [])
        sel_memos = all_memos
        sel_notes = all_notes
        sel_canvases_meta = all_canvases
        if DAILY_DIR.is_dir():
            daily_dates = sorted([p.stem for p in DAILY_DIR.glob("*.md") if re.match(r"^\d{4}-\d{2}-\d{2}$", p.stem)])
    else:
        sel_channels = [c for c in ch_doc.get("channels", []) if c["id"] in channel_ids]
        sel_memos = [m for m in all_memos if m["id"] in memo_ids or m["channel"] in channel_ids]
        sel_notes = [n for n in all_notes if n["id"] in note_ids]
        sel_canvases_meta = [c for c in all_canvases if c["id"] in canvas_ids]

    # Collect categories needed by exported channels
    needed_cats = {c.get("category") for c in sel_channels if c.get("category")}
    sel_cats = [cat for cat in ch_doc.get("categories", []) if cat["id"] in needed_cats]

    sel_canvases = []
    for cm in sel_canvases_meta:
        try:
            sel_canvases.append(get_canvas(cm["id"]))
        except FileNotFoundError:
            continue

    sel_dailies = []
    for d in daily_dates:
        if re.match(r"^\d{4}-\d{2}-\d{2}$", str(d)):
            p = DAILY_DIR / f"{d}.md"
            if p.is_file():
                meta, txt = parse_frontmatter(p.read_text(encoding="utf-8"))
                sel_dailies.append({
                    "date": d,
                    "focus": str(meta.get("focus") or ""),
                    "mood": str(meta.get("mood") or ""),
                    "body": txt,
                })
            # Also include memos from that date if specifically exporting that daily note without all rooms
            if not include_all and d in (body.get("dailyWithMemos") or []):
                existing_mids = {m["id"] for m in sel_memos}
                for m in all_memos:
                    if m["date"] == d and m["id"] not in existing_mids:
                        sel_memos.append(m)

    # Embed referenced attachments (capped at 4 MB per file, 14 MB total for easy sharing)
    embedded_assets: Dict[str, Dict[str, str]] = {}
    if include_attachments:
        total_bytes = 0
        wanted_files = set()
        for m in sel_memos:
            for att in m.get("attachments") or []:
                fn = Path(str(att.get("filename") or "")).name
                if fn:
                    wanted_files.add(fn)
            if m.get("audio") and "/api/attachments/" in str(m["audio"]):
                wanted_files.add(Path(str(m["audio"]).split("/api/attachments/")[-1]).name)
        for fn in sorted(wanted_files):
            try:
                fp = safe_child(ATTACHMENTS_DIR, fn)
                if not fp.is_file():
                    continue
                size = fp.stat().st_size
                if size > 4_000_000 or total_bytes + size > 14_000_000:
                    continue
                mime = mimetypes.guess_type(fn)[0] or "application/octet-stream"
                embedded_assets[fn] = {
                    "mime": mime,
                    "dataB64": base64.b64encode(fp.read_bytes()).decode("ascii"),
                }
                total_bytes += size
            except Exception:
                continue

    pack = {
        "format": "verriera-notes-share",
        "version": 1,
        "title": title,
        "exportedAt": now_iso(),
        "includes": {
            "categories": sel_cats,
            "channels": sel_channels,
            "memos": sel_memos,
            "notes": sel_notes,
            "canvases": sel_canvases,
            "dailies": sel_dailies,
        },
        "attachments": embedded_assets,
    }
    fname = f"{slugify(title, 'verriera-notes-pack')}.verriera-notes.json"
    omitted = len(wanted_files) - len(embedded_assets) if include_attachments else 0
    return JSONResponse({"filename": fname, "pack": pack, "omitted": omitted})


def _room_id(value: Any, fallback: str) -> str:
    # As in free_room_id: "all" stands for every room, so an imported room never gets it.
    cid = slugify(str(value or fallback), fallback)
    return "all-2" if cid == "all" else cid


def _new_room(ch: Dict[str, Any], cid: str, category: str) -> Dict[str, Any]:
    return {
        "id": cid,
        "category": category,
        "name": str(ch.get("name") or cid).strip() or cid,
        "literalName": ch.get("literalName") is True,
        "icon": str(ch.get("icon") or "hash"),
        "description": str(ch.get("description") or ""),
        "color": ch["color"] if is_colour(ch.get("color")) else "#e5a94c",
        "pinned": False,
        "archived": False,
        "unread": True,
        **({"todo": ch["todo"]} if isinstance(ch.get("todo"), bool) else {}),
    }


def _import_result(counts: Dict[str, int]) -> JSONResponse:
    return JSONResponse({
        "ok": True,
        "imported": counts,
        "channelsDoc": load_channels_doc(),
        "memos": list_memos(),
        "notes": list_notes(),
        "canvases": list_canvases(),
        "stats": build_heatmap_and_stats(),
    })


async def api_share_import(request: Request):
    """Safely merge a .verriera-notes.json share pack into this vault without overwriting existing user data."""
    body = await json_object(request)
    with guides_once():
        return _import_pack(body)


def _import_pack(body: Dict[str, Any]) -> JSONResponse:
    import base64

    pack = body.get("pack") if isinstance(body.get("pack"), dict) else body
    if pack.get("format") not in ("verriera-notes-share", "atrium-share") or not isinstance(pack.get("includes"), dict):
        return JSONResponse({"error": "Invalid Verriera Notes share file (expected .verriera-notes.json)."}, status_code=400)

    inc = pack["includes"]
    for key in ("categories", "channels", "memos", "notes", "canvases", "dailies"):
        items = inc.get(key, [])
        if not isinstance(items, list) or not all(isinstance(item, dict) for item in items):
            return JSONResponse({"error": f"Invalid {key} in share pack"}, status_code=400)
    for m in inc.get("memos", []):
        if not isinstance(m.get("created", ""), str) or any(
            not isinstance(m[k], list) or not all(isinstance(v, kind) for v in m[k])
            for k, kind in (("attachments", dict), ("highlights", dict), ("tags", str)) if k in m
        ):
            return JSONResponse({"error": "Invalid entry in share pack"}, status_code=400)
        for url in [m.get("audio"), *(a.get("url") for a in m.get("attachments", []))]:
            if url and not re.fullmatch(r"/api/attachments/[\w.-]+", str(url)):
                return JSONResponse({"error": "Invalid attachment URL"}, status_code=400)
    for cv in inc.get("canvases", []):
        nodes = cv.get("nodes", [])
        if not isinstance(nodes, list) or not all(isinstance(n, dict) for n in nodes):
            return JSONResponse({"error": "Invalid canvas in share pack"}, status_code=400)
        drop_bad_colours(nodes)
    assets = pack.get("attachments") if isinstance(pack.get("attachments"), dict) else {}

    counts = {"channels": 0, "memos": 0, "notes": 0, "canvases": 0, "dailies": 0, "attachments": 0, "skipped": 0}

    # 1. Attachments (capped per file, count, and total decoded size)
    ATTACHMENTS_DIR.mkdir(parents=True, exist_ok=True)
    imported_asset_bytes = 0
    for raw_name, meta in list(assets.items())[:MAX_IMPORT_ASSETS]:
        if not isinstance(meta, dict) or not meta.get("dataB64"):
            continue
        safe_name = Path(str(raw_name)).name
        if safe_name != raw_name or ":" in safe_name or Path(safe_name).is_reserved():
            continue
        ext = Path(safe_name).suffix.lower()
        if ext not in (".png", ".jpg", ".jpeg", ".webp", ".gif", ".svg", ".webm", ".wav", ".mp3", ".m4a", ".ogg", ".opus", ".aac", ".flac", ".3gp", ".amr", ".mp4", ".pdf", ".txt", ".md"):
            continue
        try:
            dest = safe_child(ATTACHMENTS_DIR, safe_name)
            if not dest.is_file():
                b64_str = str(meta["dataB64"])
                if len(b64_str) > 8_100_000:
                    continue
                raw = base64.b64decode(b64_str, validate=True)
                if len(raw) <= 6_000_000 and imported_asset_bytes + len(raw) <= MAX_IMPORT_TOTAL_BYTES:
                    dest.write_bytes(raw)
                    imported_asset_bytes += len(raw)
                    counts["attachments"] += 1
        except Exception:
            continue

    # 2. Categories & Channels (create missing, preserve existing!)
    ch_doc = load_channels_doc()
    existing_cats = {c["id"] for c in ch_doc.get("categories", [])}
    for cat in inc.get("categories") or []:
        if not isinstance(cat, dict) or not cat.get("id"):
            continue
        cid = slugify(str(cat["id"]), "shared")
        if cid not in existing_cats:
            ch_doc["categories"].append({
                "id": cid,
                "name": str(cat.get("name") or cid),
                "icon": str(cat.get("icon") or "none")[:128],
                "color": cat["color"] if is_colour(cat.get("color")) else "#e5a94c",
            })
            existing_cats.add(cid)

    existing_chs = {c["id"] for c in ch_doc.get("channels", [])}
    fallback_cat = ch_doc["categories"][0]["id"] if ch_doc.get("categories") else "daily"
    for ch in inc.get("channels") or []:
        if not isinstance(ch, dict) or not ch.get("id"):
            continue
        cid = _room_id(ch["id"], "shared-room")
        if cid not in existing_chs:
            cat_id = slugify(str(ch.get("category") or fallback_cat), fallback_cat)
            if cat_id not in existing_cats:
                cat_id = fallback_cat
            ch_doc["channels"].append(_new_room(ch, cid, cat_id))
            existing_chs.add(cid)
            counts["channels"] += 1
    save_channels_doc(ch_doc)

    # 3. Entries / Memos (skip exact duplicate IDs so re-importing is idempotent!)
    existing_memo_ids = {m["id"] for m in list_memos()}
    fallback_ch = ch_doc["channels"][0]["id"] if ch_doc.get("channels") else "daily-dump"
    for m in inc.get("memos") or []:
        if not isinstance(m, dict):
            continue
        mid = memo_key(str(m.get("id") or short_id()))
        if mid and mid in existing_memo_ids:
            counts["skipped"] += 1
            continue
        target_ch = _room_id(m.get("channel"), fallback_ch)
        if target_ch not in existing_chs:
            ch_doc["channels"].append({
                "id": target_ch,
                "category": fallback_cat,
                "name": target_ch,
                "icon": "hash",
                "description": "Imported room",
                "color": "#38bdf8",
                "unread": True,
            })
            existing_chs.add(target_ch)
            save_channels_doc(ch_doc)
            counts["channels"] += 1
        try:
            status = m.get("transcriptStatus")
            waiting = status in ("queued", "transcribing")  # on the other PC; here a click starts it
            create_memo({
                "id": mid or None,
                "source": m.get("source") or "share-import",
                "channel": target_ch,
                "created": m.get("created") or now_iso(),
                "timezone": m.get("timezone"),
                "pinned": bool(m.get("pinned", False)),
                "kind": m.get("kind") or "text",
                "language": m.get("language"),
                "audio": m.get("audio"),
                "audioSha256": m.get("audioSha256"),
                "transcript": m.get("transcript"),
                "transcriptCorrection": m.get("transcriptCorrection"),
                "transcriptStatus": "failed" if waiting else status,
                "transcriptError": "Not transcribed yet." if waiting else m.get("transcriptError"),
                "transcriptModel": m.get("transcriptModel"),
                "transcriptLanguage": m.get("transcriptLanguage"),
                "transcriptMixed": m.get("transcriptMixed"),
                "canvasRef": m.get("canvasRef"),
                "replyTo": m.get("replyTo"),
                "attachments": m.get("attachments") or [],
                "highlights": m.get("highlights") or [],
                "tags": m.get("tags") or [],
                "body": str(m.get("body") or ""),
            })
            if mid:
                existing_memo_ids.add(mid)
            counts["memos"] += 1
        except ValueError:
            continue

    # 4. Evergreen Notes (rename cleanly on slug collision if body differs)
    existing_notes = {n["id"]: n for n in list_notes()}
    for n in inc.get("notes") or []:
        if not isinstance(n, dict):
            continue
        title = str(n.get("title") or "Shared Note").strip()
        nid = slugify(str(n.get("id") or title), short_id("note"))
        body_txt = str(n.get("body") or "")
        if nid in existing_notes:
            if existing_notes[nid]["body"].strip() == body_txt.strip():
                counts["skipped"] += 1
                continue
            title = f"{title} (Shared)"
        target_ch = _room_id(n.get("channel"), fallback_ch)
        if target_ch not in existing_chs:
            target_ch = fallback_ch
        saved = save_note(new_id(NOTES_DIR, nid), {"title": title, "channel": target_ch, "body": body_txt, "kind": n.get("kind"),
                                                     "source": n.get("source") or "share-import"})
        existing_notes[saved["id"]] = saved
        counts["notes"] += 1

    # 5. Concept Canvases (rename cleanly on collision if content differs)
    existing_cvs = {c["id"] for c in list_canvases()}
    for cv in inc.get("canvases") or []:
        if not isinstance(cv, dict):
            continue
        title = str(cv.get("title") or "Shared Canvas").strip()
        cid = slugify(str(cv.get("id") or title), short_id("canvas"))
        if cid in existing_cvs:
            try:
                old = get_canvas(cid)
                if json.dumps(old.get("nodes", [])) == json.dumps(cv.get("nodes", [])):
                    counts["skipped"] += 1
                    continue
            except Exception:
                pass
            title = f"{title} (Shared)"
        target_ch = _room_id(cv.get("channel"), fallback_ch)
        if target_ch not in existing_chs:
            target_ch = fallback_ch
        cid = new_id(CANVASES_DIR, cid)
        save_canvas(cid, {
            "title": title,
            "channel": target_ch,
            "description": str(cv.get("description") or ""),
            "background": str(cv.get("background") or "dots"),
            "viewport": cv.get("viewport") or {"x": 60, "y": 40, "zoom": 0.9},
            "nodes": cv.get("nodes") if isinstance(cv.get("nodes"), list) else [],
        })
        existing_cvs.add(cid)
        counts["canvases"] += 1

    # 6. Daily Notes (merge safely without erasing existing daily journal text!)
    for d in inc.get("dailies") or []:
        if not isinstance(d, dict):
            continue
        day = str(d.get("date") or "")
        if not re.match(r"^\d{4}-\d{2}-\d{2}$", day):
            continue
        p = DAILY_DIR / f"{day}.md"
        incoming_body = str(d.get("body") or "").strip()
        if p.is_file():
            meta, existing_body = parse_frontmatter(p.read_text(encoding="utf-8"))
            if incoming_body and incoming_body not in existing_body:
                merged_body = f"{existing_body.rstrip()}\n\n---\n\n_Shared note:_\n\n{incoming_body}" if existing_body.strip() else incoming_body
                save_daily_note(day, {
                    "focus": str(meta.get("focus") or d.get("focus") or ""),
                    "mood": str(meta.get("mood") or d.get("mood") or ""),
                    "body": merged_body,
                })
                counts["dailies"] += 1
            else:
                counts["skipped"] += 1
        elif incoming_body or d.get("focus"):
            save_daily_note(day, {
                "focus": str(d.get("focus") or ""),
                "mood": str(d.get("mood") or ""),
                "body": incoming_body,
            })
            counts["dailies"] += 1

    write_agents_and_index()
    sync_channel_hubs()
    return _import_result(counts)


async def _received_room(request: Request) -> Tuple[IO[bytes], RoomZip]:
    file = tempfile.SpooledTemporaryFile(max_size=4 * 1024 * 1024)
    size = 0
    try:
        async for chunk in request.stream():
            size += len(chunk)
            if size > MAX_ROOM_ZIP_BYTES:
                raise HTTPException(413, "This ZIP is too large to import.")
            file.write(chunk)
        return file, await asyncio.to_thread(read_room_zip, file)
    except BaseException as exc:
        file.close()
        if isinstance(exc, (RoomZipError, ClientDisconnect)):
            raise HTTPException(400, str(exc) or "Client disconnected.") from exc
        raise


def _room_here(room: Dict[str, Any], doc: Dict[str, Any]) -> Tuple[str, Optional[Dict[str, Any]]]:
    """The id for the room of a ZIP, and the room that already has it."""
    rooms = {c["id"]: c for c in doc["channels"]}
    cid = room["id"] if room["id"] in rooms else _room_id(room["id"], "shared-room")
    return cid, rooms.get(cid)


async def api_room_preview(request: Request):
    """What importing this ZIP would add. Changes nothing."""
    file, room_zip = await _received_room(request)
    with file:
        cid, here = _room_here(room_zip.room, load_channels_doc())
        found = await asyncio.to_thread(preview, room_zip)
        return JSONResponse({"room": {"name": (here or _new_room(room_zip.room, cid, ""))["name"], "exists": bool(here)}, **found})


async def api_room_import(request: Request):
    """Add a room from its "Original files" ZIP. Nothing in the vault is changed or replaced."""
    file, room_zip = await _received_room(request)
    with file:
        # The room list is only ever changed here on the event loop, so the thread below gets a finished one.
        doc = load_channels_doc()
        cid, here = _room_here(room_zip.room, doc)
        if not here:
            room = _new_room(room_zip.room, cid, "")
            if not re.fullmatch(r"#[0-9a-fA-F]{3,8}", room["color"]):
                room["color"] = "#e5a94c"
            wanted = room_zip.room.get("category")
            categories = [c["id"] for c in doc["categories"]]
            room["category"] = wanted if wanted in categories else categories[0] if categories else "daily"
            doc["channels"].append(room)
            with guides_once():
                save_channels_doc(doc)
        try:
            counts = await asyncio.to_thread(store, room_zip, cid, request.query_params.get("copies") == "1")
        except Exception:
            traceback.print_exc()
            doc = load_channels_doc()
            if not here and not any(m["channel"] == cid for m in list_memos()):
                doc["channels"] = [c for c in doc["channels"] if c["id"] != cid]
                with guides_once():
                    save_channels_doc(doc)
            return JSONResponse({"error": "The import did not finish, so nothing was added."}, status_code=500)
    return _import_result({**counts, "channels": 0 if here else 1, "dailies": 0})
