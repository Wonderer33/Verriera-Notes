"""HTTP handlers for docs, doc folders and the doc Trash."""
from __future__ import annotations

import re
from pathlib import Path
from typing import Any, Dict, Optional
from urllib.parse import quote

from starlette.requests import Request
from starlette.responses import JSONResponse, Response

from ..config import ATTACHMENTS_DIR, MAX_UPLOAD_BYTES
from ..helpers import safe_child
from ..habits import doc_saved
from ..docx_io import MAX_DOCX_BYTES, docx_to_markdown, markdown_to_docx

from ..docs import (
    DocConflictError,
    create_doc,
    create_doc_folder,
    delete_doc_folder,
    empty_doc_trash,
    get_doc,
    list_doc_folders,
    list_docs,
    list_trashed_docs,
    purge_doc,
    rename_doc_folder,
    restore_doc,
    trash_doc,
    update_doc,
)
from ..vault import write_agents_and_index


def _bad(message: str, status: int = 400) -> JSONResponse:
    return JSONResponse({"error": message}, status_code=status)


async def _json_object(request: Request) -> Dict[str, Any]:
    try:
        payload = await request.json()
    except ValueError:
        raise ValueError("Invalid JSON")
    if not isinstance(payload, dict):
        raise ValueError("Invalid JSON")
    return payload


def _library() -> Dict[str, Any]:
    return {"docs": list_docs(), "folders": list_doc_folders(), "trash": list_trashed_docs()}


async def api_docs(request: Request):
    if request.method == "GET":
        return JSONResponse(_library())
    try:
        payload = await _json_object(request)
        doc = create_doc(payload)
    except ValueError as exc:
        return _bad(str(exc))
    write_agents_and_index()
    doc_saved()
    return JSONResponse({"doc": doc, **_library()}, status_code=201)


async def api_doc_detail(request: Request):
    doc_id = request.path_params["doc_id"]
    if request.method == "GET":
        doc = get_doc(doc_id)
        return JSONResponse({"doc": doc}) if doc else _bad("Doc not found", 404)
    if request.method in ("PUT", "PATCH"):
        try:
            payload = await _json_object(request)
            before = get_doc(doc_id)
            doc = update_doc(doc_id, payload, expected_updated=str(payload.get("expectedUpdated") or "") or None)
        except DocConflictError as exc:
            return JSONResponse({"error": str(exc), "conflict": True, "doc": exc.current}, status_code=409)
        except ValueError as exc:
            return _bad(str(exc))
        if not doc:
            return _bad("Doc not found", 404)
        doc_saved()
        # The vault index lists titles and folders; plain typing does not need to rewrite it.
        if before and (before["title"] != doc["title"] or before["folder"] != doc["folder"]):
            write_agents_and_index()
        return JSONResponse({"doc": doc})
    if request.method == "DELETE":
        if not trash_doc(doc_id):
            return _bad("Doc not found", 404)
        write_agents_and_index()
        return JSONResponse({"ok": True, **_library()})
    return _bad("Method not allowed", 405)


async def api_doc_restore(request: Request):
    try:
        doc = restore_doc(request.path_params["doc_id"])
    except ValueError as exc:
        return _bad(str(exc), 409)
    if not doc:
        return _bad("Doc not found in Trash", 404)
    write_agents_and_index()
    return JSONResponse({"doc": doc, **_library()})


async def api_doc_trash(request: Request):
    """DELETE empties the Trash for good."""
    count = empty_doc_trash()
    return JSONResponse({"ok": True, "deleted": count, **_library()})


async def api_doc_trash_item(request: Request):
    """DELETE removes one doc from the Trash for good."""
    if not purge_doc(request.path_params["doc_id"]):
        return _bad("Doc not found in Trash", 404)
    return JSONResponse({"ok": True, **_library()})


async def api_doc_folders(request: Request):
    """POST {path} creates a folder, PATCH {path, name} renames one, DELETE ?path= moves its docs to the Trash."""
    try:
        if request.method == "POST":
            payload = await _json_object(request)
            folder = create_doc_folder(payload.get("path"))
            return JSONResponse({"folder": folder, **_library()}, status_code=201)
        if request.method == "PATCH":
            payload = await _json_object(request)
            folder = rename_doc_folder(payload.get("path"), payload.get("name"))
        elif request.method == "DELETE":
            folder = ""
            delete_doc_folder(request.query_params.get("path"))
        else:
            return _bad("Method not allowed", 405)
    except FileNotFoundError:
        return _bad("Folder not found", 404)
    except (ValueError, OSError) as exc:
        return _bad(str(exc) if isinstance(exc, ValueError) else "Could not change the folder", 409 if isinstance(exc, OSError) else 400)
    write_agents_and_index()
    return JSONResponse({"folder": folder, **_library()})


DOCX_MIME = "application/vnd.openxmlformats-officedocument.wordprocessingml.document"


async def api_doc_convert(request: Request):
    """Turns an uploaded Word (.docx) file into a doc title and Markdown body (pictures become
    attachments). The page then creates the doc, as it does for .md, .txt and .html files."""
    form = await request.form()
    upload = form.get("file")
    if upload is None or isinstance(upload, str):
        return _bad("No file uploaded")
    name = Path(getattr(upload, "filename", "") or "document.docx").name
    if Path(name).suffix.lower() != ".docx":
        return _bad("Only Word .docx files are converted here")
    data = await upload.read(MAX_DOCX_BYTES + 1)
    if not data or len(data) > MAX_DOCX_BYTES:
        return _bad("File empty or larger than 25 MB")
    try:
        title, body = docx_to_markdown(data, ATTACHMENTS_DIR)
    except ValueError as exc:
        return _bad(str(exc))
    except Exception:
        return _bad("This Word file could not be read")
    return JSONResponse({"title": title or Path(name).stem[:200], "body": body})


def _read_attachment(fname: str) -> Optional[bytes]:
    try:
        p = safe_child(ATTACHMENTS_DIR, Path(fname).name)
    except ValueError:
        return None
    if not p.is_file() or p.stat().st_size > MAX_UPLOAD_BYTES:
        return None
    return p.read_bytes()


async def api_doc_export(request: Request):
    """Downloads a doc as a Word file (?format=docx), with page numbers where ?numbers= says, in ?font= and ?size=."""
    doc = get_doc(request.path_params["doc_id"])
    if not doc:
        return _bad("Doc not found", 404)
    if request.query_params.get("format", "docx") != "docx":
        return _bad("Unknown format")
    query = request.query_params
    size = query.get("size", "")
    data = markdown_to_docx(doc["title"], doc.get("body", ""), _read_attachment, numbers=query.get("numbers", "none"),
                            total=query.get("total") == "1", first=query.get("first") != "0", heading=not doc["noTitle"],
                            font=query.get("font", "sans"), size=int(size) if re.fullmatch(r"[0-9]{1,2}", size) else 12)
    stem = re.sub(r'[<>:"/\\|?*\x00-\x1f]+', "", doc["title"]).strip()[:80] or "document"
    ascii_name = re.sub(r"[^A-Za-z0-9 ._-]+", "", stem).strip() or "document"
    return Response(data, media_type=DOCX_MIME, headers={
        "Content-Disposition": f"attachment; filename=\"{ascii_name}.docx\"; filename*=UTF-8''{quote(stem + '.docx')}",
        "Cache-Control": "no-store",
    })
