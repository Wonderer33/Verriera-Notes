"""Long-form documents: Markdown files in vault/docs/, organised in folders, with a Trash.

A doc's file is named after its title (`docs/<folder>/<Title>.md`) and is renamed when the
title changes, so the vault reads well in a file browser or another Markdown app. The doc's
id is kept in its frontmatter and never changes, so links, open editors and other devices
keep finding it after a rename or a move. Files added by hand without an id get one derived
from their path. Deleting a doc moves it to vault/trash/docs/<id>.md with the folder it came
from, so it can be restored.
"""
from __future__ import annotations

import hashlib
import os
import re
import secrets
from datetime import datetime, timedelta
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

from .config import DOCS_DIR, DOCS_TRASH_DIR, MAX_DOC_FOLDER_DEPTH, VAULT_DIR
from .helpers import (
    extract_tags,
    extract_wikilinks,
    now_iso,
    parse_frontmatter,
    patch_header,
    safe_child,
    slugify,
    write_text_atomic,
)

# Plenty for a long essay or a book chapter; keeps a runaway paste from bloating the vault.
MAX_DOC_CHARS = 2_000_000
MAX_TITLE_CHARS = 200
MAX_FOLDER_NAME_CHARS = 60
MAX_FILE_STEM_CHARS = 80
DEFAULT_TITLE = "Untitled document"

_INVALID_NAME_CHARS = re.compile(r'[<>:"/\\|?*\x00-\x1f]')
_RESERVED_NAMES = re.compile(r"(con|prn|aux|nul|com[0-9]|lpt[0-9])(\..*)?", re.I)


class DocConflictError(RuntimeError):
    """The doc changed since the editor loaded it (for example, edited on the phone meanwhile)."""

    def __init__(self, current: Dict[str, Any]):
        super().__init__("This doc was changed elsewhere")
        self.current = current


def _rel_parts(p: Path, base: Path) -> tuple:
    try:
        return p.resolve().relative_to(base.resolve()).parts
    except ValueError:
        return ()


def _folder_of(p: Path) -> str:
    return "/".join(_rel_parts(p.parent, DOCS_DIR))


def _mtime_iso(p: Path) -> str:
    return datetime.fromtimestamp(p.stat().st_mtime).astimezone().isoformat(timespec="seconds")


def clean_folder_name(name: str) -> str:
    cleaned = _INVALID_NAME_CHARS.sub("", str(name or "")).strip().strip(".").strip()
    cleaned = re.sub(r"\s+", " ", cleaned)[:MAX_FOLDER_NAME_CHARS].strip()
    if not cleaned or _RESERVED_NAMES.fullmatch(cleaned):
        raise ValueError("Invalid folder name")
    return cleaned


def normalize_folder(folder: Any) -> str:
    """Turns a folder path such as 'Writing/Essays' into its clean form; '' is the top level."""
    parts = [p for p in str(folder or "").replace("\\", "/").split("/") if p.strip()]
    if len(parts) > MAX_DOC_FOLDER_DEPTH:
        raise ValueError("Folders are nested too deeply")
    return "/".join(clean_folder_name(p) for p in parts)


def _folder_dir(folder: str) -> Path:
    return safe_child(DOCS_DIR, folder) if folder else DOCS_DIR.resolve()


def _valid_id(doc_id: str) -> bool:
    return bool(doc_id) and doc_id == Path(doc_id).name and doc_id == slugify(doc_id, "") and len(doc_id) <= 90


def _doc_files() -> List[Path]:
    if not DOCS_DIR.is_dir():
        return []
    return [p for p in DOCS_DIR.rglob("*.md") if p.is_file() and not any(part.startswith(".") for part in p.relative_to(DOCS_DIR).parts)]


# path -> (mtime_ns, size, id): ids are read from the frontmatter only when a file changed.
_ID_CACHE: Dict[str, Tuple[int, int, str]] = {}


