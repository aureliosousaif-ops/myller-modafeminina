from urllib.parse import urlparse
from django.conf import settings


def get_request_origin(request) -> str | None:
    origin = request.headers.get("Origin")
    if origin:
        return origin
    referer = request.headers.get("Referer")
    if referer:
        try:
            u = urlparse(referer)
            return f"{u.scheme}://{u.netloc}"
        except Exception:
            return None
    return None


def is_trusted_origin(request) -> bool:
    sec_fetch_site = request.headers.get("Sec-Fetch-Site")
    if sec_fetch_site:
        s = sec_fetch_site.lower()
        if s == "same-origin":
            return True
        if s in {"same-site", "cross-site", "none"}:
            return False
    origin = get_request_origin(request)
    if not origin:
        return False
    if origin in settings.CORS_ALLOWED_ORIGINS or origin in settings.CSRF_TRUSTED_ORIGINS:
        return True
    try:
        u = urlparse(origin)
        host = request.get_host()
        return u.netloc == host
    except Exception:
        return False


def require_trusted_origin(request):
    if request.method in ("POST", "PUT", "PATCH", "DELETE"):
        return is_trusted_origin(request)
    return True
