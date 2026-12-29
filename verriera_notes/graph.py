"""Knowledge graph, heatmap/stats aggregation and search across the vault."""
from __future__ import annotations

import logging
import re
from typing import Any, Dict, List, Optional

from .config import DAILY_DIR
from .habits import summarize
from .helpers import parse_frontmatter, slugify, today_str
from .docs import list_docs
from .vault import list_canvases, list_memos, list_notes, load_channels_doc

RECENT_ENTRIES = 300


def build_graph() -> Dict[str, Any]:
    ch_doc = load_channels_doc()
    cat_map = {c["id"]: c for c in ch_doc.get("categories", [])}
    nodes: Dict[str, Dict[str, Any]] = {}
    edges: List[Dict[str, Any]] = []
    edge_keys = set()

    def add_node(nid: str, label: str, ntype: str, group: str, color: str, meta: Optional[Dict[str, Any]] = None):
        if nid not in nodes:
            nodes[nid] = {"id": nid, "label": label, "type": ntype, "group": group, "color": color, "degree": 0, **(meta or {})}

    def add_edge(src: str, dst: str, kind: str = "link"):
        if not src or not dst or src == dst:
            return
        if src not in nodes or dst not in nodes:
            return
        key = (min(src, dst), max(src, dst), kind)
        if key in edge_keys:
            return
        edge_keys.add(key)
        edges.append({"source": src, "target": dst, "kind": kind})
        nodes[src]["degree"] += 1
        nodes[dst]["degree"] += 1

    # Sections: one group each on the map
    for cat in ch_doc.get("categories", []):
        add_node(f"section:{cat['id']}", cat["name"], "section", cat["id"], cat.get("color") or "#94a3b8", {"refId": cat["id"]})

    # Channels
    ch_colors: Dict[str, str] = {}
    lookup: Dict[str, str] = {}
    for ch in ch_doc.get("channels", []):
        cat = cat_map.get(ch.get("category"), {})
        col = ch.get("color") or cat.get("color") or "#94a3b8"
        ch_colors[ch["id"]] = col
        nid = f"channel:{ch['id']}"
        add_node(nid, f"#{ch['name']}", "channel", ch.get("category") or "general", col, {"refId": ch["id"]})
        add_edge(f"section:{ch.get('category')}", nid, "hierarchy")
        lookup[ch["id"].lower()] = nid
        lookup[ch["name"].lower()] = nid

    # Notes
    notes = list_notes()
    for n in notes:
        nid = f"note:{n['id']}"
        col = ch_colors.get(n["channel"], "#a78bfa")
        add_node(nid, n["title"], "note", n["channel"], col, {"refId": n["id"]})
        add_edge(f"channel:{n['channel']}", nid, "contains")
        lookup[n["id"].lower()] = nid
        lookup[n["title"].lower()] = nid

    # Canvases
    canvases = list_canvases()
    for cv in canvases:
        nid = f"canvas:{cv['id']}"
        col = "#38bdf8"
        add_node(nid, cv["title"], "canvas", cv["channel"], col, {"refId": cv["id"]})
        add_edge(f"channel:{cv['channel']}", nid, "contains")
        lookup[cv["id"].lower()] = nid
        lookup[cv["title"].lower()] = nid

    # Docs (long-form writing) are a group of their own
    docs = list_docs()
    if docs:
        add_node("section:docs", "Docs", "section", "docs", "#34d399", {"refId": "docs"})
    for d in docs:
        nid = f"doc:{d['id']}"
        add_node(nid, d["title"], "doc", "docs", "#34d399", {"refId": d["id"], "folder": d["folder"]})
        add_edge("section:docs", nid, "contains")
        lookup[d["id"].lower()] = nid
        lookup[d["title"].lower()] = nid

    # The newest entries, and older ones that are part of a connection
    memos = list_memos()
    linked_ids = {lk.lower() for item in [*memos, *notes, *docs] for lk in item.get("links", [])}
    shown = [m for i, m in enumerate(memos) if i >= len(memos) - RECENT_ENTRIES or m.get("links") or m["id"].lower() in linked_ids]
    active_dates = set()
    tag_nodes_added = set()
    for m in shown:
        nid = f"memo:{m['id']}"
        text = (m["body"] or m.get("transcriptCorrection") or m.get("transcript") or "").strip()
        # A linked title reads as its title, not as the address behind it.
        first = re.sub(r"\[\[[^\]|]*\|([^\]]*)\]\]", r"\1", text.split("\n")[0][:1000])
        short_label = re.sub(r"^[-*] \[[ xX]\] |[#*_`\[\]]+", "", first).strip()[:60] or m["date"]
        col = ch_colors.get(m["channel"], "#94a3b8")
        add_node(nid, short_label, "memo", m["channel"], col, {"refId": m["id"], "channel": m["channel"], "date": m["date"], "kind": m["kind"]})
        add_edge(f"channel:{m['channel']}", nid, "memo")
        active_dates.add(m["date"])
        lookup[m["id"].lower()] = nid
        if m.get("canvasRef"):
            add_edge(nid, f"canvas:{m['canvasRef']}", "canvas")

    # Daily nodes for active days (cap 20)
    for d in sorted(active_dates)[-20:]:
        nid = f"daily:{d}"
        add_node(nid, d, "daily", "daily", "#f59e0b", {"refId": d})
        for m in shown:
            if m["date"] == d:
                add_edge(nid, f"memo:{m['id']}", "daily-memo")

    # Resolve wikilinks
    def resolve_link(target: str) -> Optional[str]:
        low = target.strip().lower()
        if low in lookup:
            return lookup[low]
        sl = slugify(low, "")
        if sl in lookup:
            return lookup[sl]
        return None

    for n in notes:
        src = f"note:{n['id']}"
        for lk in n.get("links", []):
            dst = resolve_link(lk)
            if not dst:
                dst = f"ghost:{slugify(lk, 'concept')}"
                add_node(dst, lk, "concept", "concept", "#64748b", {"ghost": True, "refId": lk})
                lookup[lk.lower()] = dst
            add_edge(src, dst, "wikilink")

    for d in docs:
        src = f"doc:{d['id']}"
        for lk in d.get("links", []):
            dst = resolve_link(lk)
            if not dst:
                dst = f"ghost:{slugify(lk, 'concept')}"
                add_node(dst, lk, "concept", "concept", "#64748b", {"ghost": True, "refId": lk})
                lookup[lk.lower()] = dst
            add_edge(src, dst, "wikilink")

    for m in shown:
        src = f"memo:{m['id']}"
        for lk in m.get("links", []):
            dst = resolve_link(lk)
            if not dst:
                dst = f"ghost:{slugify(lk, 'concept')}"
                add_node(dst, lk, "concept", "concept", "#64748b", {"ghost": True, "refId": lk})
                lookup[lk.lower()] = dst
            add_edge(src, dst, "wikilink")
        # Shared top tags as soft links (only tags used >= 2 times)
        for tag in m.get("tags", [])[:3]:
            tid = f"tag:{tag.lower()}"
            if tid not in tag_nodes_added:
                count = sum(1 for mm in memos if any(t.lower() == tag.lower() for t in mm.get("tags", [])))
                if count >= 2:
                    add_node(tid, f"#{tag}", "tag", "tag", "#fbbf24", {"refId": tag})
                    tag_nodes_added.add(tid)
            if tid in tag_nodes_added:
                add_edge(src, tid, "tag")

    return {"nodes": list(nodes.values()), "edges": edges}


