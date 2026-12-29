"""Vault storage: rooms (channels), memos, notes, daily notes, canvases and the AGENTS/INDEX guides."""
from __future__ import annotations

import json
import re
import threading
import traceback
from contextlib import contextmanager
from datetime import datetime, timedelta
from pathlib import Path
from typing import Any, Dict, Iterator, List, Optional

from .docs import list_docs
from .config import CANVASES_DIR, CHANNELS_DIR, CHANNELS_FILE, DAILY_DIR, DELETED_MEMOS_FILE, MEMOS_DIR, NOTES_DIR, VAULT_DIR
from .helpers import (
    dump_frontmatter,
    patch_header,
    read_json,
    extract_tags,
    extract_tasks,
    extract_urls,
    extract_wikilinks,
    is_day,
    memo_key,
    now_iso,
    parse_frontmatter,
    safe_child,
    short_id,
    slugify,
    today_str,
    write_text_atomic,
)

VAULT_LOCK = threading.RLock()
_MAX_TOMBSTONES = 5000


class MemoConflictError(RuntimeError):
    """Raised when a memo edit's expectedUpdated timestamp is stale."""

    def __init__(self, current: Dict[str, Any]) -> None:
        super().__init__("This entry changed on another device.")
        self.current = current


class SaveConflictError(RuntimeError):
    """A note or canvas changed since the device that is saving it opened it."""

    def __init__(self, kind: str, current: Dict[str, Any]) -> None:
        super().__init__(f"This {kind} changed on another device.")
        self.current = current


def _load_tombstones() -> List[Dict[str, str]]:
    data = read_json(DELETED_MEMOS_FILE)
    if not isinstance(data, list):
        return []
    return [x for x in data if isinstance(x, dict) and isinstance(x.get("id"), str)]


def is_memo_deleted(memo_id: str) -> bool:
    key = memo_key(str(memo_id))
    with VAULT_LOCK:
        return any(entry["id"] == key or entry["id"] == memo_id for entry in _load_tombstones())


def record_deleted_memos(memo_ids: List[str]) -> None:
    keys = list(dict.fromkeys(memo_key(str(m)) for m in memo_ids))
    if not keys:
        return
    with VAULT_LOCK:
        items = [entry for entry in _load_tombstones() if entry["id"] not in keys]
        items.extend({"id": key, "deletedAt": now_iso()} for key in keys)
        if len(items) > _MAX_TOMBSTONES:
            items = items[-_MAX_TOMBSTONES:]
        DELETED_MEMOS_FILE.parent.mkdir(parents=True, exist_ok=True)
        write_text_atomic(DELETED_MEMOS_FILE, json.dumps(items, ensure_ascii=False))


def clear_deleted_memo(memo_id: str) -> None:
    key = memo_key(str(memo_id))
    with VAULT_LOCK:
        items = _load_tombstones()
        kept = [entry for entry in items if entry["id"] != key]
        if len(kept) != len(items):
            write_text_atomic(DELETED_MEMOS_FILE, json.dumps(kept, ensure_ascii=False))


def load_channels_doc() -> Dict[str, Any]:
    """The categories and rooms. Raises when the file cannot be read just now, so no change is saved over it."""
    data = read_json(CHANNELS_FILE)
    doc = data if isinstance(data, dict) else {}
    for group in ("categories", "channels"):
        if not isinstance(doc.get(group), list):
            doc[group] = []
    return doc


def free_room_id(wanted: str, doc: Dict[str, Any]) -> str:
    # "all" stands for every room, here in list_memos and in the app, so no room gets it as its id.
    taken = {c["id"] for c in doc["channels"]} | {"all"}
    cid = wanted
    n = 2
    while cid in taken:
        cid = f"{wanted}-{n}"
        n += 1
    return cid


def save_channels_doc(doc: Dict[str, Any]) -> None:
    CHANNELS_FILE.parent.mkdir(parents=True, exist_ok=True)
    write_text_atomic(CHANNELS_FILE, json.dumps(doc, indent=2, ensure_ascii=False))
    sync_channel_hubs(doc)


_guides_paused = 0


@contextmanager
def guides_once() -> Iterator[None]:
    """For many changes in a row: the generated files (room pages, INDEX.md, Home.md) are written once, at the end.

    By then the changes themselves are saved, so a page that cannot be written must not make them look failed.
    The next save writes these pages again.
    """
    global _guides_paused
    with VAULT_LOCK:
        _guides_paused += 1
        try:
            yield
        finally:
            _guides_paused -= 1
            for write_pages in (sync_channel_hubs, write_agents_and_index):
                try:
                    write_pages()
                except OSError:
                    traceback.print_exc()


