"""Retirada na loja física: sem frete, sem endereço, pagamento liberado na hora."""
import json

from django.utils import timezone

from apps.shipping import config as ship_config
from apps.shipping.models import ShippingSetting

from .models import Order
from .test_coupons import SAME, CouponCheckoutBase


class PickupCheckoutTests(CouponCheckoutBase):
    def _enable(self, enabled=True, address='Rua das Flores, 10, Centro, Palmas'):
        ShippingSetting.objects.update_or_create(scope=ship_config.STORE, defaults={
            'enabled': True, 'updated_at': timezone.now(),
            'values': {'pickup_enabled': enabled, 'pickup_address': address, 'pickup_hours': 'Seg a sáb, 9h às 18h'},
        })
        ship_config.invalidate()

    def _pickup_order(self, key='idem-pickup-0001', **extra):
        payload = {
            'customer': {'fullName': 'Ana', 'phone': '11999999999'},
            'deliveryMethod': 'PICKUP', 'items': self._items(), 'idempotencyKey': key, **extra,
        }
        return self.client.post('/api/v1/checkout/orders', data=json.dumps(payload), content_type='application/json', **SAME)

    def test_config_hides_pickup_when_off(self):
        data = self.client.get('/api/v1/checkout/config').json()['data']
        self.assertEqual(data['pickup'], {'available': False})
        self._enable()
        pick = self.client.get('/api/v1/checkout/config').json()['data']['pickup']
        self.assertTrue(pick['available'])
        self.assertEqual(pick['address'], 'Rua das Flores, 10, Centro, Palmas')

    def test_pickup_refused_when_store_does_not_offer_it(self):
        res = self._pickup_order()
        self.assertEqual(res.status_code, 400)
        self.assertEqual(res.json()['error']['code'], 'PICKUP_UNAVAILABLE')
        self._enable(enabled=False)
        self.assertEqual(self._pickup_order(key='idem-pickup-0002').status_code, 400)
        self.assertFalse(Order.objects.exists())

    def test_pickup_order_has_no_shipping_and_can_be_paid(self):
        self._enable()
        res = self._pickup_order(shippingQuoteId='x', shippingOptionKey='y')
        self.assertEqual(res.status_code, 201, res.content)
        body = res.json()['data']
        self.assertEqual(body['nextStep'], 'PAYMENT')
        self.assertEqual(body['order']['deliveryMethod'], 'PICKUP')
        order = Order.objects.get()
        self.assertEqual((order.shipping_cents, order.total_cents), (0, self.price))
        self.assertEqual((order.status, order.carrier), ('PENDING', 'PICKUP'))
        self.assertIsNone(order.shipping_cep)
        detail = self.client.get(f'/api/v1/checkout/orders/{order.id}').json()['data']['order']
        self.assertTrue(detail['canPay'])

    def test_customer_sees_pickup_address_on_order(self):
        self._enable()
        order_id = self._pickup_order().json()['data']['order']['id']
        dl = self.client.get(f'/api/v1/store/me/orders/{order_id}').json()['data']['order']['delivery']
        self.assertEqual(dl['pickup']['address'], 'Rua das Flores, 10, Centro, Palmas')
        self.assertEqual(dl['carrierLabel'], 'Retirada na loja')

    def test_store_settings_require_address_to_enable(self):
        with self.assertRaises(ship_config.SettingsError):
            ship_config.clean_store({'pickupEnabled': True, 'pickupAddress': ''})
        out = ship_config.clean_store({'pickupEnabled': True, 'pickupAddress': 'Rua A, 1'})
        self.assertTrue(out['pickup_enabled'])
