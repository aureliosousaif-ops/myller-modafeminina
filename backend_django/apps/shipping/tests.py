"""Etapa 1 de frete: CEP, entrega manual, movimentações, permissões e visão da cliente."""
import json
import urllib.error
from datetime import timedelta
from unittest import mock

from django.conf import settings
from django.core.cache import cache
from django.test import Client, TestCase, override_settings
from django.utils import timezone

from apps.accounts.models import AdminUser
from apps.accounts.security import create_admin_session_token, hash_password
from apps.orders.models import DeliveryEvent, Order
from apps.orders.test_coupons import SAME, CouponCheckoutBase

from . import cep


class CepNormalizeTests(TestCase):
    def test_normalize(self):
        self.assertEqual(cep.normalize_cep('01001-000'), '01001000')
        self.assertEqual(cep.normalize_cep(' 01001 000 '), '01001000')
        for bad in ('', None, '1234567', '123456789', '00000000', 'abcdefgh'):
            self.assertIsNone(cep.normalize_cep(bad), bad)
        self.assertEqual(cep.format_cep('01001000'), '01001-000')


VIACEP_OK = {'cep': '01001-000', 'logradouro': 'Praça da Sé', 'bairro': 'Sé', 'localidade': 'São Paulo', 'uf': 'SP'}


@override_settings(SECURE_SSL_REDIRECT=False)
class PublicCepTests(TestCase):
    def setUp(self):
        cache.clear()
        self.client = Client(HTTP_HOST='localhost')

    def test_invalid_format(self):
        res = self.client.get('/api/v1/public/cep/123')
        self.assertEqual(res.status_code, 400)
        self.assertEqual(res.json()['error']['code'], 'INVALID_CEP')

    @mock.patch('apps.shipping.cep._get_json', return_value=VIACEP_OK)
    def test_found_and_cached(self, get_json):
        res = self.client.get('/api/v1/public/cep/01001-000')
        self.assertEqual(res.status_code, 200)
        self.assertEqual(res.json()['data']['address'], {'cep': '01001-000', 'street': 'Praça da Sé', 'district': 'Sé', 'city': 'São Paulo', 'state': 'SP'})
        self.client.get('/api/v1/public/cep/01001000')
        self.assertEqual(get_json.call_count, 1)  # segunda vez veio do cache

    @mock.patch('apps.shipping.cep._get_json', side_effect=[{'erro': True}, urllib.error.HTTPError('u', 404, 'nf', {}, None)])
    def test_not_found(self, _):
        res = self.client.get('/api/v1/public/cep/99999998')
        self.assertEqual(res.status_code, 404)

    @mock.patch('apps.shipping.cep._get_json', side_effect=[TimeoutError(), {'street': 'Rua A', 'neighborhood': 'Centro', 'city': 'Recife', 'state': 'PE'}])
    def test_fallback_to_second_provider(self, _):
        res = self.client.get('/api/v1/public/cep/50010000')
        self.assertEqual(res.status_code, 200)
        self.assertEqual(res.json()['data']['address']['city'], 'Recife')

    @mock.patch('apps.shipping.cep._get_json', side_effect=TimeoutError())
    def test_providers_down(self, _):
        res = self.client.get('/api/v1/public/cep/50010000')
        self.assertEqual(res.status_code, 503)
        self.assertEqual(res.json()['error']['code'], 'CEP_UNAVAILABLE')

    @mock.patch('apps.shipping.cep._get_json', return_value=VIACEP_OK)
    def test_rate_limited(self, _):
        codes = [self.client.get(f'/api/v1/public/cep/0100100{i % 10}').status_code for i in range(41)]
        self.assertEqual(codes[-1], 429)


