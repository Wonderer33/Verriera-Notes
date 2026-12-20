from starlette.responses import JSONResponse

from ..graph import build_heatmap_and_stats
from ..habits import change
from ..security import get_scope_info


async def api_habits(request):
    if request.method != "GET":
        try:
            data = await request.json()
            if not isinstance(data, dict):
                raise ValueError("Invalid habit")
            if "scopeId" in data and data["scopeId"] != get_scope_info(request)["scopeId"]:
                return JSONResponse({"error": "Vault changed"}, status_code=409)
            change(request.method, request.path_params.get("habit_id"), data)
        except KeyError:
            return JSONResponse({"error": "Habit not found"}, status_code=404)
        except ValueError as exc:
            return JSONResponse({"error": str(exc)}, status_code=400)
    stats = build_heatmap_and_stats()
    return JSONResponse({"habits": stats["habits"], "stats": stats})
