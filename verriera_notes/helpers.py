"""Small helpers: slugs, atomic writes, ids, safe paths, frontmatter, wikilinks, tags, tasks and URLs."""
from __future__ import annotations

import hashlib
import json
import os
import re
import secrets
import tempfile
import time
from datetime import date, datetime
from pathlib import Path
from typing import Any, Dict, Iterator, List, Tuple



def slugify(text: str, fallback: str = "item") -> str:
    raw = (text or "").strip().lower()
    raw = re.sub(r"[^\w\s-]", "", raw, flags=re.UNICODE)
    raw = re.sub(r"[\s_]+", "-", raw).strip("-")
    slug = raw[:80].rstrip("-") or fallback
    return f"item-{slug}" if re.fullmatch(r"con|prn|aux|nul|com[0-9]|lpt[0-9]", slug, re.I) else slug


def write_bytes_atomic(path: Path, data: bytes) -> None:
    # Preserve the last complete file if writing or replacement fails.
    path.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as tmp:
        pending = Path(tmp.name)
        try:
            tmp.write(data)
            tmp.flush()
            os.fsync(tmp.fileno())
        except Exception:
            pending.unlink(missing_ok=True)
            raise
    try:
        for attempt in range(10):
            try:
                pending.replace(path)
                break
            except PermissionError:
                # Windows refuses while a backup, antivirus or sync program has the file open for a moment.
                if attempt == 9:
                    raise
                time.sleep(0.05)
    finally:
        pending.unlink(missing_ok=True)


def write_text_atomic(path: Path, text: str) -> None:
    # Half an emoji, left where text was cut, has no UTF-8 form. It must not stop the rest from being saved.
    write_bytes_atomic(path, text.encode("utf-8", "replace"))


def read_json(path: Path, *, keep_damaged: bool = True) -> Any:
    """The JSON in a file, or None when there is no file or it is damaged.

    A file that another program has open (backup, antivirus, sync) raises after a few tries: taking it for an
    empty one would make the next save replace everything in it. A damaged file is copied beside the original
    first, for the same reason.
    """
    for attempt in range(10):
        try:
            raw = path.read_bytes()
            break
        except FileNotFoundError:
            return None
        except OSError:
            if attempt == 9:
                raise
            time.sleep(0.05)
    try:
        return json.loads(raw)
    except (ValueError, RecursionError):
        if keep_damaged and raw.strip(b"\0 \r\n\t"):
            copy = path.with_name(f"{path.stem}.damaged-{hashlib.sha256(raw).hexdigest()[:8]}{path.suffix}")
            if not copy.exists():
                write_bytes_atomic(copy, raw)
        return None


def memo_key(value: str) -> str:
    return slugify(value, short_id("m")).replace("-", "_")


def new_id(folder: Path, title: str) -> str:
    base = slugify(str(title), "item")
    candidate = base
    suffix = 1
    while (folder / f"{candidate}.md").exists() or (folder / f"{candidate}.canvas.json").exists():
        suffix += 1
        tail = f"-{suffix}"
        candidate = base[:80-len(tail)].rstrip("-") + tail
    return candidate


def now_iso() -> str:
    return datetime.now().astimezone().isoformat(timespec="seconds")


def today_str() -> str:
    return date.today().isoformat()


def is_day(value: Any) -> bool:
    """Whether this is a real date written as YYYY-MM-DD."""
    try:
        return isinstance(value, str) and date.fromisoformat(value).isoformat() == value
    except ValueError:
        return False


def short_id(prefix: str = "m") -> str:
    return f"{prefix}_{datetime.now().strftime('%H%M%S')}_{secrets.token_hex(3)}"


def safe_child(base: Path, rel: str) -> Path:
    # Check before resolve(): on Windows, resolving a \\server\share path already contacts that server.
    if os.name == "nt" and Path(rel).anchor:
        raise ValueError("Invalid path")
    resolved_base = base.resolve()
    target = (resolved_base / rel).resolve()
    if resolved_base != target and resolved_base not in target.parents:
        raise ValueError("Invalid path")
    return target


def split_lines(text: str, keepends: bool = False) -> List[str]:
    """Like str.splitlines, but only at real line ends. That one also cuts at characters such as U+2028,
    which pasted text can hold in the middle of a line."""
    lines = re.findall(r"[^\n]*\n|[^\n]+", text)
    return lines if keepends else [line.rstrip("\n").removesuffix("\r") for line in lines]


def parse_frontmatter(text: str) -> Tuple[Dict[str, Any], str]:
    if not text.startswith("---"):
        return {}, text
    lines = split_lines(text)
    if not lines or lines[0].strip() != "---":
        return {}, text
    end = None
    for idx in range(1, len(lines)):
        if lines[idx].rstrip() == "---":
            end = idx
            break
    if end is None:
        return {}, text
    meta: Dict[str, Any] = {}
    for line in lines[1:end]:
        if not line or line[0].isspace() or line.startswith("#") or ":" not in line:
            continue
        key, val = line.split(":", 1)
        key = key.strip()
        val = val.strip()
        if val.startswith("[") and val.endswith("]"):
            try:
                meta[key] = json.loads(val)
            except ValueError:
                inner = val[1:-1].strip()
                meta[key] = [x.strip().strip('"').strip("'") for x in inner.split(",") if x.strip()] if inner else []
        elif val.lower() in ("true", "false"):
            meta[key] = val.lower() == "true"
        elif val.startswith('"') and val.endswith('"'):
            try:
                meta[key] = json.loads(val)
            except ValueError:
                meta[key] = val[1:-1]
        elif val == "" or val.lower() == "null":
            meta[key] = None
        else:
            meta[key] = val
    body = "\n".join(lines[end + 1:]).lstrip("\r\n")
    return meta, body


