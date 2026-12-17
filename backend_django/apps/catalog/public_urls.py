from django.urls import path
from . import views

urlpatterns = [
    path("public/catalog/products", views.public_products),
    path("public/catalog/products/<str:external_key>", views.public_product_detail),
]
