"""Reading a room's "Original files" ZIP back into the vault.

The ZIP may come from someone else, so nothing in it is trusted. It is never extracted: each file is checked, and
this module picks the place where it is saved. An import only adds. It never changes or replaces what is in the vault.
"""
from __future__ import annotations

import hashlib
import json
import math
import re
import zipfile
import zlib
from dataclasses import dataclass, field
from datetime import datetime
from pathlib import Path
from typing import IO, Any, Dict, List, Set, Tuple

from .config import (
    ATTACHMENT_TYPES,
    ATTACHMENTS_DIR,
    CANVASES_DIR,
    MEMOS_DIR,
    MAX_ROOM_ZIP_FILES,
    MAX_ROOM_ZIP_TEXT_BYTES,
    MAX_ROOM_ZIP_UNPACKED_BYTES,
    MAX_UPLOAD_BYTES,
    NOTES_DIR,
)
from .helpers import (
    dump_frontmatter,
    is_day,
    memo_key,
    now_iso,
    parse_frontmatter,
    patch_header,
    safe_child,
    slugify,
    write_bytes_atomic,
    write_text_atomic,
)
from .vault import (
    _canvas_fields,
    _memo_path,
    canvas_to_markdown,
    clear_deleted_memo,
    get_canvas,
    guides_once,
    list_memos,
    list_notes,
    note_title,
)

_LINK = re.compile(r"/api/attachments/([\w.-]*\w)")
# Without the names that Windows keeps for devices.
_FILE_NAME = re.compile(r"(?!(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$))[\w.-]{0,149}\w", re.I)
_STAMP = re.compile(r"\d{4}-\d\d-\d\d(T\d\d:\d\d(:\d\d(\.\d+)?)?(Z|[+-]\d\d:\d\d)?)?")
_PLACES = (
    ("memos", re.compile(r"memos/\d{4}-\d\d/([^/]+)\.md")),
    ("notes", re.compile(r"notes/([^/]+)\.md")),
    ("canvases", re.compile(r"canvases/([^/]+)\.canvas\.json")),
    ("files", re.compile(r"attachments/([^/]+)")),
)
# The outline of a canvas is made again from the canvas. The others are left behind by Windows and macOS.
# NOT_INCLUDED is the app's own list of what an export had to leave out.
NOT_INCLUDED = "NOT-INCLUDED.txt"
_IGNORED = re.compile(r"NOT-INCLUDED\.txt|canvases/[^/]+\.md|(.*/)?(desktop\.ini|thumbs\.db|\.DS_Store)|__MACOSX/.*", re.I)

_MEMO_TEXTS = ("id", "source", "channel", "timezone", "kind", "language", "audio", "audioSha256", "transcript",
               "transcriptCorrection", "transcriptStatus", "transcriptError", "transcriptModel", "transcriptLanguage",
               "transcriptDevice", "transcriptUpdated", "canvasRef", "replyTo")
_MEMO_NUMBERS = ("transcriptDuration", "transcriptOriginalDuration", "transcriptElapsed")
_NODE_TEXTS = ("id", "type", "text", "label", "stroke", "fill", "fromId", "toId", "memoId", "imageUrl",
               "textColor", "font", "align")
_NODE_NUMBERS = ("x", "y", "w", "h", "x2", "y2", "strokeWidth", "fontSize", "opacity",
                 "letterSpacing", "wordSpacing", "lineHeight")
_NODE_COLOURS = ("stroke", "fill", "textColor")
# As in canvasShapes.ts. A colour such as url(https://...) would make the app contact that address.
_COLOUR = re.compile(r"#[0-9a-f]{3,8}|[a-z]{3,20}|(rgb|hsl)a?\([\d\s.,%/]+\)", re.I | re.A)


class RoomZipError(ValueError):
    """The file is not a room ZIP that can be imported."""


@dataclass
class RoomZip:
    archive: zipfile.ZipFile
    room: Dict[str, Any]
    memos: Dict[str, str] = field(default_factory=dict)
    notes: Dict[str, str] = field(default_factory=dict)
    canvases: Dict[str, str] = field(default_factory=dict)
    files: Dict[str, zipfile.ZipInfo] = field(default_factory=dict)
    digests: Dict[str, str] = field(default_factory=dict)
    left_out: List[str] = field(default_factory=list)


