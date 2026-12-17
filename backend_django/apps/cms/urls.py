from django.urls import path
from . import views

urlpatterns = [
    path("cms/settings", views.admin_cms_settings),
    path("cms/banners", views.admin_cms_banners),
    path("cms/banners/<str:banner_id>", views.admin_cms_banner_detail),
    path("cms/pages", views.admin_cms_pages),
    path("cms/pages/<str:page_id>", views.admin_cms_page_detail),
]
