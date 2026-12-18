from django.urls import path, include, re_path
from django.http import JsonResponse
from django.conf import settings
from django.views.static import serve
import os

def health(_request):
    return JsonResponse({"status": "ok", "service": "myller-backend"})

urlpatterns = [
    # Frontend is served by WhiteNoise from frontend_dist (WHITENOISE_ROOT + index_file).
    # Keep API/health explicit. Do not add a catch-all HTML fallback.
    path("health", health),
    path("api/v1/", include("apps.core.urls")),
    path("api/v1/", include("apps.catalog.public_urls")),
    path("api/v1/", include("apps.orders.public_urls")),
    path("api/v1/", include("apps.payments.public_urls")),
    path("api/v1/", include("apps.customers.customer_auth_urls")),
    path("api/v1/", include("apps.shipping.public_urls")),
    path("api/v1/admin/", include("apps.accounts.urls")),
    path("api/v1/admin/", include("apps.dashboard.urls")),
    path("api/v1/admin/", include("apps.shipping.urls")),
    path("api/v1/admin/", include("apps.orders.urls")),
    path("api/v1/admin/", include("apps.payments.urls")),
    path("api/v1/admin/", include("apps.inventory.urls")),
    path("api/v1/admin/", include("apps.customers.urls")),
    path("api/v1/admin/", include("apps.catalog.admin_urls")),
    path("api/v1/admin/", include("apps.cms.urls")),
]

# Local dev serving for uploaded product images (matches Express behavior)
_upload_dir = settings.PRODUCT_IMAGE_LOCAL_DIR
os.makedirs(_upload_dir, exist_ok=True)
urlpatterns += [
    re_path(r'^uploads/product-images/(?P<path>.*)$', serve, {'document_root': _upload_dir}),
]