def sync_channel_hubs(doc: Optional[Dict[str, Any]] = None) -> None:
    if _guides_paused:
        return
    try:
        doc = doc or load_channels_doc()
    except OSError:
        return  # The entry itself is saved. The next save writes these pages again.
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
            spoken = (m.get("transcriptCorrection") or m.get("transcript") or "").strip()
            preview = re.sub(r"\s+", " ", (m["body"] or spoken).strip())[:110]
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
    box_map = {str(b["id"]): b for b in boxes if b.get("id")}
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
            label = str(b.get("text") or "").replace("\n", " / ").strip()
            if label:
                tag = b.get("type", "node").capitalize()
                lines.append(f"- **[{tag}]** {label}")
        lines.append("")
    links = []
    for e in edges:
        src = box_map.get(str(e.get("fromId") or ""))
        dst = box_map.get(str(e.get("toId") or ""))
        if src and dst:
            sl = str(src.get("text") or src.get("id")).replace("\n", " ").strip()
            dl = str(dst.get("text") or dst.get("id")).replace("\n", " ").strip()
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
    if _guides_paused:
        return
    try:
        doc = load_channels_doc()
    except OSError:
        return  # As in sync_channel_hubs.
    agents_md = """# Verriera Notes Knowledge Vault — LLM Navigation Guide

This folder is a plain-text, local-first personal knowledge vault maintained by **Verriera Notes**.
Every thought, themed room stream, voice transcription, evergreen note, daily log,
and visual concept diagram is stored here as clean flat files.

## Structure
- `ABOUT-ME.md` — who the user is, what they are working on and how they want help. Read it first, if it exists.
- `INDEX.md` — live auto-generated map of all categories, rooms, concept notes, canvases, open tasks, and tags.
- `Home.md` — central hub connecting every major area via `[[wikilinks]]`.
- `channels.json` — ordered category and room registry.
- `channels/<slug>.md` — per-room hub note linking every entry inside that room.
- `memos/YYYY-MM/<id>.md` — atomic timestamped entries (text, voice transcriptions, checklists, link cards, sketches) with YAML frontmatter.
- `notes/<slug>.md` — long-form evergreen notes (drafts, frameworks, guides, reading notes).
- `docs/<folder>/<Title>.md` — documents: essays and longer structured writing, organised in folders. The file is named after the doc's title; its `id` in the frontmatter never changes.
- `trash/docs/<id>.md` — deleted docs waiting to be restored; ignore them when answering questions.
- `daily/YYYY-MM-DD.md` — daily journal & activity index.
- `canvases/<slug>.canvas.json` — full visual concept map geometry, shapes, freehand strokes, and bound connectors.
- `canvases/<slug>.md` — clean Markdown outline of every node and directed arrow on the canvas for fast LLM reading.
- `attachments/` — uploaded images, Screen Pen snapshots, and saved voice clips.

## Conventions
- Connect ideas across rooms with `[[wikilinks]]` and inline `#tags`. A link holds a title or an `id`, as in `[[m_123|shown text]]`.
- Tasks are `- [ ]` lines. `#hot` means now, `#daily` every day, `#horizon` later; a tag on the line above a list counts for the whole list.
- Frontmatter fields: `id`, `channel`, `created`, `updated`, `pinned`, `kind` (`text|voice|sketch|task|link`), `language`, `tags`, `links`, `audio`.
- To answer a question about the user's ideas: read `ABOUT-ME.md` and `INDEX.md` first, follow relevant `channels/<slug>.md`, `canvases/<slug>.md`, or `notes/<slug>.md`, then drill into specific `memos/` entries.
"""
    write_text_atomic((VAULT_DIR / "AGENTS.md"), agents_md)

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

    docs = list_docs()
    if docs:
        idx_lines.append("## Docs")
        idx_lines.append("")
        for d in sorted(docs, key=lambda d: (d["folder"].lower(), d["title"].lower())):
            where = f" ({d['folder']})" if d["folder"] else ""
            idx_lines.append(f"- [[{d['id']}|{d['title']}]]{where} — {d['words']} words")
        idx_lines.append("")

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
        # Hot tasks first, then the newest.
        open_tasks = sorted(reversed(open_tasks), key=lambda row: "#hot" not in row[2].lower())
        for ch, mid, txt in open_tasks[:100]:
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


