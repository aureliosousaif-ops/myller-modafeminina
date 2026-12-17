from django.urls import path
from . import views

urlpatterns = [
    path("inventory", views.admin_inventory),
    path("inventory/movements", views.admin_inventory_movements),
]
