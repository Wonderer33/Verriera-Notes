"""The text an AI gets: who the user is, and the notes from the sections they chose."""
from __future__ import annotations

import re
from datetime import date, timedelta
from typing import Any, Dict, List, Optional, Set

from .config import CANVASES_DIR, DAILY_DIR, VAULT_DIR
from .docs import list_docs
from .helpers import now_iso, parse_frontmatter, today_str, write_text_atomic
from .vault import VAULT_LOCK, list_canvases, list_memos, list_notes, load_channels_doc

ABOUT_FILE = VAULT_DIR / "ABOUT-ME.md"
ABOUT_LIMIT = 20_000
# Items whose room no longer exists.
OTHER = "other"


def read_about() -> str:
    try:
        return ABOUT_FILE.read_text(encoding="utf-8").strip()
    except OSError:
        return ""


def save_about(text: str) -> str:
    text = text.strip()
    if len(text) > ABOUT_LIMIT:
        raise ValueError(f"Keep this under {ABOUT_LIMIT} characters.")
    with VAULT_LOCK:
        if text:
            write_text_atomic(ABOUT_FILE, text + "\n")
        elif ABOUT_FILE.exists():
            ABOUT_FILE.unlink()
    return text


def _spoken(memo: Dict[str, Any]) -> str:
    return (memo.get("transcriptCorrection") or memo.get("transcript") or "").strip()


def build_bundle(sections: Optional[Set[str]] = None, *, docs: bool = True, calendar: bool = True,
                 days: Optional[int] = None) -> Dict[str, Any]:
    """Markdown for pasting into an AI. sections=None means every section; days limits entries and calendar notes."""
    doc = load_channels_doc()
    categories = doc.get("categories", [])
    known = {c["id"] for c in categories}
    rooms = {c["id"]: c for c in doc.get("channels", [])}
    since = (date.fromisoformat(today_str()) - timedelta(days=days - 1)).isoformat() if days else ""

    def section_of(room_id: str) -> str:
        category = rooms.get(room_id, {}).get("category")
        return category if category in known else OTHER

    def wanted(room_id: str) -> bool:
        return sections is None or section_of(room_id) in sections

    def place(room_id: str) -> str:
        name = rooms.get(room_id, {}).get("name") or room_id
        section = next((c["name"] for c in categories if c["id"] == section_of(room_id)), "")
        return f"{section} / {name}" if section else name

    all_memos = [m for m in list_memos() if wanted(m["channel"])]
    memos = [m for m in all_memos if m["date"] >= since]
    notes = [n for n in list_notes() if wanted(n["channel"])]
    canvases = [c for c in list_canvases() if wanted(c["channel"])]
    doc_rows = list_docs(with_body=True) if docs else []

    parts: List[str] = [
        "# My notes, for my AI assistant",
        "",
        "These are my own notes from Verriera Notes. Use them to understand what I'm working on and to help me better. "
        "Refer to a note by its title when you use it. Tell me when my notes don't answer a question.",
        "",
        f"_Copied {now_iso()[:16].replace('T', ' ')}. Contains {len(memos)} of {len(all_memos)} entries"
        + (f" (from {since} on)" if since else "") + f", {len(notes)} notes, {len(doc_rows)} docs and {len(canvases)} canvases._",
    ]
    about = read_about()
    if about:
        parts += ["", "## About me", "", about]

    parts += ["", "## Sections and rooms", ""]
    for cat in [*categories, {"id": OTHER, "name": "Other"}]:
        mine = [c for c in rooms.values() if section_of(c["id"]) == cat["id"] and wanted(c["id"])]
        if not mine:
            continue
        parts.append(f"- **{cat['name']}**")
        for c in mine:
            about_room = (c.get("description") or "").strip()
            parts.append(f"  - {c['name']}" + (f": {about_room}" if about_room else ""))

    tasks = [(m, t) for m in all_memos for t in m.get("tasks", []) if not t["done"]]
    if tasks:
        parts += ["", "## Open tasks", "", "`#hot` means now, `#daily` every day, `#horizon` later.", ""]
        parts += [f"- [ ] {t['text']} ({place(m['channel'])})" for m, t in reversed(tasks)]

    if notes:
        parts += ["", "## Notes"]
        for n in notes:
            parts += ["", f"### {n['title']}", f"_{place(n['channel'])} · updated {n['updated'][:10]}_", "", n["body"].strip()]
    if doc_rows:
        parts += ["", "## Docs"]
        for d in doc_rows:
            parts += ["", f"### {d['title']}", f"_{d['folder'] or 'Docs'} · updated {d['updated'][:10]}_", "", d["body"].strip()]
    outlines = []
    for c in canvases:
        md = CANVASES_DIR / f"{c['id']}.md"
        if md.is_file():
            outlines += ["", parse_frontmatter(md.read_text(encoding="utf-8"))[1].strip()]
    if outlines:
        parts += ["", "## Canvases", *outlines]

    if calendar and DAILY_DIR.is_dir():
        diary = []
        for p in sorted(DAILY_DIR.glob("*.md"), reverse=True):
            if not re.fullmatch(r"\d{4}-\d{2}-\d{2}", p.stem) or p.stem < since:
                continue
            meta, body = parse_frontmatter(p.read_text(encoding="utf-8"))
            # The calendar keeps its item settings in HTML comments.
            # Searched only up to the last end mark: many start marks without an end would take very long.
            ended = body.rfind("-->") + 4
            body = (re.sub(r"<!--.*?-->\n?", "", body[:ended], flags=re.S) + body[ended:]).strip() if ended > 3 else body.strip()
            focus = str(meta.get("focus") or "").strip()
            if focus or body:
                diary += ["", f"### {p.stem}" + (f": {focus}" if focus else ""), *([body] if body else [])]
        if diary:
            parts += ["", "## Calendar", *diary]

    if memos:
        parts += ["", "## Entries, newest first"]
        titles = {m["id"]: re.sub(r"[#*_`\[\]]+", "", (m["body"] or _spoken(m)).strip().split("\n")[0])[:60] for m in all_memos}
        for m in reversed(memos):
            text = m["body"].strip()
            spoken = _spoken(m)
            if spoken and spoken not in text:
                text = f"{text}\n\n{spoken}".strip()
            parts += ["", f"### {m['created'][:16].replace('T', ' ')} · {place(m['channel'])}", text]
            linked = [titles[x] for x in m.get("links", []) if titles.get(x)]
            if linked:
                parts.append("Connected to: " + "; ".join(linked))
            for h in m.get("highlights") or []:
                parts.append(f"> {h.get('quote', '')}" + (f" ({h['note']})" if h.get("note") else ""))

    markdown = "\n".join(parts).strip() + "\n"
    return {"markdown": markdown, "words": len(markdown.split()), "entries": len(memos), "totalEntries": len(all_memos)}
