from django.urls import path
from . import views

urlpatterns = [
    path("dashboard/summary", views.summary),
    path("dashboard/recent-orders", views.recent_orders),
]
