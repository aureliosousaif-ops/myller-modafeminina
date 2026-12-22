from django.urls import path
from . import views
from . import coupon_admin_views as cv

urlpatterns = [
    path("coupons", cv.admin_coupons),
    path("coupons/<uuid:coupon_id>", cv.admin_coupon_detail),
    path("orders", views.admin_orders),
    path("orders/paid-feed", views.admin_paid_feed),
    path("orders/<str:order_id>", views.admin_order_detail),
    path("orders/<str:order_id>/status", views.admin_order_status),
]
