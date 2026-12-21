from django.urls import path
from . import views

urlpatterns = [
    path("checkout/orders/<str:order_id>/payments", views.create_payment),
    path("checkout/payments/<str:payment_id>/status", views.payment_status),
    path("payments/webhooks/mercadopago", views.mercadopago_webhook),
    path("payments/webhooks/asaas", views.asaas_webhook),
    path("internal/payments/expire", views.internal_expire),
]
