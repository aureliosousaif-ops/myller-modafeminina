from django.http import JsonResponse
from django.db import connection


def health(_request):
    payload = {
        "success": True,
        "data": {
            "status": "ok",
            "service": "myller-backend",
            "database": {"configured": _db_configured(), "connected": False},
        },
    }
    if payload["data"]["database"]["configured"]:
        try:
            with connection.cursor() as cursor:
                cursor.execute("SELECT 1")
                cursor.fetchone()
            payload["data"]["database"]["connected"] = True
        except Exception:
            payload["data"]["database"]["connected"] = False
    return JsonResponse(payload)


def _db_configured() -> bool:
    # sqlite local default counts as configured for dev; env DATABASE_URL is main signal in prod.
    from django.conf import settings
    return bool(settings.DATABASES.get("default", {}).get("NAME"))