def _derived_id(p: Path) -> str:
    """Stable id for a doc file that has none in its frontmatter (one added by hand)."""
    rel = "/".join(_rel_parts(p.with_suffix(""), DOCS_DIR)) or p.stem
    slug = slugify(rel.replace("/", "-"), "")[:70].rstrip("-")
    return f"{slug or 'doc'}-{hashlib.sha1(rel.lower().encode('utf-8')).hexdigest()[:6]}"


def _id_from_meta(p: Path, meta: Dict[str, Any]) -> str:
    doc_id = str(meta.get("id") or "").strip()
    return doc_id if _valid_id(doc_id) else _derived_id(p)


def _id_of(p: Path) -> str:
    st = p.stat()
    key = str(p)
    hit = _ID_CACHE.get(key)
    if hit and hit[0] == st.st_mtime_ns and hit[1] == st.st_size:
        return hit[2]
    meta, _ = parse_frontmatter(p.read_text(encoding="utf-8"))
    doc_id = _id_from_meta(p, meta)
    _ID_CACHE[key] = (st.st_mtime_ns, st.st_size, doc_id)
    return doc_id


def _index() -> Dict[str, Path]:
    """Every doc by id. A copied file that repeats another doc's id gets an id of its own."""
    found = []
    for p in _doc_files():
        try:
            found.append((_id_of(p), p))
        except Exception:
            continue
    # When two files claim one id, the one named after the id (or else the first by path) keeps it.
    found.sort(key=lambda item: (item[0], item[1].stem != item[0], str(item[1]).lower()))
    out: Dict[str, Path] = {}
    for doc_id, p in found:
        if doc_id in out:
            # Store the copy's own id in its file right away, so the two can never swap ids later.
            doc_id = _derived_id(p)
            try:
                write_text_atomic(p, patch_header(p.read_text(encoding="utf-8"), {"id": doc_id}))
                _ID_CACHE.pop(str(p), None)
            except Exception:
                pass
        out.setdefault(doc_id, p)
    return out


def _find_doc(doc_id: str) -> Optional[Path]:
    if not _valid_id(doc_id):
        return None
    return _index().get(doc_id)


def _file_stem_for(title: str) -> str:
    """A file name made from the title: characters Windows forbids are dropped."""
    stem = _INVALID_NAME_CHARS.sub("", str(title or ""))
    stem = re.sub(r"\s+", " ", stem).strip().lstrip(".")[:MAX_FILE_STEM_CHARS].rstrip(". ").strip()
    if not stem or _RESERVED_NAMES.fullmatch(stem):
        return DEFAULT_TITLE
    return stem


def _same_file(a: Path, b: Path) -> bool:
    try:
        return os.path.samefile(a, b)
    except OSError:
        return False


def _free_path(folder_dir: Path, stem: str, current: Optional[Path] = None) -> Path:
    """`<stem>.md` in the folder, or `<stem> (2).md` and so on if another doc has that name."""
    n = 1
    while True:
        name = stem if n == 1 else f"{stem} ({n})"
        # safe_child checks the path; keep the spelling asked for, since resolving a path on
        # Windows returns an existing file's letter case and would undo a case-only rename.
        candidate = safe_child(folder_dir, f"{name}.md").parent / f"{name}.md"
        if not candidate.exists() or (current is not None and _same_file(candidate, current)):
            return candidate
        n += 1


def _trash_path(doc_id: str) -> Optional[Path]:
    if not _valid_id(doc_id):
        return None
    p = safe_child(DOCS_TRASH_DIR, f"{doc_id}.md")
    return p if p.is_file() else None