def _new_content_updated(previous: str = "") -> str:
    now_dt = datetime.now().astimezone()
    candidate = now_dt.isoformat(timespec="microseconds")
    if previous and candidate <= previous:
        try:
            prev_dt = datetime.fromisoformat(previous)
            if prev_dt.tzinfo is None:
                prev_dt = prev_dt.replace(tzinfo=now_dt.tzinfo)
            candidate = (max(now_dt, prev_dt) + timedelta(microseconds=1)).isoformat(timespec="microseconds")
        except ValueError:
            candidate = (now_dt + timedelta(microseconds=1)).isoformat(timespec="microseconds")
    return candidate


def _to_float_or_none(value: Any) -> Optional[float]:
    if value is None or value == "":
        return None
    try:
        return float(value)
    except (TypeError, ValueError):
        return None


def _parse_memo_file(p: Path) -> Dict[str, Any]:
    raw = p.read_text(encoding="utf-8")
    meta, body = parse_frontmatter(raw)
    mid = str(meta.get("id") or p.stem)
    created = str(meta.get("created") or datetime.fromtimestamp(p.stat().st_mtime).astimezone().isoformat(timespec="seconds"))
    updated = str(meta.get("updated") or created)
    content_updated = str(meta.get("contentUpdated") or updated)
    tags = meta.get("tags") if isinstance(meta.get("tags"), list) else []
    merged_tags = list(dict.fromkeys([*tags, *extract_tags(body)]))
    links = extract_wikilinks(body)
    tasks = extract_tasks(body)
    urls = extract_urls(body)
    attachments = meta.get("attachments") if isinstance(meta.get("attachments"), list) else []
    highlights = meta.get("highlights") if isinstance(meta.get("highlights"), list) else []
    return {
        "id": mid,
        "source": meta.get("source"),
        "channel": str(meta.get("channel") or "daily-dump"),
        "created": created,
        "updated": updated,
        "contentUpdated": content_updated,
        "timezone": meta.get("timezone"),
        "date": created[:10],
        "pinned": bool(meta.get("pinned", False)),
        "kind": str(meta.get("kind") or ("task" if tasks and len(tasks) >= 1 and not attachments else "text")),
        "language": meta.get("language"),
        "audio": meta.get("audio"),
        "audioSha256": meta.get("audioSha256"),
        "transcript": meta.get("transcript"),
        "transcriptCorrection": meta.get("transcriptCorrection"),
        "transcriptStatus": meta.get("transcriptStatus"),
        "transcriptError": meta.get("transcriptError"),
        "transcriptModel": meta.get("transcriptModel"),
        "transcriptLanguage": meta.get("transcriptLanguage"),
        "transcriptMixed": meta.get("transcriptMixed"),
        "transcriptDevice": meta.get("transcriptDevice"),
        "transcriptDuration": _to_float_or_none(meta.get("transcriptDuration")),
        "transcriptOriginalDuration": _to_float_or_none(meta.get("transcriptOriginalDuration")),
        "transcriptTruncated": bool(meta.get("transcriptTruncated", False)),
        "transcriptElapsed": _to_float_or_none(meta.get("transcriptElapsed")),
        "transcriptUpdated": meta.get("transcriptUpdated"),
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
               pinned_only: bool = False, *, strict: bool = False) -> List[Dict[str, Any]]:
    if not MEMOS_DIR.is_dir():
        return []
    out = []
    q = (query or "").strip().lower()
    t = (tag or "").strip().lstrip("#").lower()
    for p in MEMOS_DIR.rglob("*.md"):
        try:
            m = _parse_memo_file(p)
        except Exception:
            if strict:
                raise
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
        tr_text = f"{m.get('transcript') or ''} {m.get('transcriptCorrection') or ''}".lower()
        if q and q not in str(m["source"] or "").lower() and q not in m["body"].lower() and q not in tr_text and q not in hl_text.lower() and q not in m["channel"].lower() and not any(q in x.lower() for x in m["tags"]):
            continue
        out.append(m)
    out.sort(key=lambda x: x["created"])
    return out


