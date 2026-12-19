"""HTTP handlers for rooms, memos, notes, daily notes, canvases, uploads and vault tools."""
from __future__ import annotations

import json
import mimetypes
import os
import re
import secrets
import shutil
import subprocess
import sys
from datetime import datetime
from pathlib import Path
from typing import List

from starlette.requests import Request
from starlette.responses import FileResponse, JSONResponse

from ..config import (
    ATTACHMENTS_DIR,
    CANVASES_DIR,
    CHANNELS_DIR,
    MAX_UPLOAD_BYTES,
    NOTES_DIR,
    SCREENPEN_EXE,
    SCREENPEN_INK_FILE,
    VAULT_DIR,
)
from ..graph import build_graph, build_heatmap_and_stats, search_all
from ..helpers import memo_key, new_id, now_iso, parse_frontmatter, safe_child, short_id, slugify, write_text_atomic
from ..security import _is_loopback
from ..settings import load_settings, save_settings
from ..vault import (
    _find_memo_file,
    _parse_memo_file,
    _parse_note_file,
    create_memo,
    delete_canvas,
    delete_memo,
    delete_note,
    get_canvas,
    get_daily_note,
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
    write_agents_and_index,
)
from ..voice import whisper_service



async def api_bootstrap(request: Request):
    return JSONResponse({
        "settings": load_settings(),
        "channelsDoc": load_channels_doc(),
        "memos": list_memos(),
        "notes": list_notes(),
        "canvases": list_canvases(),
        "stats": build_heatmap_and_stats(),
        "whisper": whisper_service.status(),
        "vaultPath": str(VAULT_DIR) if _is_loopback(request) else "",
        "screenPenAvailable": bool(SCREENPEN_EXE and SCREENPEN_EXE.is_file()),
    })


async def api_settings(request: Request):
    if request.method == "GET":
        return JSONResponse(load_settings())
    patch = await request.json()
    return JSONResponse(save_settings(patch))


async def api_channels(request: Request):
    if request.method == "GET":
        return JSONResponse(load_channels_doc())
    body = await request.json()
    if not isinstance(body, dict):
        return JSONResponse({"error": "Invalid room data"}, status_code=400)
    if "categories" in body or "channels" in body:
        for group in ("categories", "channels"):
            rows = body.get(group)
            if not isinstance(rows, list) or any(
                not isinstance(row, dict) or not isinstance(row.get("name"), str)
                or not isinstance(row.get("id"), str) or not re.fullmatch(r"[\w-]+", row["id"])
                or Path(row["id"]).is_reserved() for row in rows
            ) or len({row["id"].casefold() for row in rows}) != len(rows):
                return JSONResponse({"error": f"Invalid {group}"}, status_code=400)
        save_channels_doc(body)
        write_agents_and_index()
        return JSONResponse(body)
    doc = load_channels_doc()
    name = str(body.get("name") or "").strip()
    if not name:
        return JSONResponse({"error": "Channel name required"}, status_code=400)
    cid = slugify(name, short_id("ch"))
    existing = {c["id"] for c in doc["channels"]}
    base = cid
    i = 2
    while cid in existing:
        cid = f"{base}-{i}"
        i += 1
    cat_id = str(body.get("category") or (doc["categories"][0]["id"] if doc["categories"] else "daily"))
    cat_color = next((c.get("color", "#e5a94c") for c in doc["categories"] if c["id"] == cat_id), "#e5a94c")
    new_ch = {
        "id": cid,
        "category": cat_id,
        "name": slugify(name, name),
        "icon": body.get("icon") or "hash",
        "description": str(body.get("description") or "").strip(),
        "color": body.get("color") or cat_color,
    }
    doc["channels"].append(new_ch)
    save_channels_doc(doc)
    write_agents_and_index()
    return JSONResponse({"channel": new_ch, "channelsDoc": doc}, status_code=201)


async def api_category_create(request: Request):
    body = await request.json()
    name = str(body.get("name") or "").strip()
    if not name:
        return JSONResponse({"error": "Category name required"}, status_code=400)
    doc = load_channels_doc()
    cid = slugify(name, short_id("cat"))
    if any(c["id"] == cid for c in doc["categories"]):
        cid = f"{cid}-{secrets.token_hex(2)}"
    cat = {"id": cid, "name": name, "color": body.get("color") or "#e5a94c"}
    doc["categories"].append(cat)
    save_channels_doc(doc)
    write_agents_and_index()
    return JSONResponse({"category": cat, "channelsDoc": doc}, status_code=201)