@override_settings(SECURE_SSL_REDIRECT=False)
class CheckoutCepValidationTests(CouponCheckoutBase):
    def test_invalid_cep_or_uf_is_refused(self):
        from apps.orders.test_coupons import ADDRESS
        for bad in ({**ADDRESS, 'cep': '123'}, {**ADDRESS, 'state': 'XX'}):
            payload = {'customer': {'fullName': 'Ana', 'phone': '11999999999'}, 'shippingAddress': bad, 'items': self._items(), 'idempotencyKey': f'idem-cep-{bad["cep"]}-{bad["state"]}'}
            res = self.client.post('/api/v1/checkout/orders', data=json.dumps(payload), content_type='application/json', **SAME)
            self.assertEqual(res.status_code, 400)
        self.assertFalse(Order.objects.exists())

    def test_cep_is_normalized(self):
        self.assertEqual(self._order().status_code, 201)
        self.assertEqual(Order.objects.get().shipping_cep, '01001-000')


@override_settings(SECURE_SSL_REDIRECT=False)
class DeliveryTests(CouponCheckoutBase):
    def setUp(self):
        super().setUp()
        now = timezone.now()
        self.admins = {}
        for role in ('ADMIN', 'MANAGER', 'OPERATOR'):
            admin = AdminUser.objects.create(email=f'{role.lower()}@d.com', name=f'Pessoa {role}', role=role, password_hash=hash_password('x' * 12), is_active=True, created_at=now, updated_at=now)
            c = Client(HTTP_HOST='localhost')
            c.cookies[settings.ADMIN_SESSION_COOKIE] = create_admin_session_token(admin)
            self.admins[role] = c
        self._order()
        self.order = Order.objects.get()
        Order.objects.filter(id=self.order.id).update(status='PAID', payment_status='PAID', shipping_cents=1500, total_cents=self.order.subtotal_cents + 1500)
        self.order.refresh_from_db()

    def _patch(self, body, role='MANAGER'):
        return self.admins[role].patch(f'/api/v1/admin/orders/{self.order.id}/delivery', data=json.dumps(body), content_type='application/json', **SAME)

    def _event(self, status, role='MANAGER', **extra):
        return self.admins[role].post(f'/api/v1/admin/orders/{self.order.id}/delivery/events', data=json.dumps({'status': status, **extra}), content_type='application/json', **SAME)

    def test_full_manual_delivery_flow(self):
        self.assertEqual(self._event('PREPARING').status_code, 201)
        self.order.refresh_from_db()
        self.assertEqual(self.order.status, 'PICKING')
        self.assertEqual(self._event('SHIPPED').json()['error']['code'], 'CARRIER_REQUIRED')
        eta = (timezone.localdate() + timedelta(days=5)).isoformat()
        res = self._patch({'carrier': 'CORREIOS', 'service': 'PAC', 'trackingCode': 'qb 123456789br', 'estimatedDeliveryDate': eta})
        self.assertEqual(res.status_code, 200)
        self.assertEqual(res.json()['data']['delivery']['trackingCode'], 'QB123456789BR')
        self.assertEqual(self._event('SHIPPED', description='Postado na agência').status_code, 201)
        self.assertEqual(self._event('IN_TRANSIT', location='Curitiba/PR').status_code, 201)
        self.assertEqual(self._event('OUT_FOR_DELIVERY').status_code, 201)
        res = self._event('DELIVERED')
        self.assertEqual(res.status_code, 201)
        self.order.refresh_from_db()
        self.assertEqual((self.order.status, self.order.delivery_status), ('DELIVERED', 'DELIVERED'))
        self.assertIsNotNone(self.order.posted_at)
        self.assertIsNotNone(self.order.delivered_at)
        self.assertEqual(self._event('IN_TRANSIT').status_code, 409)  # nada depois de entregue

        detail = self.client.get(f'/api/v1/store/me/orders/{self.order.id}').json()['data']['order']
        d = detail['delivery']
        self.assertEqual(d['carrierLabel'], 'Correios')
        self.assertEqual(d['service'], 'PAC')
        self.assertEqual(d['statusLabel'], 'Entregue')
        self.assertEqual([e['label'] for e in d['events']][:2], ['Entregue', 'Saiu para entrega'])
        self.assertNotIn('by', d['events'][0])  # nome de quem lançou fica só no painel
        self.assertEqual(detail['progress']['current'], 5)
        self.assertEqual(d['trackingPage'], 'https://rastreamento.correios.com.br/app/index.php')

    def test_cannot_skip_steps_or_use_unpaid_orders(self):
        self.assertEqual(self._event('DELIVERED').status_code, 409)
        self.assertEqual(self._event('NOPE').status_code, 400)
        Order.objects.filter(id=self.order.id).update(payment_status='PENDING', status='PENDING')
        self.assertEqual(self._patch({'carrier': 'CORREIOS'}).status_code, 409)

    def test_validation(self):
        self.assertEqual(self._patch({'carrier': 'FOO'}).status_code, 400)
        self.assertEqual(self._patch({'carrier': 'OTHER'}).status_code, 400)
        self.assertEqual(self._patch({'carrier': 'OTHER', 'carrierName': 'Transportes Sul'}).json()['data']['delivery']['carrierLabel'], 'Transportes Sul')
        self.assertEqual(self._patch({'trackingCode': '<script>'}).status_code, 400)
        self.assertEqual(self._patch({'estimatedDeliveryDate': '2001-01-01'}).status_code, 400)
        future = (timezone.now() + timedelta(days=2)).isoformat()
        self.assertEqual(self._patch({'postedAt': future}).status_code, 400)

    def test_permissions_and_origin(self):
        self.assertEqual(self.admins['OPERATOR'].get('/api/v1/admin/deliveries').status_code, 200)
        self.assertEqual(self._patch({'carrier': 'CORREIOS'}, role='OPERATOR').status_code, 403)
        self.assertEqual(self._event('PREPARING', role='OPERATOR').status_code, 403)
        anon = Client(HTTP_HOST='localhost')
        self.assertEqual(anon.get('/api/v1/admin/deliveries').status_code, 401)
        res = self.admins['MANAGER'].patch(f'/api/v1/admin/orders/{self.order.id}/delivery', data='{"carrier":"CORREIOS"}', content_type='application/json', HTTP_ORIGIN='https://evil.example')
        self.assertEqual(res.status_code, 403)

    def test_list_tabs_and_late_flag(self):
        self._patch({'carrier': 'LOGGI', 'trackingCode': 'LG123456', 'estimatedDeliveryDate': timezone.localtime(self.order.created_at).date().isoformat()})
        data = self.admins['MANAGER'].get('/api/v1/admin/deliveries?tab=pending').json()['data']
        self.assertEqual(data['counts']['pending'], 1)
        row = data['items'][0]
        self.assertEqual(row['carrierLabel'], 'Loggi')
        found = self.admins['MANAGER'].get('/api/v1/admin/deliveries?tab=pending&q=LG1234').json()['data']['items']
        self.assertEqual(len(found), 1)

    def test_order_status_screen_keeps_delivery_in_sync(self):
        res = self.admins['MANAGER'].patch(f'/api/v1/admin/orders/{self.order.id}/status', data=json.dumps({'status': 'PICKING'}), content_type='application/json', **SAME)
        self.assertEqual(res.status_code, 200)
        self.order.refresh_from_db()
        self.assertEqual(self.order.delivery_status, 'PREPARING')
        self.assertEqual(DeliveryEvent.objects.filter(order=self.order).count(), 1)
        admin_detail = self.admins['MANAGER'].get(f'/api/v1/admin/orders/{self.order.id}').json()['data']['order']
        self.assertEqual(admin_detail['delivery']['statusLabel'], 'Preparando pedido')
        self.assertEqual(admin_detail['delivery']['events'][0]['by'], 'Pessoa MANAGER')
