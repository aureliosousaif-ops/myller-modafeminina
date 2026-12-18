from django.urls import path
from . import customer_views as v

urlpatterns = [
    path('store/auth/register', v.register),
    path('store/auth/login', v.login),
    path('store/auth/me', v.me),
    path('store/auth/logout', v.logout),
    path('store/auth/profile', v.update_profile),
    path('store/auth/password', v.change_password),
    path('store/me/addresses', v.addresses),
    path('store/me/addresses/<uuid:address_id>', v.address_detail),
    path('store/me/orders', v.my_orders),
    path('store/me/orders/<uuid:order_id>', v.my_order_detail),
    path('store/me/favorites', v.favorites),
    path('store/me/favorites/<str:external_key>', v.favorite_detail),
]