async def api_channel_detail(request: Request):
    cid = request.path_params["channel_id"]
    doc = load_channels_doc()
    if request.method == "PATCH":
        patch = await request.json()
        for ch in doc["channels"]:
            if ch["id"] == cid:
                for k in ("name", "description", "category", "color", "icon", "pinned", "unread", "archived"):
                    if k in patch:
                        ch[k] = slugify(str(patch[k]), ch["name"]) if k == "name" else patch[k]
                save_channels_doc(doc)
                write_agents_and_index()
                return JSONResponse({"channel": ch, "channelsDoc": doc, "stats": build_heatmap_and_stats()})
        return JSONResponse({"error": "Not found"}, status_code=404)
    if request.method == "DELETE":
        purge = request.query_params.get("purge") == "1"
        deleted_ids: List[str] = []
        if purge:
            for m in list_memos(channel=cid):
                p = _find_memo_file(m["id"])
                if p and p.is_file():
                    p.unlink()
                    deleted_ids.append(m["id"])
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
        body = await request.json()
    except Exception:
        body = {}
    desired = str(body.get("name") or f"{src['name']}-fork").strip()
    base = slugify(desired, f"{cid}-fork")
    existing = {c["id"] for c in doc["channels"]}
    new_id = base
    n = 2
    while new_id in existing:
        new_id = f"{base}-{n}"
        n += 1
    new_ch = {
        "id": new_id,
        "category": body.get("category") or src.get("category") or "daily",
        "name": new_id if body.get("name") else f"{src['name']}-fork" if new_id == f"{base}" else new_id,
        "icon": src.get("icon") or "hash",
        "description": src.get("description") or f"Forked from #{src['name']}",
        "color": src.get("color") or "#e5a94c",
        "pinned": False,
        "archived": False,
        "unread": False,
    }
    if desired:
        new_ch["name"] = slugify(desired, new_id)
    doc["channels"].append(new_ch)
    save_channels_doc(doc)

    # Copy all memos from source channel into the forked channel
    src_memos = list_memos(channel=cid)
    created_memos = []
    for m in src_memos:
        cloned = create_memo({
            "channel": new_id,
            "body": m["body"],
            "created": m["created"],
            "pinned": m["pinned"],
            "kind": m["kind"],
            "language": m.get("language"),
            "audio": m.get("audio"),
            "canvasRef": m.get("canvasRef"),
            "attachments": m.get("attachments") or [],
            "tags": m.get("tags") or [],
        })
        created_memos.append(cloned)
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
    deleted = []
    for m in list_memos(channel=cid):
        p = _find_memo_file(m["id"])
        if p and p.is_file():
            p.unlink()
            deleted.append(m["id"])
    write_agents_and_index()
    sync_channel_hubs()
    return JSONResponse({"deletedMemoIds": deleted, "stats": build_heatmap_and_stats()})


async def api_channel_export(request: Request):
    cid = request.path_params["channel_id"]
    doc = load_channels_doc()
    ch = next((c for c in doc["channels"] if c["id"] == cid), None)
    if not ch:
        return JSONResponse({"error": "Channel not found"}, status_code=404)
    ch_memos = list_memos(channel=cid)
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
        lines.append(m["body"])
        lines.append("")
    return JSONResponse({"channel": ch, "filename": f"{ch['id']}.md", "markdown": "\n".join(lines)})


async def api_category_detail(request: Request):
    cat_id = request.path_params["category_id"]
    doc = load_channels_doc()
    if request.method == "PATCH":
        patch = await request.json()
        for c in doc["categories"]:
            if c["id"] == cat_id:
                if "name" in patch and str(patch["name"]).strip():
                    c["name"] = str(patch["name"]).strip()
                if "color" in patch:
                    c["color"] = patch["color"]
                save_channels_doc(doc)
                write_agents_and_index()
                return JSONResponse({"category": c, "channelsDoc": doc})
        return JSONResponse({"error": "Category not found"}, status_code=404)
    if request.method == "DELETE":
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
        payload = await request.json()
        # Importing an emergency copy and retrying an offline send share the same ID.
        if re.fullmatch(r"offline-\d+-[a-z0-9]+", str(payload.get("id") or "")):
            path = _find_memo_file(memo_key(payload["id"]))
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


async def api_memo_detail(request: Request):
    mid = request.path_params["memo_id"]
    if request.method == "PATCH":
        try:
            patch = await request.json()
            memo = update_memo(mid, patch)
            return JSONResponse({"memo": memo, "stats": build_heatmap_and_stats()})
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
    payload = await request.json()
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
        payload = await request.json()
        if nid != slugify(nid) or not (NOTES_DIR / f"{nid}.md").is_file():
            return JSONResponse({"error": "note not found"}, status_code=404)
        note = save_note(nid, payload)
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
        payload = await request.json()
        saved = save_daily_note(day, payload)
        saved["stats"] = build_heatmap_and_stats()
        return JSONResponse(saved)
    except ValueError as exc:
        return JSONResponse({"error": str(exc)}, status_code=400)


