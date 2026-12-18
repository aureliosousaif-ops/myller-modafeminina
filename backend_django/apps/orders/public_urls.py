from django.urls import path
from . import views

urlpatterns = [
    path("checkout/config", views.checkout_config),
    path("checkout/coupon", views.checkout_coupon),
    path("checkout/shipping-quotes", views.checkout_shipping_quotes),
    path("checkout/orders", views.checkout_orders),
    path("checkout/orders/<str:order_id>", views.checkout_order_detail),
    path("checkout/orders/<str:order_id>/payment-options", views.checkout_payment_options),
]