def _excerpt(body: str) -> str:
    # The patterns for [ ] stop at the next "[": without that, a text of only "[[[[" takes hours.
    text = re.sub(r"```.*?```", " ", body, flags=re.S)
    text = re.sub(r"^\[\^[^\]\s]+\]:.*$|\[\^[^\[\]\s]+\]", "", text, flags=re.M)
    text = re.sub(r"^\s{0,3}(#{1,6}\s+|>\s?|[-*+]\s+(\[[ xX]\]\s+)?|\d+[.)]\s+)", "", text, flags=re.M)
    text = re.sub(r"\[\[([^\[\]|]+)(\|([^\[\]]+))?\]\]", lambda m: m.group(3) or m.group(1), text)
    text = re.sub(r"!\[([^\[\]]*)\]\([^)\[]*\)", r"\1", text)
    text = re.sub(r"\[([^\[\]]+)\]\([^)\[]*\)", r"\1", text)
    text = re.sub(r"</?u>", "", text)
    text = re.sub(r"(?<!\\)[*_~`]+", "", text)
    text = re.sub(r"\\([\\`*_{}\[\]()#+\-.!~<>|]|(?=\d{1,9}[.)]\s))", r"\1", text)
    return re.sub(r"\s+", " ", text).strip()[:180]


def _word_count(body: str) -> int:
    return len(re.findall(r"[\w'’-]+", body, flags=re.UNICODE))


def _parse_doc(p: Path, *, trashed: bool = False, with_body: bool = True, doc_id: Optional[str] = None) -> Dict[str, Any]:
    raw = p.read_text(encoding="utf-8")
    meta, body = parse_frontmatter(raw)
    if doc_id is None:
        doc_id = p.stem if trashed else _id_from_meta(p, meta)
    title = str(meta.get("title") or "").strip()
    if not title:
        first = next((ln for ln in body.splitlines() if ln.strip()), "")
        title = re.sub(r"^#+\s*", "", first).strip()[:MAX_TITLE_CHARS] or p.stem.replace("-", " ").title()
    folder = "" if trashed else _folder_of(p)
    doc: Dict[str, Any] = {
        "id": doc_id,
        "title": title,
        "folder": folder,
        "created": str(meta.get("created") or _mtime_iso(p)),
        "updated": str(meta.get("updated") or _mtime_iso(p)),
        "tags": list(dict.fromkeys([*(meta.get("tags") if isinstance(meta.get("tags"), list) else []), *extract_tags(body)])),
        "links": extract_wikilinks(body),
        "words": _word_count(body),
        "excerpt": _excerpt(body),
        "path": "/".join(_rel_parts(p, VAULT_DIR)),
        "noTitle": meta.get("noTitle") is True,  # the page shows only the text; lists still use the title
    }
    if with_body:
        doc["body"] = body
    if trashed:
        doc["deletedAt"] = str(meta.get("deletedAt") or _mtime_iso(p))
        doc["originalFolder"] = str(meta.get("originalFolder") or "")
    return doc


def list_docs(*, with_body: bool = False) -> List[Dict[str, Any]]:
    out = []
    for doc_id, p in _index().items():
        try:
            out.append(_parse_doc(p, with_body=with_body, doc_id=doc_id))
        except Exception:
            continue
    out.sort(key=lambda d: d["updated"], reverse=True)
    return out


def list_doc_folders() -> List[str]:
    if not DOCS_DIR.is_dir():
        return []
    folders = []
    for p in DOCS_DIR.rglob("*"):
        if not p.is_dir():
            continue
        rel = p.relative_to(DOCS_DIR).parts
        if any(part.startswith(".") for part in rel) or len(rel) > MAX_DOC_FOLDER_DEPTH:
            continue
        folders.append("/".join(rel))
    return sorted(folders, key=lambda f: [part.lower() for part in f.split("/")])


def list_trashed_docs() -> List[Dict[str, Any]]:
    if not DOCS_TRASH_DIR.is_dir():
        return []
    out = []
    for p in DOCS_TRASH_DIR.glob("*.md"):
        try:
            out.append(_parse_doc(p, trashed=True, with_body=False))
        except Exception:
            continue
    out.sort(key=lambda d: d["deletedAt"], reverse=True)
    return out


