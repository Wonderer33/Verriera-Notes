"""The Starlette application: vault start-up, routes and middleware."""
from __future__ import annotations

import mimetypes

from starlette.applications import Starlette
from starlette.exceptions import HTTPException
from starlette.requests import Request
from starlette.responses import FileResponse, JSONResponse, Response
from starlette.routing import Route
from .api.habits import api_habits

from .api.docs import (
    api_doc_detail,
    api_doc_folders,
    api_doc_restore,
    api_doc_trash,
    api_doc_trash_item,
    api_docs,
    api_doc_convert,
    api_doc_export,
)
from .api.storage import api_checks, api_storage, lifespan
from .api.share import api_room_import, api_room_preview, api_share_export, api_share_import
from .api.system import api_auth_pair, api_auth_status, api_open_link, api_phone_info, api_phone_regenerate_pin, api_report, api_shutdown, api_updated, api_updates
from .api.vault import (
    api_attachment,
    api_bootstrap,
    api_canvas_detail,
    api_canvases,
    api_category_create,
    api_category_detail,
    api_channel_clear,
    api_channel_detail,
    api_channel_export,
    api_channel_fork,
    api_channels,
    api_daily,
    api_graph,
    api_import_obsidian,
    api_launch_screenpen,
    api_about_me,
    api_llm_bundle,
    api_memo_detail,
    api_memo_transcribe,
    api_memos,
    api_note_detail,
    api_notes,
    api_open_vault,
    api_screenpen_ink,
    api_search,
    api_settings,
    api_upload,
    api_voice_memo,
)
from .api.voice import (
    api_cloud_whisper_config,
    api_cloud_whisper_transcribe,
    api_hardware,
    api_voice_install,
    api_whisper_status,
    api_whisper_job,
    api_whisper_live,
    api_whisper_transcribe,
    api_whisper_warm,
)
from .api.web import api_link_preview, api_youtube_transcript, api_youtube_transcript_save
from .config import DIST_DIR
from .helpers import safe_child
from .security import _BodyLimitMiddleware, _LanAuthMiddleware



async def spa_fallback(request: Request):
    req_path = request.url.path.lstrip("/")
    if req_path and DIST_DIR.is_dir():
        try:
            candidate = safe_child(DIST_DIR, req_path)
        except ValueError:
            return Response("Not found", status_code=404)
        if candidate.is_file():
            headers = {}
            if req_path in ("sw.js", "index.html"):
                headers["Cache-Control"] = "no-cache"
            elif req_path.startswith("assets/"):
                headers["Cache-Control"] = "public, max-age=31536000, immutable"
            return FileResponse(candidate, headers=headers)
    index = DIST_DIR / "index.html"
    if index.is_file():
        return FileResponse(index, headers={"Cache-Control": "no-cache"})
    return Response("Verriera Notes frontend not built yet. Run `npm run build` in ./app.", status_code=503)


