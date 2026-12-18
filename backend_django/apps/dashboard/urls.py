from django.urls import path
from . import reports, views

urlpatterns = [
    path("dashboard/summary", views.summary),
    path("dashboard/recent-orders", views.recent_orders),
    path("dashboard/reports", reports.reports),
    path("dashboard/reports/sales.csv", reports.sales_csv),
]