def get_doc(doc_id: str) -> Optional[Dict[str, Any]]:
    p = _find_doc(doc_id)
    if p:
        return _parse_doc(p, doc_id=doc_id)
    t = _trash_path(doc_id)
    return _parse_doc(t, trashed=True) if t else None


def _new_doc_id() -> str:
    taken = set(_index())
    if DOCS_TRASH_DIR.is_dir():
        taken.update(p.stem for p in DOCS_TRASH_DIR.glob("*.md"))
    while True:
        candidate = f"doc-{secrets.token_hex(4)}"
        if candidate not in taken:
            return candidate


def _clean_title(value: Any) -> str:
    return re.sub(r"\s+", " ", str(value or "")).strip()[:MAX_TITLE_CHARS]


def _clean_body(value: Any) -> str:
    body = str(value or "").replace("\r\n", "\n")
    if len(body) > MAX_DOC_CHARS:
        raise ValueError("This doc is too long to save")
    return body


def _meta_for(body: str, **fields: Any) -> Dict[str, Any]:
    return {**fields, "tags": extract_tags(body), "links": extract_wikilinks(body)}


def create_doc(payload: Dict[str, Any]) -> Dict[str, Any]:
    title = _clean_title(payload.get("title")) or DEFAULT_TITLE
    folder = normalize_folder(payload.get("folder"))
    body = _clean_body(payload.get("body"))
    doc_id = _new_doc_id()
    target = _folder_dir(folder)
    target.mkdir(parents=True, exist_ok=True)
    p = _free_path(target, _file_stem_for(title))
    now = now_iso()
    write_text_atomic(p, patch_header("", _meta_for(body, id=doc_id, title=title, noTitle=payload.get("noTitle") is True or None,
                                                    kind="doc", created=now, updated=now), body))
    return _parse_doc(p, doc_id=doc_id)


def update_doc(doc_id: str, payload: Dict[str, Any], *, expected_updated: Optional[str] = None) -> Optional[Dict[str, Any]]:
    p = _find_doc(doc_id)
    if not p:
        return None
    raw = p.read_text(encoding="utf-8")
    meta, old_body = parse_frontmatter(raw)
    current = _parse_doc(p, doc_id=doc_id)
    if expected_updated and expected_updated != current["updated"]:
        raise DocConflictError(current)
    title = _clean_title(payload["title"]) if "title" in payload else current["title"]
    title = title or DEFAULT_TITLE
    body = _clean_body(payload["body"]) if "body" in payload else old_body
    folder = normalize_folder(payload["folder"]) if "folder" in payload else current["folder"]
    no_title = payload["noTitle"] is True if "noTitle" in payload else current["noTitle"]
    # Keep the edit time strictly increasing (two saves can land in the same second),
    # so an editor holding an older version is always detected.
    updated = now_iso()
    try:
        prev = datetime.fromisoformat(current["updated"])
        if datetime.fromisoformat(updated) <= prev:
            updated = (prev + timedelta(seconds=1)).isoformat(timespec="seconds")
    except (TypeError, ValueError):  # a date typed by hand, perhaps without a time zone
        pass
    changes = _meta_for(body, id=doc_id, title=title, noTitle=no_title or None, kind="doc", created=current["created"], updated=updated)
    write_text_atomic(p, patch_header(raw, changes, body))
    # Rename the file when the title or folder changes (and once for files named by their id,
    # as the first version of Docs made them); a file named by hand keeps its name otherwise.
    if title != current["title"] or folder != current["folder"] or p.stem == doc_id:
        target_dir = _folder_dir(folder)
        target_dir.mkdir(parents=True, exist_ok=True)
        target = _free_path(target_dir, _file_stem_for(title), current=p)
        if target.name != p.name or not _same_file(target, p):
            p.replace(target)
            _ID_CACHE.pop(str(p), None)
            p = target
    return _parse_doc(p, doc_id=doc_id)


