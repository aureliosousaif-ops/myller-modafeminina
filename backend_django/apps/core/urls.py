from django.urls import path
from .views import health
from apps.cms.views import public_content
from apps.cms.content_views import public_site_content
from apps.cms.gallery_views import public_gallery

urlpatterns = [
    path("health", health),
    path("public/content", public_content),
    path("public/site-content", public_site_content),
    path("public/gallery", public_gallery),
]