def create_memo(payload: Dict[str, Any]) -> Dict[str, Any]:
    with VAULT_LOCK:
        body = str(payload.get("body") or "").strip()
        attachments = payload.get("attachments") if isinstance(payload.get("attachments"), list) else []
        audio = payload.get("audio")
        if not body and not attachments and not audio:
            raise ValueError("Memo cannot be empty.")
        mid = payload.get("id") or short_id("m")
        mid = memo_key(str(mid))
        if _find_memo_file(mid):
            raise ValueError("This memo already exists.")
        created = str(payload.get("created") or "")
        if not is_day(created[:10]):
            created = now_iso()
        if len(created) == 10:
            created = f"{created}T{datetime.now().strftime('%H:%M:%S')}{datetime.now().astimezone().strftime('%z')[:3]}:{datetime.now().astimezone().strftime('%z')[3:]}"
        ts_now = now_iso()
        content_ts = _new_content_updated()
        tags = list(dict.fromkeys([*(payload.get("tags") or []), *extract_tags(body)]))
        links = extract_wikilinks(body)
        tasks = extract_tasks(body)
        kind = payload.get("kind") or ("voice" if audio else ("sketch" if payload.get("canvasRef") else ("task" if tasks else ("link" if extract_urls(body) and len(body.splitlines()) <= 2 else "text"))))
        meta = {
            "id": mid,
            "source": payload.get("source") or "memo",
            "channel": str(payload.get("channel") or "inbox"),
            "created": created,
            "updated": ts_now,
            "contentUpdated": content_ts,
            "timezone": payload.get("timezone"),
            "pinned": bool(payload.get("pinned", False)),
            "kind": kind,
            "language": payload.get("language"),
            "audio": audio,
            "audioSha256": payload.get("audioSha256"),
            "transcript": payload.get("transcript"),
            "transcriptCorrection": payload.get("transcriptCorrection"),
            "transcriptStatus": payload.get("transcriptStatus"),
            "transcriptError": payload.get("transcriptError"),
            "transcriptModel": payload.get("transcriptModel"),
            "transcriptLanguage": payload.get("transcriptLanguage"),
            "transcriptMixed": payload.get("transcriptMixed"),
            "transcriptDevice": payload.get("transcriptDevice"),
            "transcriptDuration": payload.get("transcriptDuration"),
            "transcriptOriginalDuration": payload.get("transcriptOriginalDuration"),
            "transcriptTruncated": True if payload.get("transcriptTruncated") else None,
            "transcriptElapsed": payload.get("transcriptElapsed"),
            "transcriptUpdated": payload.get("transcriptUpdated"),
            "canvasRef": payload.get("canvasRef"),
            "replyTo": payload.get("replyTo"),
            "attachments": attachments,
            "highlights": payload.get("highlights") if isinstance(payload.get("highlights"), list) else [],
            "tags": tags,
            "links": links,
        }
        p = _memo_path(mid, created)
        write_text_atomic(p, dump_frontmatter(meta, body))
        clear_deleted_memo(mid)
        write_agents_and_index()
        sync_channel_hubs()
        return _parse_memo_file(p)


def _patch_already_saved(memo: Dict[str, Any], patch: Dict[str, Any]) -> bool:
    def same(key: str, value: Any) -> bool:
        if key == "body":
            return str(value or "").replace("\r\n", "\n").strip() == memo["body"].strip()
        if key == "tags":
            return set(value or []) <= set(memo["tags"])
        return (memo.get(key) or None) == (value or None)

    return bool(patch) and all(same(key, value) for key, value in patch.items())


def update_memo(memo_id: str, patch: Dict[str, Any], *, expected_updated: Optional[str] = None) -> Dict[str, Any]:
    with VAULT_LOCK:
        p = _find_memo_file(memo_id)
        if not p:
            raise FileNotFoundError(memo_id)
        raw = p.read_text(encoding="utf-8")
        meta, body = parse_frontmatter(raw)
        before = meta.copy()
        current_content_updated = str(meta.get("contentUpdated") or meta.get("updated") or "")
        if expected_updated and current_content_updated and expected_updated != current_content_updated:
            current = _parse_memo_file(p)
            if _patch_already_saved(current, patch):
                # The same edit sent again because the first reply never reached the phone.
                return current
            raise MemoConflictError(current)
        if "body" in patch and patch["body"] is not None:
            body = str(patch["body"])
        content_keys = ("channel", "pinned", "kind", "canvasRef", "replyTo", "attachments", "highlights", "transcriptCorrection", "timezone")
        for key in (*content_keys, "language", "audio"):
            if key in patch:
                meta[key] = patch[key]
        meta["id"] = meta.get("id") or memo_id
        ts_now = now_iso()
        meta["updated"] = ts_now
        if "body" in patch or any(k in patch for k in (*content_keys, "tags")):
            meta["contentUpdated"] = _new_content_updated(current_content_updated)
        explicit_tags = patch["tags"] if isinstance(patch.get("tags"), list) else (meta.get("tags") if isinstance(meta.get("tags"), list) else [])
        meta["tags"] = list(dict.fromkeys([*explicit_tags, *extract_tags(body)])) if "body" in patch else explicit_tags
        # If body removed a tag, keep only body tags + any explicit tags passed in patch
        if "body" in patch and "tags" not in patch:
            meta["tags"] = extract_tags(body)
        meta["links"] = extract_wikilinks(body)
        changed = {k: v for k, v in meta.items() if v != before.get(k)}
        write_text_atomic(p, patch_header(raw, changed, body if "body" in patch else None))
        write_agents_and_index()
        sync_channel_hubs()
        return _parse_memo_file(p)