@dataclass
class _Item:
    kind: str
    key: str  # its id in the ZIP
    id: str  # the id it gets here
    title: str
    copy: bool = False  # the vault has something else under the id from the ZIP


@dataclass
class _Plan:
    """What an import would do with the vault as it is now."""
    file_names: Dict[str, str]  # attachment in the ZIP -> its name here
    add: List[_Item] = field(default_factory=list)
    different: List[_Item] = field(default_factory=list)
    same: int = 0
    files: Set[str] = field(default_factory=set)  # attachments to save for `add` and for files lost here
    copy_files: Set[str] = field(default_factory=set)  # and for copies of `different`


def is_colour(value: Any) -> bool:
    return isinstance(value, str) and bool(_COLOUR.fullmatch(value.strip()))


def drop_bad_colours(nodes: List[Dict[str, Any]]) -> bool:
    """Take out what is not a colour, so the shape gets the usual one. Tells whether there was any."""
    bad = [(node, key) for node in nodes for key in _NODE_COLOURS if node.get(key) and not is_colour(node[key])]
    for node, key in bad:
        del node[key]
    return bool(bad)


def attachment_names(text: str) -> Set[str]:
    return set(_LINK.findall(text))


def _finite(value: Any) -> bool:
    return isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value)


def _check_sendable(value: Any) -> None:
    # One NaN or half emoji in a saved file makes every later answer that holds it fail.
    json.dumps(value, ensure_ascii=False, allow_nan=False).encode("utf-8")


def _clean_stamp(value: Any) -> str:
    """A date the app can show. Anything else becomes the time of the import."""
    text = str(value or "")
    try:
        when = datetime.fromisoformat(text)
        return text if _STAMP.fullmatch(text) and is_day(text[:10]) else when.astimezone().isoformat(timespec="seconds")
    except (ValueError, OverflowError, OSError):
        return now_iso()


def _patched(text: str, meta: Dict[str, Any], wanted: Dict[str, Any]) -> str:
    changes = {k: v for k, v in wanted.items() if meta.get(k) != v}
    if not changes:
        return text
    try:
        return patch_header(text, changes)
    except ValueError:  # The text starts with a line of dashes, not with a header.
        return dump_frontmatter(changes, text)


def _items(meta: Dict[str, Any], key: str) -> List[Any]:
    """A list from a header. The app reads anything else there as an empty one."""
    return meta[key] if isinstance(meta.get(key), list) else []


def _check_tags(meta: Dict[str, Any]) -> None:
    if any(not isinstance(tag, str) for tag in _items(meta, "tags")):
        raise ValueError("Unexpected tag")


def _check_memo(meta: Dict[str, Any]) -> None:
    _check_sendable(meta)
    if any(not isinstance(meta.get(k), (str, type(None))) for k in _MEMO_TEXTS):
        raise ValueError("Unexpected value")
    for key in _MEMO_NUMBERS:
        if meta.get(key) is not None and not math.isfinite(float(meta[key])):
            raise ValueError("Unexpected number")
    attachments, highlights = _items(meta, "attachments"), _items(meta, "highlights")
    if any(not isinstance(x, dict) for x in [*attachments, *highlights]):
        raise ValueError("Unexpected value")
    if any(not isinstance(v, (str, int, float, type(None))) for x in [*attachments, *highlights] for v in x.values()):
        raise ValueError("Unexpected value")
    if any(not isinstance(a.get("name"), str) or not isinstance(a.get("mime") or "", str) for a in attachments):
        raise ValueError("Unexpected attachment")
    _check_tags(meta)
    for url in [meta.get("audio"), *(a.get("url") or "missing" for a in attachments)]:
        if url and not _LINK.fullmatch(str(url)):
            raise ValueError("Not a file of this vault")


def _read_canvas(text: str) -> str:
    data = json.loads(text)
    if not isinstance(data, dict) or not isinstance(data.get("nodes"), list):
        raise ValueError("Not a canvas")
    _check_sendable(data)
    for node in data["nodes"]:
        if not isinstance(node, dict) or not isinstance(node.get("id"), str) or not isinstance(node.get("type"), str):
            raise ValueError("Unexpected shape")
        if any(not isinstance(node.get(k), (str, type(None))) for k in _NODE_TEXTS):
            raise ValueError("Unexpected text")
        if any(node.get(k) is not None and not _finite(node[k]) for k in _NODE_NUMBERS):
            raise ValueError("Unexpected number")
        points = node.get("pts")
        if points is not None and not (isinstance(points, list) and all(
                isinstance(p, list) and len(p) >= 2 and all(_finite(n) for n in p) for p in points)):
            raise ValueError("Unexpected line")
    return json.dumps(data, indent=2, ensure_ascii=False) if drop_bad_colours(data["nodes"]) else text


