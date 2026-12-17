from django.urls import path
from . import views

urlpatterns = [
    path("orders", views.admin_orders),
    path("orders/<str:order_id>", views.admin_order_detail),
    path("orders/<str:order_id>/status", views.admin_order_status),
]