def update_memo_transcript(memo_id: str, fields: Dict[str, Any]) -> Optional[Dict[str, Any]]:
    """Atomically patch only transcript metadata fields without touching user body or corrections."""
    allowed = {
        "language", "transcript", "transcriptStatus", "transcriptError",
        "transcriptModel", "transcriptLanguage", "transcriptMixed", "transcriptDevice",
        "transcriptDuration", "transcriptOriginalDuration", "transcriptTruncated",
        "transcriptElapsed", "transcriptUpdated",
    }
    with VAULT_LOCK:
        p = _find_memo_file(memo_id)
        if not p:
            return None
        raw = p.read_text(encoding="utf-8")
        changes = {k: v for k, v in fields.items() if k in allowed}
        changes["updated"] = now_iso()
        write_text_atomic(p, patch_header(raw, changes, body=None))
        write_agents_and_index()
        sync_channel_hubs()
        return _parse_memo_file(p)


def delete_memo(memo_id: str) -> bool:
    with VAULT_LOCK:
        p = _find_memo_file(memo_id)
        if not p:
            return False
        p.unlink()
        record_deleted_memos([memo_id])
        write_agents_and_index()
        sync_channel_hubs()
        return True


def delete_channel_memos(channel_id: str) -> List[str]:
    """Delete every entry of a room. Remember them, so a device that sends one again cannot bring it back."""
    deleted = []
    with VAULT_LOCK:
        try:
            for m in list_memos():
                # Not list_memos(channel=...): for a room with the id "all" that is every entry there is.
                if m["channel"] != channel_id:
                    continue
                p = _find_memo_file(m["id"])
                if p and p.is_file():
                    p.unlink()
                    deleted.append(m["id"])
        finally:
            record_deleted_memos(deleted)
    return deleted


def note_title(meta: Dict[str, Any], body: str, stem: str) -> str:
    title = str(meta.get("title") or "")
    if not title:
        for line in body.splitlines():
            if line.startswith("# "):
                title = line[2:].strip()
                break
    return title or stem.replace("-", " ").title()


