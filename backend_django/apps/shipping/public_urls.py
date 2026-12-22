from django.urls import path

from . import views

urlpatterns = [
    path("public/cep/<str:cep>", views.public_cep),
    path("shipping/melhorenvio/callback", views.melhorenvio_oauth_callback),
    path("shipping/melhorenvio/webhook", views.melhorenvio_webhook),
    path("shipping/superfrete/webhook", views.superfrete_webhook),
]