async def api_canvases(request: Request):
    if request.method == "GET":
        return JSONResponse({"canvases": list_canvases()})
    payload = await request.json()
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
        payload = await request.json()
        if cid != slugify(cid) or not (CANVASES_DIR / f"{cid}.canvas.json").is_file():
            return JSONResponse({"error": "canvas not found"}, status_code=404)
        doc = save_canvas(cid, payload)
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
    if file is None:
        return JSONResponse({"error": "No file uploaded"}, status_code=400)
    data = await file.read(MAX_UPLOAD_BYTES + 1)
    if not data or len(data) > MAX_UPLOAD_BYTES:
        return JSONResponse({"error": "File empty or larger than 25 MB"}, status_code=400)
    orig = Path(getattr(file, "filename", "upload.bin") or "upload.bin").name
    ext = Path(orig).suffix.lower() or mimetypes.guess_extension(getattr(file, "content_type", "") or "") or ".bin"
    if ext not in (".png", ".jpg", ".jpeg", ".webp", ".gif", ".svg", ".webm", ".wav", ".mp3", ".m4a", ".ogg", ".mp4", ".pdf", ".txt", ".md"):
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
    inline = p.suffix.lower() in {".png", ".jpeg", ".jpg", ".gif", ".webp", ".mp3", ".wav", ".m4a", ".webm", ".ogg", ".mp4"}
    return FileResponse(p, filename=None if inline else fname, headers={
        "Content-Security-Policy": "default-src 'none'; sandbox",
        "X-Content-Type-Options": "nosniff",
    })


async def api_llm_bundle(request: Request):
    """Returns a concise, structured Markdown snapshot of the whole vault for pasting into any LLM."""
    write_agents_and_index()
    parts = [
        (VAULT_DIR / "AGENTS.md").read_text(encoding="utf-8"),
        "\n---\n",
        (VAULT_DIR / "INDEX.md").read_text(encoding="utf-8"),
    ]
    canvases = list_canvases()
    if canvases:
        parts.append("\n---\n# Visual Canvas Outlines\n")
        for c in canvases[:8]:
            md = CANVASES_DIR / f"{c['id']}.md"
            if md.is_file():
                parts.append("\n" + md.read_text(encoding="utf-8"))
    recent = list_memos()[-25:][::-1]
    if recent:
        parts.append("\n---\n# Latest 25 Entries\n")
        for m in recent:
            parts.append(f"\n### [{m['created']}] #{m['channel']} (`{m['id']}`)\n{m['body']}\n")
            if m.get("highlights"):
                parts.append("**Resonance Highlights:**")
                for h in m["highlights"]:
                    ts = f" ({h['timestamp']})" if h.get("timestamp") else ""
                    note = f" — *{h['note']}*" if h.get("note") else ""
                    parts.append(f"> {h.get('quote', '')}{ts}{note}")
                parts.append("")
    return JSONResponse({"vaultPath": str(VAULT_DIR) if _is_loopback(request) else "", "markdown": "\n".join(parts)})


async def api_screenpen_ink(request: Request):
    """Persist permanent Screen Pen overlay ink inside vault/screenpen.json."""
    if request.method == "GET":
        if SCREENPEN_INK_FILE.is_file():
            try:
                data = json.loads(SCREENPEN_INK_FILE.read_text(encoding="utf-8"))
                if isinstance(data, dict):
                    return JSONResponse({
                        "permanent": bool(data.get("permanent", True)),
                        "strokes": data.get("strokes") if isinstance(data.get("strokes"), list) else [],
                    })
            except (OSError, ValueError):
                pass
        return JSONResponse({"permanent": True, "strokes": []})
    payload = await request.json()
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
            body = await request.json()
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
    body = await request.json()
    src_str = str(body.get("path") or "").strip().strip('"')
    if not src_str:
        return JSONResponse({"error": "Provide a folder path"}, status_code=400)
    src = Path(src_str)
    if not src.is_absolute() or src.drive.startswith("\\\\"):
        return JSONResponse({"error": "Choose a local folder using its full path."}, status_code=400)
    if not src.is_dir():
        return JSONResponse({"error": f"Folder not found: {src}"}, status_code=404)
    limit = min(int(body.get("limit") or 40), 100)
    channel = str(body.get("channel") or "ideas")
    imported = []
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
            })
            imported.append(title)
        except Exception:
            continue
    return JSONResponse({"imported": len(imported), "titles": imported, "stats": build_heatmap_and_stats()})
