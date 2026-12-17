from django.urls import path
from . import views

urlpatterns = [
    path("orders/awaiting-shipping", views.admin_orders_awaiting_shipping),
    path("orders/<str:order_id>/shipping", views.admin_order_shipping),
]
