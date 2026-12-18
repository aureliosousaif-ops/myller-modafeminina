from django.urls import path
from . import views
from . import settings_views as sv

urlpatterns = [
    path("settings/mercadopago", sv.admin_mp_settings),
    path("settings/mercadopago/test", sv.admin_mp_settings_test),
    path("settings/mercadopago/credentials/<str:field>", sv.admin_mp_settings_remove),
    path("payments", views.admin_payments),
    path("payments/<str:payment_id>", views.admin_payment_detail),
]
