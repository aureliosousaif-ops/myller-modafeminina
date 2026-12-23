"""Retirada na loja física: sem frete, sem endereço, pagamento liberado na hora."""
import json

from django.utils import timezone

from apps.shipping import config as ship_config
from apps.shipping.models import ShippingSetting

from .models import Order
from .test_coupons import SAME, CouponCheckoutBase


class PickupBase(CouponCheckoutBase):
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


class PickupCheckoutTests(PickupBase):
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


class PickupReadyTests(PickupBase):
    """Painel: separar, avisar no WhatsApp e confirmar a retirada."""

    def _paid_pickup(self):
        self._enable()
        self._pickup_order()
        Order.objects.update(payment_status='PAID', status='PAID')
        return Order.objects.get()

    def test_ready_then_picked_up(self):
        from apps.orders.events import progress
        from apps.shipping import deliveries as dlv

        order = self._paid_pickup()
        self.assertEqual(dlv.allowed_events(order), {'PREPARING', 'READY_FOR_PICKUP'})
        with self.assertRaises(dlv.DeliveryError):
            dlv.add_event(order, {'status': 'SHIPPED'})
        dlv.add_event(order, {'status': 'READY_FOR_PICKUP'})
        order.refresh_from_db()
        self.assertEqual((order.status, order.delivery_status), ('PICKING', 'READY_FOR_PICKUP'))
        prog = progress(order)
        self.assertEqual(prog['steps'][prog['current']], 'Pronto para retirada')
        url = dlv.delivery_payload(order, admin=True)['pickup']['whatsappUrl']
        self.assertTrue(url.startswith('https://wa.me/5511999999999?text='))
        self.assertIn(order.code, url)
        self.assertNotIn('whatsappUrl', dlv.delivery_payload(order)['pickup'])
        dlv.add_event(order, {'status': 'PICKED_UP'})
        order.refresh_from_db()
        self.assertEqual((order.status, order.delivery_status), ('DELIVERED', 'PICKED_UP'))
        self.assertIsNotNone(order.delivered_at)
        self.assertEqual(dlv.allowed_events(order), set())

    def test_customer_sees_ready_label(self):
        from apps.shipping import deliveries as dlv

        order = self._paid_pickup()
        dlv.add_event(order, {'status': 'READY_FOR_PICKUP'})
        data = self.client.get(f'/api/v1/store/me/orders/{order.id}')
        self.assertEqual(data.status_code, 200, data.content)
        self.assertIn('Pronto para retirada', data.content.decode())

    def test_no_whatsapp_link_without_phone(self):
        from apps.shipping import deliveries as dlv

        order = self._paid_pickup()
        Order.objects.update(shipping_phone='123')
        order.refresh_from_db()
        if order.customer_id:
            type(order.customer).objects.filter(id=order.customer_id).update(phone=None)
            order.refresh_from_db()
        self.assertIsNone(dlv.pickup_whatsapp_url(order))


class ChangeOfMindTests(PickupBase):
    """A cliente volta e muda a escolha: vale a última, sem reaproveitar o pedido antigo."""

    def test_delivery_changed_to_pickup_has_no_shipping(self):
        self._enable()
        first = self._order(key='idem-change-0001').json()['data']['order']
        self.assertEqual((first['deliveryMethod'], first['status']), ('SHIPPING', 'AWAITING_SHIPPING'))
        res = self._pickup_order(key='idem-change-0001')
        self.assertEqual(res.status_code, 201, res.content)
        order = res.json()['data']['order']
        self.assertEqual((order['deliveryMethod'], order['shippingCents'], order['totalCents']), ('PICKUP', 0, self.price))
        old = Order.objects.get(id=first['id'])
        self.assertEqual((old.status, old.idempotency_key), ('CANCELED', None))
        # Repetir o envio não cria outro pedido.
        again = self._pickup_order(key='idem-change-0001')
        self.assertEqual((again.status_code, again.json()['data']['order']['id']), (200, order['id']))
        self.assertEqual(Order.objects.count(), 2)

    def test_pickup_changed_to_delivery(self):
        self._enable()
        self._pickup_order(key='idem-change-0002')
        order = self._order(key='idem-change-0002').json()['data']['order']
        self.assertEqual((order['deliveryMethod'], order['status'], order['totalCents']), ('SHIPPING', 'AWAITING_SHIPPING', None))

    def test_same_delivery_order_is_not_duplicated(self):
        first = self._order(key='idem-change-0003').json()['data']['order']
        again = self._order(key='idem-change-0003')
        self.assertEqual((again.status_code, again.json()['data']['order']['id']), (200, first['id']))
        self.assertEqual(Order.objects.count(), 1)

    def test_changed_quantity_and_single_use_coupon(self):
        self._enable()
        self._coupon(max_uses_per_customer=1)
        self._pickup_order(key='idem-change-0004', couponCode='BEMVINDA10')
        res = self._pickup_order(key='idem-change-0004', couponCode='BEMVINDA10', items=self._items(2))
        self.assertEqual(res.status_code, 201, res.content)
        order = res.json()['data']['order']
        self.assertEqual((order['subtotalCents'], order['discountCents']), (self.price * 2, self.price * 2 // 10))

    def test_refused_change_keeps_the_previous_order(self):
        self._enable()
        first = self._pickup_order(key='idem-change-0005').json()['data']['order']
        self.assertEqual(self._pickup_order(key='idem-change-0005', items=self._items(20)).status_code, 409)
        self.assertEqual(self._pickup_order(key='idem-change-0005', couponCode='NAOEXISTE').json()['error']['code'][:7], 'COUPON_')
        old = Order.objects.get()
        self.assertEqual((str(old.id), old.status, old.idempotency_key), (first['id'], 'PENDING', 'idem-change-0005'))

    def test_paid_or_canceled_order_is_never_replaced(self):
        self._enable()
        first = self._pickup_order(key='idem-change-0006').json()['data']['order']
        Order.objects.filter(id=first['id']).update(status='PAID', payment_status='PAID')
        res = self._order(key='idem-change-0006')
        self.assertEqual((res.status_code, res.json()['error']['code']), (409, 'IDEMPOTENCY_CONFLICT'))
        self.assertEqual(Order.objects.get().status, 'PAID')
        Order.objects.filter(id=first['id']).update(status='CANCELED', payment_status='PENDING')
        self.assertEqual(self._pickup_order(key='idem-change-0006').status_code, 409)
        self.assertEqual(self._pickup_order(key='idem-change-0007').status_code, 201)
