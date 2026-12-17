from django.http import JsonResponse


class JsonErrorMiddleware:
    def __init__(self, get_response):
        self.get_response = get_response

    def __call__(self, request):
        return self.get_response(request)

    def process_exception(self, request, exception):
        # Let DRF handle API exceptions; this is fallback for non-DRF views.
        if request.path.startswith("/api/"):
            return JsonResponse({
                "success": False,
                "error": {"code": "INTERNAL_ERROR", "message": "Internal server error."},
            }, status=500)
        return None
