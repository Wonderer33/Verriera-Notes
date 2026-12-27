"""HTTP handlers for link previews and YouTube captions."""
from __future__ import annotations

import asyncio
import json
import re

from starlette.requests import Request
from starlette.responses import JSONResponse

from . import json_object
from ..helpers import now_iso, write_text_atomic
from ..settings import load_settings
from ..web_fetch import (
    _cached_transcript,
    _transcript_cache_file,
    extract_youtube_id,
    fetch_link_preview,
    fetch_youtube_transcript,
)



async def api_youtube_transcript_save(request: Request):
    """Save a user-pasted transcript locally under vault/previews/tx_<videoId>.json."""
    body = await json_object(request)
    url = str(body.get("url") or "").strip()
    vid = extract_youtube_id(url) or re.sub(r"[^A-Za-z0-9_-]", "", str(body.get("videoId") or ""))
    if not vid:
        return JSONResponse({"error": "Missing valid YouTube video id or URL"}, status_code=400)
    lines = body.get("lines") if isinstance(body.get("lines"), list) else []
    if not lines:
        return JSONResponse({"error": "No transcript lines provided"}, status_code=400)
    path = _transcript_cache_file(vid)
    existing = _cached_transcript(path)
    if existing and existing.get("source") == "pasted":
        if existing["lines"] == lines:
            return JSONResponse(existing)
        return JSONResponse({"error": "A pasted transcript already exists for this video."}, status_code=409)
    doc = {
        "videoId": vid,
        "available": True,
        "language": str(body.get("language") or "saved"),
        "lines": lines,
        "source": "pasted",
        "savedAt": now_iso(),
        "note": "",
    }
    write_text_atomic(path, json.dumps(doc, ensure_ascii=False))
    return JSONResponse(doc)


async def api_link_preview(request: Request):
    if load_settings().get("richLinkPreviews") is not True:
        return JSONResponse({"error": "Link previews are off."}, status_code=403)
    url = request.query_params.get("url", "").strip()
    if not url:
        return JSONResponse({"error": "Missing url parameter"}, status_code=400)
    try:
        data = await asyncio.to_thread(fetch_link_preview, url)
        return JSONResponse(data)
    except ValueError as exc:
        return JSONResponse({"error": str(exc)}, status_code=400)
    except Exception as exc:
        return JSONResponse({"error": str(exc)}, status_code=500)


async def api_youtube_transcript(request: Request):
    url = request.query_params.get("url", "").strip()
    lang = request.query_params.get("lang", "auto").strip()
    if not url:
        return JSONResponse({"error": "Missing url parameter"}, status_code=400)
    try:
        data = await asyncio.to_thread(fetch_youtube_transcript, url, lang)
        return JSONResponse(data)
    except ValueError as exc:
        return JSONResponse({"error": str(exc)}, status_code=400)
    except Exception as exc:
        return JSONResponse({"videoId": extract_youtube_id(url), "available": False, "lines": [], "language": "", "note": f"Could not load captions ({type(exc).__name__})."})
