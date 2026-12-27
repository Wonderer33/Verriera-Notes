"""HTTP request handlers, grouped by feature. Routes live in verriera_notes.app."""
from __future__ import annotations

import json
from typing import Any, Dict

from starlette.exceptions import HTTPException
from starlette.requests import Request


async def json_object(request: Request) -> Dict[str, Any]:
    """The JSON object in a request. Anything else is answered with 400.

    NaN and infinity are refused: one of them in a saved file would make every later answer that holds it fail.
    """
    try:
        data = await request.json()
        if isinstance(data, dict):
            # "replace" takes out half emojis, which have no UTF-8 form.
            return json.loads(json.dumps(data, ensure_ascii=False, allow_nan=False).encode("utf-8", "replace"))
    except (ValueError, RecursionError):
        pass
    raise HTTPException(400, "Invalid request.")