# A task that is not done in a daily note, as written by app/src/lib/calendar.ts.
OPEN_CALENDAR_TASK = re.compile(
    r"^<!-- verriera:task(?: (\d\d:\d\d)(?:-(\d\d:\d\d))?)? -->\n- \[ \](?: (.*))?$", re.M)


def build_heatmap_and_stats() -> Dict[str, Any]:
    memos = list_memos()
    notes = list_notes()
    canvases = list_canvases()
    by_day: Dict[str, Dict[str, Any]] = {}
    tag_counts: Dict[str, int] = {}
    channel_counts: Dict[str, int] = {}
    open_tasks = 0
    done_tasks = 0

    for m in memos:
        d = m["date"]
        slot = by_day.setdefault(d, {"count": 0, "voice": 0, "sketch": 0, "tasks": 0})
        slot["count"] += 1
        if m["kind"] == "voice":
            slot["voice"] += 1
        if m["kind"] == "sketch" or m.get("canvasRef"):
            slot["sketch"] += 1
        for t in m.get("tasks", []):
            if t["done"]:
                done_tasks += 1
            else:
                open_tasks += 1
                slot["tasks"] += 1
        channel_counts[m["channel"]] = channel_counts.get(m["channel"], 0) + 1
        for tag in m.get("tags", []):
            tag_counts[tag] = tag_counts.get(tag, 0) + 1

    for n in notes:
        for t in n.get("tasks", []):
            if t["done"]:
                done_tasks += 1
            else:
                open_tasks += 1

    daily_saved = 0
    today = today_str()
    if DAILY_DIR.is_dir():
        for p in sorted(DAILY_DIR.glob("*.md")):
            d = p.stem
            if not re.match(r"^\d{4}-\d{2}-\d{2}$", d):
                continue
            try:
                meta, dbody = parse_frontmatter(p.read_text(encoding="utf-8"))
            except OSError:
                continue
            dfocus = str(meta.get("focus") or "").strip()
            if d == today and str(meta.get("updated", ""))[:10] == today:
                if ("<!-- verriera:note" in dbody or
                        ("<!-- verriera:" not in dbody and (dfocus or dbody.strip()))):
                    daily_saved = 1
            if dfocus or dbody.strip():
                slot = by_day.setdefault(d, {"count": 0, "voice": 0, "sketch": 0, "tasks": 0})
                slot["hasDaily"] = True
                if dfocus:
                    slot["dailyFocus"] = dfocus[:80]
                planned = [{"title": title.strip(), "start": start, "end": end}
                           for start, end, title in OPEN_CALENDAR_TASK.findall(dbody)]
                if planned:
                    slot["openTasks"] = planned

    tags = [{"tag": k, "count": v} for k, v in sorted(tag_counts.items(), key=lambda x: (-x[1], x[0].lower()))]
    metrics = {
        "memos": by_day.get(today, {}).get("count", 0),
        "notes": sum(n["updated"][:10] == today for n in notes),
        "canvases": sum(c["updated"][:10] == today for c in canvases),
        "daily": daily_saved,
    }
    try:
        habits = summarize(by_day, metrics)
    except (OSError, ValueError, TypeError, KeyError, AttributeError):
        # A damaged optional tracker must not prevent opening or saving notes.
        logging.exception("Cannot load habit data")
        habits = None
    return {
        "habits": habits,
        "heatmap": by_day,
        "tags": tags,
        "channelCounts": channel_counts,
        "totals": {
            "memos": len(memos),
            "today": by_day.get(today, {}).get("count", 0),
            "notes": len(notes),
            "canvases": len(canvases),
            "openTasks": open_tasks,
            "doneTasks": done_tasks,
        },
    }


def search_all(q: str) -> Dict[str, Any]:
    needle = (q or "").strip().lower()
    if not needle:
        return {"memos": [], "notes": [], "canvases": [], "channels": [], "docs": []}
    doc = load_channels_doc()
    channels = [c for c in doc.get("channels", []) if needle in c["name"].lower() or needle in (c.get("description") or "").lower()]
    memos = [m for m in list_memos(query=needle)][::-1][:25]
    notes = [n for n in list_notes() if needle in str(n.get("source") or "").lower() or needle in n["title"].lower() or needle in n["body"].lower()][:15]
    canvases = [c for c in list_canvases() if needle in c["title"].lower() or needle in (c.get("description") or "").lower()][:10]
    docs = [d for d in list_docs(with_body=True) if needle in d["title"].lower() or needle in d["body"].lower()][:15]
    for d in docs:
        d.pop("body", None)
    return {"channels": channels, "memos": memos, "notes": notes, "canvases": canvases, "docs": docs}
