"""Vault storage: rooms (channels), memos, notes, daily notes, canvases and the AGENTS/INDEX guides."""
from __future__ import annotations

import json
import re
from datetime import datetime
from pathlib import Path
from typing import Any, Dict, List, Optional

from .config import CANVASES_DIR, CHANNELS_DIR, CHANNELS_FILE, DAILY_DIR, MEMOS_DIR, NOTES_DIR, VAULT_DIR
from .helpers import (
    dump_frontmatter,
    extract_tags,
    extract_tasks,
    extract_urls,
    extract_wikilinks,
    memo_key,
    now_iso,
    parse_frontmatter,
    safe_child,
    short_id,
    slugify,
    today_str,
    write_text_atomic,
)



def load_channels_doc() -> Dict[str, Any]:
    if CHANNELS_FILE.is_file():
        try:
            return json.loads(CHANNELS_FILE.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            pass
    return {"categories": [], "channels": []}


def save_channels_doc(doc: Dict[str, Any]) -> None:
    CHANNELS_FILE.parent.mkdir(parents=True, exist_ok=True)
    write_text_atomic(CHANNELS_FILE, json.dumps(doc, indent=2, ensure_ascii=False))
    sync_channel_hubs(doc)


def sync_channel_hubs(doc: Optional[Dict[str, Any]] = None) -> None:
    doc = doc or load_channels_doc()
    CHANNELS_DIR.mkdir(parents=True, exist_ok=True)
    memos = list_memos()
    by_ch: Dict[str, List[Dict[str, Any]]] = {}
    for m in memos:
        by_ch.setdefault(m["channel"], []).append(m)
    cat_map = {c["id"]: c["name"] for c in doc.get("categories", [])}
    for ch in doc.get("channels", []):
        slug = ch["id"]
        ch_memos = sorted(by_ch.get(slug, []), key=lambda x: x["created"], reverse=True)
        lines = [
            f"# #{ch['name']}",
            "",
            ch.get("description") or f"Notes and ideas for {ch['name']}.",
            "",
            f"- Category: **{cat_map.get(ch.get('category'), 'General')}**",
            f"- Entries: {len(ch_memos)}",
            "",
            "## Recent Entries",
            "",
        ]
        for m in ch_memos[:40]:
            preview = re.sub(r"\s+", " ", (m["body"] or "").strip())[:110]
            lines.append(f"- `{m['created'][:10]}` [[{m['id']}]] — {preview}")
        meta = {
            "type": "channel-hub",
            "channel": slug,
            "category": ch.get("category"),
            "updated": now_iso(),
        }
        write_text_atomic(safe_child(CHANNELS_DIR, f"{slug}.md"), dump_frontmatter(meta, "\n".join(lines)))


def canvas_to_markdown(canvas: Dict[str, Any]) -> str:
    nodes = canvas.get("nodes", [])
    edges = [n for n in nodes if n.get("type") in ("arrow", "line")]
    boxes = [n for n in nodes if n.get("type") in ("rect", "diamond", "ellipse", "text", "memo", "frame")]
    box_map = {b["id"]: b for b in boxes}
    lines = [
        f"# Canvas: {canvas.get('title', canvas.get('id'))}",
        "",
        canvas.get("description") or "Visual concept map synced from Verriera Notes Canvas.",
        "",
    ]
    if boxes:
        lines.append("## Concepts & Nodes")
        lines.append("")
        for b in boxes:
            label = (b.get("text") or "").replace("\n", " / ").strip()
            if label:
                tag = b.get("type", "node").capitalize()
                lines.append(f"- **[{tag}]** {label}")
        lines.append("")
    links = []
    for e in edges:
        src = box_map.get(e.get("fromId") or "")
        dst = box_map.get(e.get("toId") or "")
        if src and dst:
            sl = (src.get("text") or src["id"]).replace("\n", " ").strip()
            dl = (dst.get("text") or dst["id"]).replace("\n", " ").strip()
            lbl = f" *({e['label']})*" if e.get("label") else ""
            links.append(f"- `{sl}` -> `{dl}`{lbl}")
    if links:
        lines.append("## Connections")
        lines.append("")
        lines.extend(links)
        lines.append("")
    meta = {
        "type": "canvas-outline",
        "canvasId": canvas.get("id"),
        "title": canvas.get("title"),
        "channel": canvas.get("channel") or "ideas",
        "updated": canvas.get("updated") or now_iso(),
        "nodeCount": len(boxes),
        "connectionCount": len(links),
    }
    return dump_frontmatter(meta, "\n".join(lines))


def write_agents_and_index() -> None:
    """Keep AGENTS.md, Home.md, and INDEX.md fresh so any LLM can navigate the vault cleanly."""
    agents_md = """# Verriera Notes Knowledge Vault — LLM Navigation Guide

This folder is a plain-text, local-first personal knowledge vault maintained by **Verriera Notes**.
Every thought, themed room stream, voice transcription, evergreen note, daily log,
and visual concept diagram is stored here as clean flat files.

## Structure
- `INDEX.md` — live auto-generated map of all categories, rooms, concept notes, canvases, open tasks, and tags.
- `Home.md` — central hub connecting every major area via `[[wikilinks]]`.
- `channels.json` — ordered category and room registry.
- `channels/<slug>.md` — per-room hub note linking every entry inside that room.
- `memos/YYYY-MM/<id>.md` — atomic timestamped entries (text, voice transcriptions, checklists, link cards, sketches) with YAML frontmatter.
- `notes/<slug>.md` — long-form evergreen notes (drafts, frameworks, guides, reading notes).
- `daily/YYYY-MM-DD.md` — daily journal & activity index.
- `canvases/<slug>.canvas.json` — full visual concept map geometry, shapes, freehand strokes, and bound connectors.
- `canvases/<slug>.md` — clean Markdown outline of every node and directed arrow on the canvas for fast LLM reading.
- `attachments/` — uploaded images, Screen Pen snapshots, and saved voice clips.

## Conventions
- Connect ideas across rooms with `[[wikilinks]]` and inline `#tags`.
- Frontmatter fields: `id`, `channel`, `created`, `updated`, `pinned`, `kind` (`text|voice|sketch|task|link`), `language`, `tags`, `links`, `audio`.
- To answer a question about the user's ideas: read `INDEX.md` first, follow relevant `channels/<slug>.md`, `canvases/<slug>.md`, or `notes/<slug>.md`, then drill into specific `memos/` entries.
"""
    write_text_atomic((VAULT_DIR / "AGENTS.md"), agents_md)

    doc = load_channels_doc()
    memos = list_memos()
    notes = list_notes()
    canvases = list_canvases()

    cat_map = {c["id"]: c["name"] for c in doc.get("categories", [])}
    idx_lines = [
        "# Verriera Notes Vault Index",
        "",
        f"_Updated: {now_iso()} · {len(memos)} entries · {len(notes)} notes · {len(canvases)} canvases_",
        "",
        "## Channels",
        "",
    ]
    home_lines = ["# Home", "", "Welcome to **Verriera Notes** — your calm space for notes, voice, visual maps & connected ideas.", "", "## Rooms", ""]
    counts: Dict[str, int] = {}
    for m in memos:
        counts[m["channel"]] = counts.get(m["channel"], 0) + 1
    for cat in doc.get("categories", []):
        idx_lines.append(f"### {cat['name']}")
        home_lines.append(f"### {cat['name']}")
        for ch in doc.get("channels", []):
            if ch.get("category") == cat["id"]:
                c_n = counts.get(ch["id"], 0)
                idx_lines.append(f"- [[{ch['id']}|#{ch['name']}]] ({c_n}) — {ch.get('description', '')}")
                home_lines.append(f"- [[{ch['id']}|#{ch['name']}]]")
        idx_lines.append("")
        home_lines.append("")

    if notes:
        idx_lines.append("## Evergreen Concept Notes")
        idx_lines.append("")
        home_lines.append("## Key Concepts")
        home_lines.append("")
        for n in notes:
            idx_lines.append(f"- [[{n['id']}|{n['title']}]] ({n.get('channel') or 'general'})")
            home_lines.append(f"- [[{n['id']}|{n['title']}]]")
        idx_lines.append("")
        home_lines.append("")

    if canvases:
        idx_lines.append("## Visual Canvases")
        idx_lines.append("")
        home_lines.append("## Visual Canvases")
        home_lines.append("")
        for cv in canvases:
            idx_lines.append(f"- [[{cv['id']}|{cv['title']}]] — {cv.get('nodeCount', 0)} shapes, {cv.get('connectionCount', 0)} connections")
            home_lines.append(f"- [[{cv['id']}|{cv['title']}]]")
        idx_lines.append("")
        home_lines.append("")

    open_tasks = []
    tag_counts: Dict[str, int] = {}
    for m in memos:
        for t in m.get("tasks", []):
            if not t["done"]:
                open_tasks.append((m["channel"], m["id"], t["text"]))
        for tag in m.get("tags", []):
            tag_counts[tag] = tag_counts.get(tag, 0) + 1
    if open_tasks:
        idx_lines.append("## Open Tasks")
        idx_lines.append("")
        for ch, mid, txt in open_tasks[:30]:
            idx_lines.append(f"- [ ] {txt} (`#{ch}`, [[{mid}]])")
        idx_lines.append("")

    if tag_counts:
        top_tags = sorted(tag_counts.items(), key=lambda x: (-x[1], x[0]))[:30]
        idx_lines.append("## Top Tags")
        idx_lines.append("")
        idx_lines.append(" ".join(f"`#{t}` ({c})" for t, c in top_tags))
        idx_lines.append("")

    write_text_atomic((VAULT_DIR / "INDEX.md"), "\n".join(idx_lines))
    write_text_atomic((VAULT_DIR / "Home.md"), dump_frontmatter({"type": "moc", "updated": now_iso()}, "\n".join(home_lines)))


def _memo_path(memo_id: str, created_iso: str) -> Path:
    ym = (created_iso or today_str())[:7]
    if not re.match(r"^\d{4}-\d{2}$", ym):
        ym = today_str()[:7]
    folder = MEMOS_DIR / ym
    folder.mkdir(parents=True, exist_ok=True)
    return folder / f"{memo_id}.md"


def _find_memo_file(memo_id: str) -> Optional[Path]:
    safe_id = Path(memo_id).name
    if not re.fullmatch(r"[\w-]+", safe_id) or safe_id != memo_id:
        return None
    for p in MEMOS_DIR.rglob(f"{safe_id}.md"):
        return p
    return None


def _parse_memo_file(p: Path) -> Dict[str, Any]:
    raw = p.read_text(encoding="utf-8")
    meta, body = parse_frontmatter(raw)
    mid = str(meta.get("id") or p.stem)
    created = str(meta.get("created") or datetime.fromtimestamp(p.stat().st_mtime).astimezone().isoformat(timespec="seconds"))
    updated = str(meta.get("updated") or created)
    tags = meta.get("tags") if isinstance(meta.get("tags"), list) else []
    merged_tags = list(dict.fromkeys([*tags, *extract_tags(body)]))
    links = extract_wikilinks(body)
    tasks = extract_tasks(body)
    urls = extract_urls(body)
    attachments = meta.get("attachments") if isinstance(meta.get("attachments"), list) else []
    highlights = meta.get("highlights") if isinstance(meta.get("highlights"), list) else []
    return {
        "id": mid,
        "channel": str(meta.get("channel") or "daily-dump"),
        "created": created,
        "updated": updated,
        "date": created[:10],
        "pinned": bool(meta.get("pinned", False)),
        "kind": str(meta.get("kind") or ("task" if tasks and len(tasks) >= 1 and not attachments else "text")),
        "language": meta.get("language"),
        "audio": meta.get("audio"),
        "canvasRef": meta.get("canvasRef"),
        "replyTo": meta.get("replyTo"),
        "attachments": attachments,
        "highlights": highlights,
        "tags": merged_tags,
        "links": links,
        "tasks": tasks,
        "urls": urls,
        "body": body,
        "path": str(p.relative_to(VAULT_DIR)).replace("\\", "/"),
    }


def list_memos(channel: Optional[str] = None, date_filter: Optional[str] = None,
               tag: Optional[str] = None, query: Optional[str] = None,
               pinned_only: bool = False) -> List[Dict[str, Any]]:
    if not MEMOS_DIR.is_dir():
        return []
    out = []
    q = (query or "").strip().lower()
    t = (tag or "").strip().lstrip("#").lower()
    if q:
        pass
    for p in MEMOS_DIR.rglob("*.md"):
        try:
            m = _parse_memo_file(p)
        except Exception:
            continue
        if channel and channel != "all" and m["channel"] != channel:
            continue
        if date_filter and m["date"] != date_filter:
            continue
        if pinned_only and not m["pinned"]:
            continue
        if t and not any(x.lower() == t or x.lower().startswith(t + "/") for x in m["tags"]):
            continue
        hl_text = " ".join(f"{h.get('quote', '')} {h.get('note', '')}" for h in m.get("highlights", []))
        if q and q not in m["body"].lower() and q not in hl_text.lower() and q not in m["channel"].lower() and not any(q in x.lower() for x in m["tags"]):
            continue
        out.append(m)
    out.sort(key=lambda x: x["created"])
    return out


def create_memo(payload: Dict[str, Any]) -> Dict[str, Any]:
    body = str(payload.get("body") or "").strip()
    attachments = payload.get("attachments") if isinstance(payload.get("attachments"), list) else []
    audio = payload.get("audio")
    if not body and not attachments and not audio:
        raise ValueError("Memo cannot be empty.")
    mid = payload.get("id") or short_id("m")
    mid = memo_key(str(mid))
    if _find_memo_file(mid):
        raise ValueError("This memo already exists.")
    created = payload.get("created") or now_iso()
    if len(created) == 10 and re.match(r"^\d{4}-\d{2}-\d{2}$", created):
        created = f"{created}T{datetime.now().strftime('%H:%M:%S')}{datetime.now().astimezone().strftime('%z')[:3]}:{datetime.now().astimezone().strftime('%z')[3:]}"
    tags = list(dict.fromkeys([*(payload.get("tags") or []), *extract_tags(body)]))
    links = extract_wikilinks(body)
    tasks = extract_tasks(body)
    kind = payload.get("kind") or ("voice" if audio else ("sketch" if payload.get("canvasRef") else ("task" if tasks else ("link" if extract_urls(body) and len(body.splitlines()) <= 2 else "text"))))
    meta = {
        "id": mid,
        "channel": str(payload.get("channel") or "inbox"),
        "created": created,
        "updated": now_iso(),
        "pinned": bool(payload.get("pinned", False)),
        "kind": kind,
        "language": payload.get("language"),
        "audio": audio,
        "canvasRef": payload.get("canvasRef"),
        "replyTo": payload.get("replyTo"),
        "attachments": attachments,
        "highlights": payload.get("highlights") if isinstance(payload.get("highlights"), list) else [],
        "tags": tags,
        "links": links,
    }
    p = _memo_path(mid, created)
    write_text_atomic(p, dump_frontmatter(meta, body))
    write_agents_and_index()
    sync_channel_hubs()
    return _parse_memo_file(p)


def update_memo(memo_id: str, patch: Dict[str, Any]) -> Dict[str, Any]:
    p = _find_memo_file(memo_id)
    if not p:
        raise FileNotFoundError(memo_id)
    meta, body = parse_frontmatter(p.read_text(encoding="utf-8"))
    if "body" in patch and patch["body"] is not None:
        body = str(patch["body"])
    for key in ("channel", "pinned", "kind", "language", "audio", "canvasRef", "replyTo", "attachments", "highlights"):
        if key in patch:
            meta[key] = patch[key]
    meta["id"] = meta.get("id") or memo_id
    meta["updated"] = now_iso()
    explicit_tags = patch["tags"] if isinstance(patch.get("tags"), list) else (meta.get("tags") if isinstance(meta.get("tags"), list) else [])
    meta["tags"] = list(dict.fromkeys([*explicit_tags, *extract_tags(body)])) if "body" in patch else explicit_tags
    # If body removed a tag, keep only body tags + any explicit tags passed in patch
    if "body" in patch and "tags" not in patch:
        meta["tags"] = extract_tags(body)
    meta["links"] = extract_wikilinks(body)
    write_text_atomic(p, dump_frontmatter(meta, body))
    write_agents_and_index()
    sync_channel_hubs()
    return _parse_memo_file(p)


def delete_memo(memo_id: str) -> bool:
    p = _find_memo_file(memo_id)
    if not p:
        return False
    p.unlink()
    write_agents_and_index()
    sync_channel_hubs()
    return True


def _parse_note_file(p: Path) -> Dict[str, Any]:
    raw = p.read_text(encoding="utf-8")
    meta, body = parse_frontmatter(raw)
    title = str(meta.get("title") or "")
    if not title:
        for line in body.splitlines():
            if line.startswith("# "):
                title = line[2:].strip()
                break
    title = title or p.stem.replace("-", " ").title()
    return {
        "id": p.stem,
        "title": title,
        "channel": str(meta.get("channel") or "ideas"),
        "kind": str(meta.get("kind") or "note"),
        "created": str(meta.get("created") or datetime.fromtimestamp(p.stat().st_mtime).astimezone().isoformat(timespec="seconds")),
        "updated": str(meta.get("updated") or datetime.fromtimestamp(p.stat().st_mtime).astimezone().isoformat(timespec="seconds")),
        "tags": list(dict.fromkeys([*(meta.get("tags") if isinstance(meta.get("tags"), list) else []), *extract_tags(body)])),
        "links": extract_wikilinks(body),
        "tasks": extract_tasks(body),
        "body": body,
        "path": str(p.relative_to(VAULT_DIR)).replace("\\", "/"),
    }


def list_notes() -> List[Dict[str, Any]]:
    if not NOTES_DIR.is_dir():
        return []
    out = []
    for p in sorted(NOTES_DIR.glob("*.md")):
        try:
            out.append(_parse_note_file(p))
        except Exception:
            continue
    out.sort(key=lambda x: x["updated"], reverse=True)
    return out


def save_note(note_id: Optional[str], payload: Dict[str, Any]) -> Dict[str, Any]:
    NOTES_DIR.mkdir(parents=True, exist_ok=True)
    title = str(payload.get("title") or "").strip() or "Untitled Note"
    nid = slugify(note_id or title, short_id("note"))
    p = safe_child(NOTES_DIR, f"{nid}.md")
    created = now_iso()
    if p.is_file():
        old_meta, _ = parse_frontmatter(p.read_text(encoding="utf-8"))
        created = str(old_meta.get("created") or created)
    body = str(payload.get("body") if payload.get("body") is not None else f"# {title}\n\n")
    meta = {
        "id": nid,
        "title": title,
        "channel": str(payload.get("channel") or "ideas"),
        "kind": str(payload.get("kind") or "note"),
        "created": created,
        "updated": now_iso(),
        "tags": extract_tags(body),
        "links": extract_wikilinks(body),
    }
    write_text_atomic(p, dump_frontmatter(meta, body))
    write_agents_and_index()
    return _parse_note_file(p)


def delete_note(note_id: str) -> bool:
    p = safe_child(NOTES_DIR, f"{Path(note_id).name}.md")
    if not p.is_file():
        return False
    p.unlink()
    write_agents_and_index()
    return True


def get_daily_note(day: str) -> Dict[str, Any]:
    if not re.match(r"^\d{4}-\d{2}-\d{2}$", day):
        raise ValueError("Invalid date")
    DAILY_DIR.mkdir(parents=True, exist_ok=True)
    p = DAILY_DIR / f"{day}.md"
    if p.is_file():
        meta, body = parse_frontmatter(p.read_text(encoding="utf-8"))
    else:
        meta = {"type": "daily", "date": day, "focus": "", "mood": ""}
        body = ""
    day_memos = list_memos(date_filter=day)
    return {
        "date": day,
        "focus": str(meta.get("focus") or ""),
        "mood": str(meta.get("mood") or ""),
        "body": body,
        "links": extract_wikilinks(body),
        "tags": extract_tags(body),
        "memos": day_memos,
        "updated": str(meta.get("updated") or ""),
    }


def save_daily_note(day: str, payload: Dict[str, Any]) -> Dict[str, Any]:
    if not re.match(r"^\d{4}-\d{2}-\d{2}$", day):
        raise ValueError("Invalid date")
    DAILY_DIR.mkdir(parents=True, exist_ok=True)
    p = DAILY_DIR / f"{day}.md"
    body = str(payload.get("body") or "")
    meta = {
        "type": "daily",
        "date": day,
        "focus": str(payload.get("focus") or ""),
        "mood": str(payload.get("mood") or ""),
        "updated": now_iso(),
        "tags": extract_tags(body),
        "links": extract_wikilinks(body),
    }
    write_text_atomic(p, dump_frontmatter(meta, body))
    return get_daily_note(day)


def list_canvases() -> List[Dict[str, Any]]:
    if not CANVASES_DIR.is_dir():
        return []
    out = []
    for p in sorted(CANVASES_DIR.glob("*.canvas.json")):
        try:
            data = json.loads(p.read_text(encoding="utf-8"))
            nodes = data.get("nodes", [])
            edges = [n for n in nodes if n.get("type") in ("arrow", "line")]
            boxes = [n for n in nodes if n.get("type") in ("rect", "diamond", "ellipse", "text", "memo", "frame")]
            out.append({
                "id": data.get("id") or p.name.replace(".canvas.json", ""),
                "title": data.get("title") or p.name.replace(".canvas.json", ""),
                "channel": data.get("channel") or "projects",
                "description": data.get("description") or "",
                "updated": data.get("updated") or datetime.fromtimestamp(p.stat().st_mtime).astimezone().isoformat(timespec="seconds"),
                "nodeCount": len(boxes),
                "connectionCount": len(edges),
                "strokeCount": len([n for n in nodes if n.get("type") in ("pen", "highlighter")]),
            })
        except Exception:
            continue
    out.sort(key=lambda x: x["updated"], reverse=True)
    return out


def get_canvas(canvas_id: str) -> Dict[str, Any]:
    cid = Path(canvas_id).name
    p = safe_child(CANVASES_DIR, f"{cid}.canvas.json")
    if not p.is_file():
        raise FileNotFoundError(canvas_id)
    return json.loads(p.read_text(encoding="utf-8"))


def save_canvas(canvas_id: Optional[str], payload: Dict[str, Any]) -> Dict[str, Any]:
    CANVASES_DIR.mkdir(parents=True, exist_ok=True)
    title = str(payload.get("title") or "Untitled Canvas").strip()
    cid = slugify(canvas_id or title, short_id("canvas"))
    p = safe_child(CANVASES_DIR, f"{cid}.canvas.json")
    doc = {
        "id": cid,
        "title": title,
        "channel": str(payload.get("channel") or "projects"),
        "description": str(payload.get("description") or ""),
        "background": str(payload.get("background") or "dots"),
        "viewport": payload.get("viewport") or {"x": 0, "y": 0, "zoom": 1},
        "nodes": payload.get("nodes") if isinstance(payload.get("nodes"), list) else [],
        "updated": now_iso(),
    }
    write_text_atomic(p, json.dumps(doc, indent=2, ensure_ascii=False))
    write_text_atomic((CANVASES_DIR / f"{cid}.md"), canvas_to_markdown(doc))
    write_agents_and_index()
    return doc


def delete_canvas(canvas_id: str) -> bool:
    cid = Path(canvas_id).name
    p = safe_child(CANVASES_DIR, f"{cid}.canvas.json")
    md = safe_child(CANVASES_DIR, f"{cid}.md")
    removed = False
    if p.is_file():
        p.unlink()
        removed = True
    if md.is_file():
        md.unlink()
    if removed:
        write_agents_and_index()
    return removed