def _parse_note_file(p: Path) -> Dict[str, Any]:
    raw = p.read_text(encoding="utf-8")
    meta, body = parse_frontmatter(raw)
    title = note_title(meta, body, p.stem)
    return {
        "id": p.stem,
        "source": meta.get("source"),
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


def list_notes(*, strict: bool = False) -> List[Dict[str, Any]]:
    if not NOTES_DIR.is_dir():
        return []
    out = []
    for p in sorted(NOTES_DIR.glob("*.md")):
        try:
            out.append(_parse_note_file(p))
        except Exception:
            if strict:
                raise
            continue
    out.sort(key=lambda x: x["updated"], reverse=True)
    return out


def save_note(note_id: Optional[str], payload: Dict[str, Any], *, expected_updated: Optional[str] = None) -> Dict[str, Any]:
    with VAULT_LOCK:
        NOTES_DIR.mkdir(parents=True, exist_ok=True)
        title = str(payload.get("title") or "").strip() or "Untitled Note"
        nid = slugify(note_id or title, short_id("note"))
        p = safe_child(NOTES_DIR, f"{nid}.md")
        created = now_iso()
        raw = p.read_text(encoding="utf-8") if p.is_file() else ""
        current = _parse_note_file(p) if raw else None
        if raw:
            old_meta, _ = parse_frontmatter(raw)
            created = str(old_meta.get("created") or created)
        body = str(payload.get("body") if payload.get("body") is not None else f"# {title}\n\n")
        channel = str(payload.get("channel") or "ideas")
        kind = str(payload.get("kind") or "note")
        if current and expected_updated and expected_updated != current["updated"]:
            if (title, channel, kind, body.replace("\r\n", "\n").strip()) == (
                    current["title"], current["channel"], current["kind"], current["body"].strip()):
                # The same save sent again because the first reply never arrived.
                return current
            raise SaveConflictError("note", current)
        meta = {
            **({} if raw else {"source": payload.get("source", "note")}),
            "id": nid,
            "title": title,
            "channel": channel,
            "kind": kind,
            "created": created,
            "updated": _new_content_updated(current["updated"] if current else ""),
            "tags": extract_tags(body),
            "links": extract_wikilinks(body),
        }
        write_text_atomic(p, patch_header(raw, meta, body))
        write_agents_and_index()
        return _parse_note_file(p)


def delete_note(note_id: str) -> bool:
    p = safe_child(NOTES_DIR, f"{Path(note_id).name}.md")
    with VAULT_LOCK:
        if not p.is_file():
            return False
        p.unlink()
        write_agents_and_index()
    return True


def get_daily_note(day: str) -> Dict[str, Any]:
    if not is_day(day):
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
    if not is_day(day):
        raise ValueError("Invalid date")
    DAILY_DIR.mkdir(parents=True, exist_ok=True)
    p = DAILY_DIR / f"{day}.md"
    body = str(payload.get("body") or "")
    raw = p.read_text(encoding="utf-8") if p.is_file() else ""
    meta = {
        **({} if raw else {"source": "daily-entry"}),
        "type": "daily",
        "date": day,
        "focus": str(payload.get("focus") or ""),
        "mood": str(payload.get("mood") or ""),
        "updated": now_iso(),
        "tags": extract_tags(body),
        "links": extract_wikilinks(body),
    }
    write_text_atomic(p, patch_header(raw, meta, body))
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
    data = json.loads(p.read_text(encoding="utf-8"))
    if not data.get("updated"):
        data["updated"] = datetime.fromtimestamp(p.stat().st_mtime).astimezone().isoformat(timespec="seconds")
    return data


def _canvas_fields(payload: Dict[str, Any]) -> Dict[str, Any]:
    return {
        "title": str(payload.get("title") or "Untitled Canvas").strip(),
        "channel": str(payload.get("channel") or "projects"),
        "description": str(payload.get("description") or ""),
        "background": str(payload.get("background") or "dots"),
        "nodes": payload.get("nodes") if isinstance(payload.get("nodes"), list) else [],
    }


def save_canvas(canvas_id: Optional[str], payload: Dict[str, Any], *, expected_updated: Optional[str] = None) -> Dict[str, Any]:
    with VAULT_LOCK:
        CANVASES_DIR.mkdir(parents=True, exist_ok=True)
        fields = _canvas_fields(payload)
        cid = slugify(canvas_id or fields["title"], short_id("canvas"))
        p = safe_child(CANVASES_DIR, f"{cid}.canvas.json")
        try:
            current = get_canvas(cid)
        except (FileNotFoundError, ValueError, AttributeError):
            current = None
        same_drawing = bool(current) and _canvas_fields(current) == fields
        if same_drawing:
            # A repeated save, or only the view moved. Panning on one device must not
            # count as a change that conflicts with drawing on the other.
            updated = current["updated"]
        elif current and expected_updated and expected_updated != current["updated"]:
            raise SaveConflictError("canvas", current)
        else:
            updated = _new_content_updated(current["updated"] if current else "")
        doc = {
            "id": cid,
            **{k: fields[k] for k in ("title", "channel", "description", "background")},
            "viewport": payload.get("viewport") or {"x": 0, "y": 0, "zoom": 1},
            "nodes": fields["nodes"],
            "updated": updated,
        }
        if doc != current:
            write_text_atomic(p, json.dumps(doc, indent=2, ensure_ascii=False))
        outline = CANVASES_DIR / f"{cid}.md"
        if not same_drawing or not outline.is_file():
            # The outline and the index do not contain the view, so moving it leaves them alone.
            write_text_atomic(outline, canvas_to_markdown(doc))
            write_agents_and_index()
        return doc


def delete_canvas(canvas_id: str) -> bool:
    cid = Path(canvas_id).name
    p = safe_child(CANVASES_DIR, f"{cid}.canvas.json")
    md = safe_child(CANVASES_DIR, f"{cid}.md")
    removed = False
    with VAULT_LOCK:
        if p.is_file():
            p.unlink()
            removed = True
        if md.is_file():
            md.unlink()
        if removed:
            write_agents_and_index()
    return removed
