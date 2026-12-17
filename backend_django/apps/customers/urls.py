from django.urls import path
from . import views

urlpatterns = [
    path("customers", views.admin_customers),
    path("customers/<str:customer_id>", views.admin_customer_detail),
]