def _read(archive: zipfile.ZipFile, info: zipfile.ZipInfo, limit: int) -> bytes:
    if info.flag_bits & 0x1 or info.compress_type not in (zipfile.ZIP_STORED, zipfile.ZIP_DEFLATED):
        raise ValueError("Not readable")
    with archive.open(info) as f:
        data = f.read(limit + 1)
        if len(data) > limit or f.read(1):
            raise ValueError("Too large")
    return data


def _digest(archive: zipfile.ZipFile, info: zipfile.ZipInfo) -> str:
    return hashlib.sha256(_read(archive, info, MAX_UPLOAD_BYTES)).hexdigest()


def read_room_zip(file: IO[bytes]) -> RoomZip:
    """Check a ZIP. Files that cannot be used are listed in left_out, and the rest can still be imported."""
    try:
        archive = zipfile.ZipFile(file)
        infos = [i for i in archive.infolist() if not i.is_dir()]
    except (zipfile.BadZipFile, OSError, ValueError, NotImplementedError) as exc:
        raise RoomZipError("This is not a ZIP file, or it is damaged.") from exc
    if len(infos) > MAX_ROOM_ZIP_FILES or sum(i.file_size for i in infos) > MAX_ROOM_ZIP_UNPACKED_BYTES:
        raise RoomZipError("This ZIP is too large to import.")
    # Zipping an unpacked folder again puts everything one folder deeper.
    roots = [i.filename[:-len("channel.json")] for i in infos if re.fullmatch(r"([^/]+/)?channel\.json", i.filename)]
    root = "" if "" in roots else roots[0] if len(roots) == 1 else None
    if root is None:
        raise RoomZipError("This ZIP is not a room from Verriera Notes.")
    readable = (OSError, ValueError, TypeError, AttributeError, OverflowError, RecursionError, RuntimeError, EOFError,
                NotImplementedError, zipfile.BadZipFile, zlib.error)
    try:
        info = next(i for i in infos if i.filename == root + "channel.json")
        room = json.loads(_read(archive, info, 1_000_000).decode("utf-8-sig"))
        _check_sendable(room)
        if not isinstance(room, dict) or not isinstance(room.get("id"), str) or not room["id"].strip():
            raise ValueError("No room")
    except readable as exc:
        raise RoomZipError("This ZIP is not a room from Verriera Notes.") from exc

    out = RoomZip(archive, room)
    text_bytes = 0
    seen: Set[Tuple[str, str]] = set()
    for info in infos:
        name = info.filename[len(root):] if info.filename.startswith(root) else info.filename
        if name == "channel.json" or _IGNORED.fullmatch(info.filename) or _IGNORED.fullmatch(name):
            continue
        kind, stem = next(((k, m[1]) for k, rule in _PLACES if (m := rule.fullmatch(name))), ("", ""))
        try:
            if kind == "files":
                if (not _FILE_NAME.fullmatch(stem) or Path(stem).suffix.lower() not in ATTACHMENT_TYPES
                        or (kind, stem.casefold()) in seen):
                    raise ValueError("Not allowed")
                out.digests[stem] = _digest(archive, info)
                out.files[stem] = info
                seen.add((kind, stem.casefold()))
                continue
            if not kind:
                raise ValueError("Unknown file")
            text_bytes += info.file_size
            if text_bytes > MAX_ROOM_ZIP_TEXT_BYTES:
                raise RoomZipError("This ZIP is too large to import.")
            text = _read(archive, info, MAX_UPLOAD_BYTES).decode("utf-8-sig")
            if kind == "canvases":
                text = _read_canvas(text)
                key = stem
            else:
                meta, _ = parse_frontmatter(text)
                if kind == "memos":
                    _check_memo(meta)
                    key = str(meta.get("id") or stem)
                else:
                    _check_sendable(meta)
                    _check_tags(meta)
                    if any(not isinstance(meta.get(k), (str, type(None))) for k in ("title", "kind", "source")):
                        raise ValueError("Unexpected value")
                    key = stem
            if (kind, key.casefold()) in seen:
                raise ValueError("The same id twice")
            seen.add((kind, key.casefold()))
            getattr(out, kind)[key] = text
        except RoomZipError:
            raise
        except readable:
            out.left_out.append(name)
    return out


