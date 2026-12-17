from rest_framework.views import exception_handler as drf_exception_handler
from rest_framework.response import Response
from rest_framework import status as drf_status
from rest_framework.exceptions import ValidationError, AuthenticationFailed, NotAuthenticated, PermissionDenied, NotFound, MethodNotAllowed, Throttled


def api_exception_handler(exc, context):
    response = drf_exception_handler(exc, context)
    if response is None:
        return Response({
            "success": False,
            "error": {"code": "INTERNAL_ERROR", "message": "Internal server error."},
        }, status=drf_status.HTTP_500_INTERNAL_SERVER_ERROR)

    code = "INTERNAL_ERROR"
    message = "Internal server error."
    details = None
    if isinstance(exc, (NotAuthenticated, AuthenticationFailed)):
        code = "UNAUTHORIZED"
        message = str(exc.detail) if getattr(exc, "detail", None) else "Authentication required."
        response.status_code = drf_status.HTTP_401_UNAUTHORIZED
    elif isinstance(exc, PermissionDenied):
        code = "FORBIDDEN"
        message = str(exc.detail) if getattr(exc, "detail", None) else "Forbidden."
        response.status_code = drf_status.HTTP_403_FORBIDDEN
    elif isinstance(exc, NotFound):
        code = "NOT_FOUND"
        message = str(exc.detail) if getattr(exc, "detail", None) else "Resource not found."
    elif isinstance(exc, MethodNotAllowed):
        code = "METHOD_NOT_ALLOWED"
        message = str(exc.detail)
    elif isinstance(exc, Throttled):
        code = "RATE_LIMITED"
        message = "Too many requests."
    elif isinstance(exc, ValidationError):
        code = "INVALID_INPUT"
        message = "Invalid request."
        details = response.data
    else:
        # preserve DRF detail when meaningful
        detail = getattr(exc, "detail", None)
        if isinstance(detail, str):
            message = detail
        if response.status_code == 404:
            code = "NOT_FOUND"

    payload = {"success": False, "error": {"code": code, "message": message}}
    if details is not None:
        payload["error"]["details"] = details
    return Response(payload, status=response.status_code)
