from django.urls import path
from . import views
from . import settings_views as sv

urlpatterns = [
    path("settings/mercadopago", sv.admin_provider_settings, {"provider": "mercadopago"}),
    path("settings/mercadopago/test", sv.admin_provider_settings_test, {"provider": "mercadopago"}),
    path("settings/mercadopago/credentials/<str:field>", sv.admin_provider_settings_remove, {"provider": "mercadopago"}),
    path("payments", views.admin_payments),
    path("payments/<str:payment_id>", views.admin_payment_detail),
    path("payments/<str:payment_id>/sync", views.admin_payment_sync),
]