routes = [
    Route("/api/habits", api_habits, methods=["GET", "POST"]),
    Route("/api/habits/{habit_id}", api_habits, methods=["PATCH", "DELETE"]),
    Route("/api/habits/{habit_id}/check", api_habits, methods=["POST"]),
    Route("/api/storage", api_storage, methods=["GET", "POST"]),
    Route("/api/home/checks", api_checks, methods=["GET", "PATCH"]),
    Route("/api/bootstrap", api_bootstrap, methods=["GET"]),
    Route("/api/settings", api_settings, methods=["GET", "PATCH", "PUT"]),
    Route("/api/channels", api_channels, methods=["GET", "POST", "PUT"]),
    Route("/api/categories", api_category_create, methods=["POST"]),
    Route("/api/categories/{category_id}", api_category_detail, methods=["PATCH", "DELETE"]),
    Route("/api/channels/{channel_id}", api_channel_detail, methods=["PATCH", "DELETE"]),
    Route("/api/channels/{channel_id}/fork", api_channel_fork, methods=["POST"]),
    Route("/api/channels/{channel_id}/clear", api_channel_clear, methods=["POST"]),
    Route("/api/channels/{channel_id}/export", api_channel_export, methods=["GET"]),
    Route("/api/memos", api_memos, methods=["GET", "POST"]),
    Route("/api/memos/{memo_id}", api_memo_detail, methods=["PATCH", "DELETE"]),
    Route("/api/memos/{memo_id}/transcribe", api_memo_transcribe, methods=["POST"]),
    Route("/api/voice/memos", api_voice_memo, methods=["POST"]),
    Route("/api/notes", api_notes, methods=["GET", "POST"]),
    Route("/api/notes/{note_id}", api_note_detail, methods=["GET", "PUT", "PATCH", "DELETE"]),
    Route("/api/docs", api_docs, methods=["GET", "POST"]),
    Route("/api/doc-convert", api_doc_convert, methods=["POST"]),
    Route("/api/docs/{doc_id}/export", api_doc_export, methods=["GET"]),
    Route("/api/docs/{doc_id}", api_doc_detail, methods=["GET", "PUT", "PATCH", "DELETE"]),
    Route("/api/docs/{doc_id}/restore", api_doc_restore, methods=["POST"]),
    Route("/api/doc-trash", api_doc_trash, methods=["DELETE"]),
    Route("/api/doc-trash/{doc_id}", api_doc_trash_item, methods=["DELETE"]),
    Route("/api/doc-folders", api_doc_folders, methods=["POST", "PATCH", "DELETE"]),
    Route("/api/daily/{day}", api_daily, methods=["GET", "PUT"]),
    Route("/api/canvases", api_canvases, methods=["GET", "POST"]),
    Route("/api/canvases/{canvas_id}", api_canvas_detail, methods=["GET", "PUT", "PATCH", "DELETE"]),
    Route("/api/graph", api_graph, methods=["GET"]),
    Route("/api/search", api_search, methods=["GET"]),
    Route("/api/upload", api_upload, methods=["POST"]),
    Route("/api/attachments/{filename}", api_attachment, methods=["GET"]),
    Route("/api/hardware", api_hardware, methods=["GET"]),
    Route("/api/whisper/status", api_whisper_status, methods=["GET"]),
    Route("/api/voice/install", api_voice_install, methods=["POST"]),
    Route("/api/whisper/warm", api_whisper_warm, methods=["POST"]),
    Route("/api/whisper/live", api_whisper_live, methods=["POST"]),
    Route("/api/whisper/transcribe", api_whisper_transcribe, methods=["POST"]),
    Route("/api/whisper/jobs/{job_id}", api_whisper_job, methods=["GET"]),
    Route("/api/whisper/cloud", api_cloud_whisper_config, methods=["GET", "PUT", "POST", "DELETE"]),
    Route("/api/whisper/cloud/transcribe", api_cloud_whisper_transcribe, methods=["POST"]),
    Route("/api/about-me", api_about_me, methods=["GET", "PUT"]),
    Route("/api/llm-bundle", api_llm_bundle, methods=["GET"]),
    Route("/api/share/export", api_share_export, methods=["POST"]),
    Route("/api/share/import", api_share_import, methods=["POST"]),
    Route("/api/share/room", api_room_import, methods=["POST"]),
    Route("/api/share/room/preview", api_room_preview, methods=["POST"]),
    Route("/api/link-preview", api_link_preview, methods=["GET"]),
    Route("/api/youtube/transcript", api_youtube_transcript, methods=["GET"]),
    Route("/api/youtube/transcript", api_youtube_transcript_save, methods=["POST"]),
    Route("/api/auth/status", api_auth_status, methods=["GET"]),
    Route("/api/auth/pair", api_auth_pair, methods=["POST"]),
    Route("/api/phone/info", api_phone_info, methods=["GET"]),
    Route("/api/phone/regenerate-pin", api_phone_regenerate_pin, methods=["POST"]),
    Route("/api/report", api_report, methods=["GET"]),
    Route("/api/updates", api_updates, methods=["POST"]),
    Route("/api/updated", api_updated, methods=["GET"]),
    Route("/api/shutdown", api_shutdown, methods=["POST"]),
    Route("/api/screenpen/ink", api_screenpen_ink, methods=["GET", "PUT"]),
    Route("/api/screenpen/launch", api_launch_screenpen, methods=["POST"]),
    Route("/api/vault/open", api_open_vault, methods=["POST"]),
    Route("/api/open-link", api_open_link, methods=["POST"]),
    Route("/api/vault/import", api_import_obsidian, methods=["POST"]),
    Route("/{path:path}", spa_fallback, methods=["GET"]),
]



# Windows takes these types from the registry, where another program may have changed them. The browser then
# refuses the app's own files.
for ext, kind in ((".js", "text/javascript"), (".css", "text/css"), (".svg", "image/svg+xml"), (".json", "application/json")):
    mimetypes.add_type(kind, ext)


async def http_error(request: Request, exc: HTTPException):
    """Errors have the same form as in the handlers, which is what the app shows."""
    return JSONResponse({"error": exc.detail}, status_code=exc.status_code, headers=exc.headers)


app = Starlette(routes=routes, lifespan=lifespan, exception_handlers={HTTPException: http_error})

# The last middleware added runs first: host, origin and PIN checks happen before any body is read.
app.add_middleware(_BodyLimitMiddleware)

app.add_middleware(_LanAuthMiddleware)
