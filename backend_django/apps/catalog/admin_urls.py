from django.urls import path
from . import views

urlpatterns = [
    path("products", views.admin_products),
    path("products/import/preview", views.admin_products_import_preview),
    path("products/import/template", views.admin_products_import_template),
    path("products/import", views.admin_products_import),
    path("products/<str:product_id>", views.admin_product_detail),
    path("products/<str:product_id>/toggle", views.admin_product_toggle),
    path("products/<str:product_id>/images/upload", views.admin_product_image_upload),
    path("products/<str:product_id>/images/<str:image_id>", views.admin_product_image_delete),
    path("categories", views.admin_categories),
    path("categories/<str:category_id>", views.admin_category_detail),
    path("sizes", views.admin_sizes),
]