def trash_doc(doc_id: str) -> bool:
    p = _find_doc(doc_id)
    if not p:
        return False
    _move_to_trash(p, doc_id)
    return True


def _move_to_trash(p: Path, doc_id: Optional[str] = None) -> None:
    folder = _folder_of(p)
    doc_id = doc_id or _id_of(p)
    raw = p.read_text(encoding="utf-8")
    DOCS_TRASH_DIR.mkdir(parents=True, exist_ok=True)
    target = safe_child(DOCS_TRASH_DIR, f"{doc_id}.md")
    if target.exists():  # a copy of this doc, put back by hand or by a sync program, was deleted before
        target.replace(DOCS_TRASH_DIR / f"{_new_doc_id()}.md")
    write_text_atomic(target, patch_header(raw, {"id": doc_id, "deletedAt": now_iso(), "originalFolder": folder}))
    p.unlink()
    _ID_CACHE.pop(str(p), None)


def restore_doc(doc_id: str) -> Optional[Dict[str, Any]]:
    t = _trash_path(doc_id)
    if not t:
        return None
    raw = t.read_text(encoding="utf-8")
    meta, _ = parse_frontmatter(raw)
    try:
        folder = normalize_folder(meta.get("originalFolder"))
    except ValueError:
        folder = ""
    if _find_doc(doc_id):
        raise ValueError("A doc with this id already exists")
    target_dir = _folder_dir(folder)
    target_dir.mkdir(parents=True, exist_ok=True)
    title = _clean_title(meta.get("title")) or DEFAULT_TITLE
    target = _free_path(target_dir, _file_stem_for(title))
    write_text_atomic(target, patch_header(raw, {"id": doc_id, "deletedAt": None, "originalFolder": None}))
    t.unlink()
    return _parse_doc(target, doc_id=doc_id)


def purge_doc(doc_id: str) -> bool:
    t = _trash_path(doc_id)
    if not t:
        return False
    t.unlink()
    return True


def empty_doc_trash() -> int:
    count = 0
    if DOCS_TRASH_DIR.is_dir():
        for p in DOCS_TRASH_DIR.glob("*.md"):
            p.unlink()
            count += 1
    return count


def create_doc_folder(path: Any) -> str:
    folder = normalize_folder(path)
    if not folder:
        raise ValueError("Invalid folder name")
    _folder_dir(folder).mkdir(parents=True, exist_ok=True)
    return folder


def rename_doc_folder(path: Any, new_name: Any) -> str:
    folder = normalize_folder(path)
    if not folder:
        raise ValueError("Invalid folder")
    src = _folder_dir(folder)
    if not src.is_dir():
        raise FileNotFoundError(folder)
    parent = folder.rpartition("/")[0]
    renamed = "/".join(p for p in (parent, clean_folder_name(new_name)) if p)
    dst = _folder_dir(renamed)
    if dst == src:
        return folder
    # Windows treats names that differ only in letter case as the same folder.
    if dst.exists() and dst.resolve() != src.resolve():
        raise ValueError("A folder with that name already exists")
    src.rename(dst)
    return renamed


def delete_doc_folder(path: Any) -> int:
    """Moves every doc in the folder (and its sub-folders) to the Trash, then removes the folder."""
    folder = normalize_folder(path)
    if not folder:
        raise ValueError("Invalid folder")
    root = _folder_dir(folder)
    if not root.is_dir():
        raise FileNotFoundError(folder)
    files = [p for p in root.rglob("*") if p.is_file()]
    if any(p.suffix.lower() != ".md" for p in files):
        raise ValueError("This folder holds files that are not docs; move them out first")
    for p in files:
        _move_to_trash(p)
    for d in sorted((p for p in root.rglob("*") if p.is_dir()), key=lambda d: len(d.parts), reverse=True):
        d.rmdir()
    root.rmdir()
    return len(files)
