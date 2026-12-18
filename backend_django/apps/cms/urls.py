from django.urls import path
from . import views
from . import content_views as cv

urlpatterns = [
    path("cms/settings", views.admin_cms_settings),
    path("cms/banners", views.admin_cms_banners),
    path("cms/banners/<str:banner_id>", views.admin_cms_banner_detail),
    path("cms/pages", views.admin_cms_pages),
    path("cms/pages/<str:page_id>", views.admin_cms_page_detail),
    path("cms/content", cv.admin_content_list),
    path("cms/content/<str:key>/draft", cv.admin_content_draft),
    path("cms/content/<str:key>/publish", cv.admin_content_publish),
    path("cms/content/<str:key>/discard", cv.admin_content_discard),
    path("cms/content/<str:key>/restore", cv.admin_content_restore),
    path("cms/content/<str:key>/history", cv.admin_content_history),
]
