from django.urls import path
from .views import health
from apps.cms.views import public_content

urlpatterns = [
    path("health", health),
    path("public/content", public_content),
]