def _names_here(z: RoomZip) -> Dict[str, str]:
    """The name each attachment gets here. It keeps its own, unless the vault has another file under that name."""
    names = {}
    for name in z.files:
        path = ATTACHMENTS_DIR / name
        names[name] = name
        if path.is_file() and hashlib.sha256(path.read_bytes()).hexdigest() != z.digests[name]:
            names[name] = f"{Path(name).stem}-{z.digests[name][:8]}{Path(name).suffix}"
    return names


def _relinked(text: str, names: Dict[str, str]) -> str:
    return _LINK.sub(lambda m: "/api/attachments/" + names.get(m[1], m[1]), text)


def _memo_content(meta: Dict[str, Any], body: str) -> Tuple[Any, ...]:
    return (body.strip(), *(meta.get(k) or None for k in ("audio", "transcript", "transcriptCorrection")),
            _items(meta, "attachments"), _items(meta, "highlights"))


def _canvas_content(doc: Dict[str, Any]) -> Dict[str, Any]:
    return {k: v for k, v in _canvas_fields(doc).items() if k != "channel"}


def _prepared(item: _Item, text: str, room_id: str, names: Dict[str, str]) -> str:
    """The text to save. Only what has to change does, so an untouched file is saved exactly as it was."""
    text = _relinked(text, names)
    if item.kind == "canvases":
        data = json.loads(text)
        view = data.get("viewport")
        ok = isinstance(view, dict) and all(_finite(view.get(k)) for k in ("x", "y", "zoom")) and view["zoom"] > 0
        fields = _canvas_fields(data)
        wanted = {
            "id": item.id,
            "title": item.title,
            "channel": room_id,
            "description": fields["description"],
            "background": fields["background"] if fields["background"] in ("dots", "grid", "blank", "white") else "dots",
            "viewport": view if ok else {"x": 0, "y": 0, "zoom": 1},
            "updated": _clean_stamp(data.get("updated")),
        }
        if all(data.get(k) == v for k, v in wanted.items()):
            return text
        return json.dumps({**data, **wanted}, indent=2, ensure_ascii=False)
    meta, _ = parse_frontmatter(text)
    wanted = {"id": item.id, "channel": room_id}
    wanted.update({k: _clean_stamp(meta[k]) for k in ("created", "updated", "contentUpdated") if meta.get(k) is not None})
    if item.kind == "notes":
        if item.copy:
            wanted["title"] = item.title
        return _patched(text, meta, wanted)
    wanted.setdefault("created", now_iso())
    if meta.get("transcriptStatus") in ("queued", "transcribing"):  # on the other PC; here a click starts it
        wanted.update(transcriptStatus="failed", transcriptError="Not transcribed yet.")
    if _items(meta, "attachments"):
        wanted["attachments"] = [{**a, "filename": names[a["filename"]]} if a.get("filename") in names else a
                                 for a in meta["attachments"]]
    return _patched(text, meta, wanted)


