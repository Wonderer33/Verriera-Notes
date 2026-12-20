"""Habit definitions and per-day check-ins, serialized with other vault writes."""
import json
import logging
from datetime import date, datetime, timedelta, timezone
from uuid import uuid4

from .config import VAULT_DIR
from .helpers import today_str, write_text_atomic
from .vault import VAULT_LOCK

DEFS = VAULT_DIR / "habits.json"
LOGS = VAULT_DIR / "habit-logs.json"


def read(path):
    return json.loads(path.read_text(encoding="utf-8")) if path.exists() else {}


def write(path, data):
    write_text_atomic(path, json.dumps(data, ensure_ascii=False, indent=2))


def integer(value, low=1, high=9999):
    if type(value) is not int or not low <= value <= high:
        raise ValueError("Invalid count")
    return value


def definition(data, old=None):
    if not isinstance(data, dict):
        raise ValueError("Invalid habit")
    item = {**(old or {}), **data}
    name = item.get("name")
    days = item.get("days", list(range(7)))
    source = item.get("source", "")
    archived = item.get("archived", False)
    if (not isinstance(name, str) or not 1 <= len(name.strip()) <= 80
            or not isinstance(days, list) or not 1 <= len(days) <= 7
            or source not in ("", "docs", "notes", "memos", "daily", "canvases")
            or type(archived) is not bool):
        raise ValueError("Invalid habit")
    weekly = integer(item.get("weekly", 0), 0, 7)
    duration = integer(item.get("duration", 0), 0, 9999)
    until = ""
    if duration:
        # Count today as day one. Editing the label or schedule must not restart the timer.
        if old and duration == old.get("duration"):
            until = old["until"]
        else:
            until = (date.fromisoformat(today_str()) + timedelta(days=duration - 1)).isoformat()
    return {
        "id": old["id"] if old else uuid4().hex, "name": name.strip(),
        "days": list(range(7)) if weekly else sorted({integer(d, 0, 6) for d in days}),
        "duration": duration, "until": until,
        "weekly": weekly, "target": integer(item.get("target", 1)),
        "archived": archived, "source": source,
        "start": old["start"] if old else today_str(),
    }


def check(habit, data, logs):
    day = data.get("date")
    stamp = data.get("updatedAt")
    if not isinstance(day, str) or date.fromisoformat(day).isoformat() != day or not isinstance(stamp, str):
        raise ValueError("Invalid date")
    dt = datetime.fromisoformat(stamp.replace("Z", "+00:00"))
    if not dt.tzinfo or dt > datetime.now(timezone.utc) + timedelta(minutes=5):
        raise ValueError("Invalid timestamp")
    stamp = dt.astimezone(timezone.utc).isoformat(timespec="microseconds")
    row = logs.setdefault(day, {})
    key = habit["id"]
    prev = row.get(key, {})
    if stamp <= prev.get("updatedAt", ""):
        return
    note = data.get("note", prev.get("note", ""))
    if not isinstance(note, str) or len(note) > 280:
        raise ValueError("Invalid reflection")
    value = integer(data.get("value", prev.get("value", 0)), 0, 999999)
    row[key] = {"value": value, "completed": value >= habit["target"], "updatedAt": stamp,
                "note": note.strip(), "manual": "value" in data or prev.get("manual", False)}
    write(LOGS, logs)


def change(method, key, data):
    with VAULT_LOCK:
        doc = read(DEFS)
        items = doc.setdefault("items", [])
        if key:
            habit = next((h for h in items if h["id"] == key), None)
            if not habit:
                raise KeyError(key)
            if method == "POST":
                return check(habit, data, read(LOGS))
            if method == "DELETE":
                logs = read(LOGS)
                for row in logs.values():
                    row.pop(key, None)
                write(LOGS, {d: row for d, row in logs.items() if row})
                items.remove(habit)
            else:
                updated = definition(data, habit)
                items[items.index(habit)] = updated
                if updated["target"] != habit["target"]:
                    logs = read(LOGS)
                    entry = logs.get(today_str(), {}).get(key)
                    if entry:
                        entry["completed"] = entry["value"] >= updated["target"]
                        write(LOGS, logs)
        elif "order" in data:
            order = data["order"]
            index = {h["id"]: h for h in items}
            if (not isinstance(order, list) or len(order) != len(items)
                    or not all(isinstance(k, str) for k in order) or set(order) != set(index)):
                raise ValueError("Refresh before reordering")
            doc["items"] = [index[k] for k in order]
        elif data.get("dismiss") is not True:
            batch = data.get("items", [data])
            if not isinstance(batch, list) or not 1 <= len(batch) <= 10:
                raise ValueError("Invalid habits")
            items.extend(definition(h) for h in batch)
        doc["dismissed"] = True
        write(DEFS, doc)


def doc_saved():
    # A user can close Docs without revisiting Home before midnight.
    try:
        if DEFS.exists() and any(h["source"] == "docs" and not h["archived"]
                                 for h in read(DEFS).get("items", [])):
            summarize({}, {})
    except (OSError, ValueError, TypeError, KeyError, AttributeError):
        logging.exception("Cannot update Doc habits")


def summarize(by_day, metrics):
    today = today_str()
    with VAULT_LOCK:
        doc = read(DEFS)
        items = doc.get("items", [])
        logs = read(LOGS)
        if any(h["source"] == "docs" and not h["archived"] for h in items):
            from .docs import list_docs
            metrics["docs"] = sum(d["updated"][:10] == today for d in list_docs())
        changed = False
        for h in items:
            if h.get("until") and today > h["until"]:
                continue
            if h["archived"] or h["source"] not in metrics or date.fromisoformat(today).weekday() not in h["days"]:
                continue
            row = logs.setdefault(today, {})
            prev = row.get(h["id"], {})
            value = metrics.get(h["source"], 0)
            if not prev.get("manual") and value > prev.get("value", 0):
                row[h["id"]] = {**prev, "value": value, "completed": value >= h["target"],
                                "note": prev.get("note", ""), "manual": False}
                changed = True
        if changed:
            write(LOGS, logs)
    for day, row in logs.items():
        names = [h["name"] for h in items if row.get(h["id"], {}).get("completed")]
        if names:
            by_day.setdefault(day, {"count": 0, "voice": 0, "sketch": 0, "tasks": 0})["habits"] = names
    cutoff = (date.fromisoformat(today) - timedelta(days=95)).isoformat()
    return {"items": items, "dismissed": bool(doc.get("dismissed")), "metrics": metrics,
            "logs": {d: row for d, row in logs.items() if d >= cutoff}}
