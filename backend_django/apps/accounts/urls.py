from django.urls import path
from . import views

urlpatterns = [
    path("auth/login", views.login),
    path("auth/logout", views.logout),
    path("auth/me", views.me),
    path("auth/profile", views.profile),
    path("auth/password", views.change_password),
]