def _compare(z: RoomZip) -> _Plan:
    plan = _Plan(_names_here(z))
    memos = {m["id"]: _memo_content(m, m["body"]) for m in list_memos()}
    notes = {n["id"]: (n["title"], n["body"].strip()) for n in list_notes()}
    canvases = {}
    for p in CANVASES_DIR.glob("*.canvas.json"):
        cid = p.name.removesuffix(".canvas.json")
        try:
            canvases[cid] = _canvas_content(get_canvas(cid))
        except (OSError, ValueError, AttributeError):
            pass  # It cannot be read, but its name is taken all the same.
    here = {"memos": memos, "notes": notes, "canvases": canvases}
    taken = {
        "memos": {i.casefold() for i in memos} | {p.stem.casefold() for p in MEMOS_DIR.rglob("*.md")},
        "notes": {p.stem.casefold() for p in NOTES_DIR.glob("*.md")},
        "canvases": {p.name.split(".")[0].casefold() for p in CANVASES_DIR.iterdir()} if CANVASES_DIR.is_dir() else set(),
    }
    for kind, found in here.items():
        clean = memo_key if kind == "memos" else slugify
        planned: Set[str] = set()
        for key, original in getattr(z, kind).items():
            text = _relinked(original, plan.file_names)
            if kind == "canvases":
                data = json.loads(text)
                title = _canvas_fields(data)["title"]
                content: Any = _canvas_content(data)
            else:
                meta, body = parse_frontmatter(text)
                title = note_title(meta, body, key) if kind == "notes" else " ".join(
                    (body or str(meta.get("transcriptCorrection") or meta.get("transcript") or key)).split())[:80]
                content = (title, body.strip()) if kind == "notes" else _memo_content(meta, body)
            links = attachment_names(original) & set(z.files)
            item_id = key if key in found else clean(key)
            if item_id.casefold() in planned:
                z.left_out.append(f"{kind}/{key}")
                continue
            if found.get(item_id) == content:
                plan.same += 1
                plan.files |= links
            elif item_id.casefold() not in taken[kind]:
                planned.add(item_id.casefold())
                plan.add.append(_Item(kind, key, item_id, title))
                plan.files |= links
            else:
                # The id comes from the text, so importing the same ZIP again does not make a second copy.
                copy_id = clean(f"{item_id[:60]}-{hashlib.sha256(original.encode('utf-8')).hexdigest()[:8]}")
                if copy_id.casefold() in taken[kind] | planned:
                    plan.same += 1
                else:
                    planned.add(copy_id.casefold())
                    plan.different.append(_Item(kind, key, copy_id, title if kind == "memos" else f"{title} (ZIP)", True))
                    plan.copy_files |= links
    missing = {name for name in z.files if not (ATTACHMENTS_DIR / plan.file_names[name]).is_file()}
    plan.files &= missing
    plan.copy_files = (plan.copy_files & missing) - plan.files
    return plan


def preview(z: RoomZip) -> Dict[str, Any]:
    plan = _compare(z)
    return {
        "new": {kind: sum(i.kind == kind for i in plan.add) for kind in ("memos", "notes", "canvases")} | {"files": len(plan.files)},
        "same": plan.same,
        "different": [{"kind": i.kind, "title": i.title.removesuffix(" (ZIP)") or i.key} for i in plan.different],
        "leftOut": z.left_out,
    }


def store(z: RoomZip, room_id: str, copies: bool) -> Dict[str, int]:
    """Save what is new, and with `copies` also the ZIP's version of what is different here. All of it or nothing."""
    written: List[Path] = []

    def new_file(folder: Path, name: str) -> Path:
        path = safe_child(folder, name)
        if path.exists():
            raise FileExistsError(name)
        written.append(path)
        return path

    with guides_once():
        plan = _compare(z)
        items = plan.add + (plan.different if copies else [])
        files = plan.files | (plan.copy_files if copies else set())
        try:
            for name in sorted(files):
                write_bytes_atomic(new_file(ATTACHMENTS_DIR, plan.file_names[name]), _read(z.archive, z.files[name], MAX_UPLOAD_BYTES))
            for item in items:
                text = _prepared(item, getattr(z, item.kind)[item.key], room_id, plan.file_names)
                if item.kind == "memos":
                    folder = _memo_path(item.id, str(parse_frontmatter(text)[0]["created"])).parent
                    write_bytes_atomic(new_file(folder, f"{item.id}.md"), text.encode("utf-8"))
                elif item.kind == "notes":
                    write_bytes_atomic(new_file(NOTES_DIR, f"{item.id}.md"), text.encode("utf-8"))
                else:
                    write_bytes_atomic(new_file(CANVASES_DIR, f"{item.id}.canvas.json"), text.encode("utf-8"))
                    write_text_atomic(new_file(CANVASES_DIR, f"{item.id}.md"), canvas_to_markdown(json.loads(text)))
            for item in items:
                if item.kind == "memos":
                    clear_deleted_memo(item.id)
        except Exception:
            for path in written:
                path.unlink(missing_ok=True)
            raise
    counts = {kind: sum(i.kind == kind for i in items) for kind in ("memos", "notes", "canvases")}
    return {**counts, "attachments": len(files), "skipped": plan.same + (0 if copies else len(plan.different))}
