from django.urls import path
from . import views

urlpatterns = [
    path("orders/awaiting-shipping", views.admin_orders_awaiting_shipping),
    path("orders/<str:order_id>/shipping", views.admin_order_shipping),
]
urlpatterns += [
    path("deliveries", views.admin_deliveries),
    path("orders/<uuid:order_id>/delivery", views.admin_order_delivery),
    path("orders/<uuid:order_id>/delivery/events", views.admin_order_delivery_event),
]
urlpatterns += [
    path("shipping/integrations", views.admin_shipping_integrations),
    path("shipping/melhorenvio/authorize", views.admin_melhorenvio_authorize),
    path("shipping/settings", views.admin_shipping_settings),
    path("shipping/settings/store", views.admin_shipping_settings_store),
    path("shipping/settings/integrations/<str:provider>", views.admin_shipping_settings_integration),
    path("shipping/settings/integrations/<str:provider>/test", views.admin_shipping_settings_test),
    path("orders/<uuid:order_id>/shipment/label", views.admin_shipment_label),
    path("orders/<uuid:order_id>/shipment/label/purchase", views.admin_shipment_label_purchase),
    path("orders/<uuid:order_id>/shipment/label/print", views.admin_shipment_label_print),
    path("orders/<uuid:order_id>/shipment/tracking/sync", views.admin_shipment_tracking_sync),
]
urlpatterns += [
    path("shipping/superfrete/account", views.admin_superfrete_account),
    path("shipping/shipments", views.admin_shipments),
]