def dump_frontmatter(meta: Dict[str, Any], body: str) -> str:
    lines = ["---"]
    for key, val in meta.items():
        if val is None:
            continue
        if isinstance(val, bool):
            lines.append(f"{key}: {'true' if val else 'false'}")
        elif isinstance(val, (list, dict)):
            lines.append(f"{key}: {json.dumps(val, ensure_ascii=False)}")
        elif isinstance(val, (int, float)):
            lines.append(f"{key}: {val}")
        else:
            s = str(val)
            if any(c in s for c in (":", "#", '"', "\n", "\r", "[", "]")) or s != s.strip() or s.lower() in ("true", "false", "null"):
                lines.append(f"{key}: {json.dumps(s, ensure_ascii=False)}")
            else:
                lines.append(f"{key}: {s}")
    lines.append("---")
    if body:
        return "\n".join(lines) + "\n\n" + body.rstrip() + "\n"
    return "\n".join(lines) + "\n"


def patch_header(raw: str, changes: Dict[str, Any], body: str | None = None) -> str:
    """Replace only managed top-level fields. Leave arbitrary YAML and body untouched."""
    lines = split_lines(raw, keepends=True)
    nl = "\r\n" if lines and lines[0].endswith("\r\n") else "\n"
    if not lines or lines[0].rstrip() != "---":
        return dump_frontmatter(changes, raw if body is None else body)
    end = next((i for i in range(1, len(lines)) if lines[i].rstrip() == "---"), None)
    if end is None:
        raise ValueError("Unclosed frontmatter")
    kept = []
    skipping = False
    for line in lines[1:end]:
        if skipping and (line.startswith((" ", "\t", "- ")) and not line.lstrip().startswith("#")):
            continue
        skipping = False
        key, sep, _ = line.partition(":")
        if sep and key.rstrip().strip("\"'") in changes:
            skipping = True
            continue
        kept.append(line)
    fields = split_lines(dump_frontmatter(changes, ""))[1:-1]
    tail = "".join(lines[end:]) if body is None else "---" + nl + nl + body.rstrip() + nl
    return lines[0] + "".join(kept) + "".join(f + nl for f in fields) + tail


def _wikilink_targets(text: str) -> Iterator[str]:
    """What stands before | or # in every [[link]].

    One pass without a pattern: entries are read again at every load, and text made of "[[[[" (an imported one can
    hold it) would keep a pattern busy for hours.
    """
    start = text.find("[[")
    end = -1
    while start >= 0:
        if end < start + 2:
            end = text.find("]", start + 2)
            if end < 0:
                return
        after = start + 1
        if not text.startswith("]]", end):
            after = end + 1
        elif end > start + 2 and text[start + 2] not in "|#":
            yield re.split(r"[|#]", text[start + 2:end], maxsplit=1)[0]
            after = end + 2
        start = text.find("[[", after)


def extract_wikilinks(text: str) -> List[str]:
    seen = set()
    out = []
    for item in _wikilink_targets(text or ""):
        clean = item.strip()
        if clean and clean.lower() not in seen:
            seen.add(clean.lower())
            out.append(clean)
    return out


def extract_tags(text: str) -> List[str]:
    # Strip fenced code blocks and URLs before extracting #tags
    cleaned = re.sub(r"```.*?```", "", text or "", flags=re.S)
    cleaned = re.sub(r"https?://\S+", "", cleaned)
    found = re.findall(r"(?<![\w&/])#([\w\u0400-\u04FF][\w\u0400-\u04FF/\-]*)", cleaned, flags=re.UNICODE)
    seen = set()
    out = []
    for tag in found:
        norm = tag.lower()
        if norm.isdigit() or norm in seen:
            continue
        seen.add(norm)
        out.append(tag)
    return out


_TASK_TAG = re.compile(r"(?:^|\s)#(hot|daily|horizon)(?![\w/-])", re.I)


def extract_tasks(text: str) -> List[Dict[str, Any]]:
    """Checkbox lines. A ticked #daily task counts as done only on the day in its mark, as in lib/tasks.ts.

    A task without its own tag has the tag of the list title right above it.
    """
    tasks = []
    today = today_str()
    title = ""
    blanks = 0
    for idx, line in enumerate(split_lines(text or "")):
        m = re.match(r"^\s*[-*]\s+\[([ xX])\](?:\s+|$)(.*)$", line)
        if not m:
            if not line.strip():
                blanks += 1
                title = title if blanks < 2 else ""
            else:
                title, blanks = ("" if re.match(r"\s*(```|---+\s*$)", line) else line), 0
            continue
        blanks = 0
        done = m.group(1).lower() == "x"
        tag = _TASK_TAG.search(m.group(2)) or _TASK_TAG.search(title)
        stamp = re.search(r"✅ (\d{4}-\d{2}-\d{2})\s*$", m.group(2))
        if done and stamp and tag and tag.group(1).lower() == "daily":
            done = stamp.group(1) == today
        tasks.append({"line": idx, "done": done, "text": m.group(2).strip()})
    return tasks


def extract_urls(text: str) -> List[str]:
    return list(dict.fromkeys(re.findall(r"https?://[^\s<>()\"']+", text or "")))


def external_language_code(code: str) -> str:
    """Whisper's language code as other services (cloud APIs, YouTube, browsers) spell it: jw is ISO 639-1 jv."""
    return {"jw": "jv"}.get(code, code)
