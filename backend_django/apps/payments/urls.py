from django.urls import path
from . import views

urlpatterns = [
    path("payments", views.admin_payments),
    path("payments/<str:payment_id>", views.admin_payment_detail),
]
