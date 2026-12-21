import json
import os
from datetime import timedelta
from unittest.mock import patch

from django.test import TestCase, Client, override_settings
from django.utils import timezone

from apps.catalog.models import Category, Product, Size, ProductVariant
from apps.inventory.models import Inventory, InventoryMovement
from apps.orders.models import Order, OrderItem
from apps.payments.models import Payment
from apps.payments.mercadopago import verify_webhook_signature, map_mp_status


MP_TEST_ENV = {'MERCADO_PAGO_ACCESS_TOKEN': 'TEST-token-de-teste', 'MERCADO_PAGO_PUBLIC_KEY': 'TEST-chave-de-teste', 'MP_ENVIRONMENT': 'sandbox'}


class PaymentsBase(TestCase):
    def setUp(self):
        env = patch.dict(os.environ, MP_TEST_ENV)
        env.start()
        self.addCleanup(env.stop)
        self.client = Client(HTTP_HOST='localhost')
        now = timezone.now()
        self.cat = Category.objects.create(name='Cat', slug='cat', sort_order=0, is_active=True, created_at=now, updated_at=now)
        self.size = Size.objects.create(label='M', sort_order=0, created_at=now, updated_at=now)
        self.product = Product.objects.create(external_key='p1', name='Produto', slug='p1', category=self.cat, description='', section='DROP', price_pix_cents=1000, price_normal_cents=1200, is_active=True, created_at=now, updated_at=now)
        self.variant = ProductVariant.objects.create(product=self.product, size=self.size, is_active=True, created_at=now, updated_at=now)
        self.inv = Inventory.objects.create(variant=self.variant, quantity_on_hand=10, quantity_reserved=0, min_stock=0, created_at=now, updated_at=now)
        self.order = Order.objects.create(code='MYL-1', status='PENDING', channel='WEB', currency='BRL', subtotal_cents=1000, discount_cents=0, shipping_cents=0, total_cents=1000, payment_method='PIX', payment_status='PENDING', idempotency_key='order-idem-1', shipping_recipient_name='Ana', shipping_phone='11999999999', shipping_cep='01001000', shipping_street='Rua', shipping_number='1', shipping_district='Centro', shipping_city='SP', shipping_state='SP', shipping_country='BR', created_at=now, updated_at=now)
        OrderItem.objects.create(order=self.order, product=self.product, variant=self.variant, product_name_snapshot='Produto', size_snapshot='M', unit_price_cents=1000, quantity=1, line_total_cents=1000, created_at=now, updated_at=now)

    def _sig_headers(self, secret, data_id, req_id='req-1', ts=None):
        import hmac, hashlib, time
        if ts is None:
            ts = str(int(time.time()))
        manifest = f"id:{data_id};request-id:{req_id};ts:{ts};"
        v1 = hmac.new(secret.encode(), manifest.encode(), hashlib.sha256).hexdigest()
        return {'HTTP_X_SIGNATURE': f'ts={ts},v1={v1}', 'HTTP_X_REQUEST_ID': req_id}


class MercadoPagoServiceTests(TestCase):
    def test_map_status(self):
        self.assertEqual(map_mp_status('approved')['payment_status'], 'PAID')
        self.assertEqual(map_mp_status('rejected')['payment_status'], 'FAILED')
        self.assertEqual(map_mp_status('pending')['payment_status'], 'PENDING')

    def test_verify_webhook_signature_valid(self):
        secret='s'
        data_id='123'
        req='r1'
        ts='1700000000'
        import hmac, hashlib
        manifest=f"id:{data_id};request-id:{req};ts:{ts};"
        v1=hmac.new(secret.encode(),manifest.encode(),hashlib.sha256).hexdigest()
        ok = verify_webhook_signature(x_signature=f'ts={ts},v1={v1}', x_request_id=req, data_id=data_id, secret=secret, now_ms=1700000000*1000)
        self.assertTrue(ok)

    def test_verify_webhook_signature_invalid(self):
        ok = verify_webhook_signature(x_signature='ts=1,v1=bad', x_request_id='r', data_id='1', secret='s', now_ms=1000)
        self.assertFalse(ok)


@override_settings(SECURE_SSL_REDIRECT=False)
class PaymentFlowTests(PaymentsBase):
    def test_create_payment_sandbox_success_pix(self):
        with patch('apps.payments.gateways.mp_create_payment') as mp:
            mp.return_value = {'id': '999', 'status': 'pending', 'status_detail': 'pending_waiting_transfer', 'point_of_interaction': {'transaction_data': {'qr_code': 'qr', 'qr_code_base64': 'b64', 'ticket_url': 'http://t'}}}
            res = self.client.post(f'/api/v1/checkout/orders/{self.order.id}/payments', data=json.dumps({'method':'PIX','idempotencyKey':'idem-12345678','payerEmail':'a@b.com'}), content_type='application/json', HTTP_SEC_FETCH_SITE='same-origin')
        self.assertEqual(res.status_code, 201)
        body = res.json()
        self.assertTrue(body['success'])
        self.assertEqual(body['data']['payment']['status'], 'PENDING')
        self.assertEqual(body['data']['payment']['qrCode'], 'qr')
        p = Payment.objects.get(idempotency_key='idem-12345678')
        self.assertEqual(p.external_id, '999')
        inv = Inventory.objects.get(variant=self.variant)
        self.assertEqual(inv.quantity_reserved, 1)
        self.assertTrue(InventoryMovement.objects.filter(type='RESERVE', order=self.order).exists())

    def test_create_payment_provider_failure_returns_502_and_keeps_reservation(self):
        with patch('apps.payments.gateways.mp_create_payment', side_effect=Exception('timeout')):
            res = self.client.post(f'/api/v1/checkout/orders/{self.order.id}/payments', data=json.dumps({'method':'PIX','idempotencyKey':'idem-fail-12345','payerEmail':'a@b.com'}), content_type='application/json', HTTP_SEC_FETCH_SITE='same-origin')
        self.assertEqual(res.status_code, 502)
        body = res.json()
        self.assertEqual(body['error']['code'], 'PAYMENT_PROVIDER_ERROR')
        p = Payment.objects.get(idempotency_key='idem-fail-12345')
        self.assertEqual(p.status, 'PENDING')
        self.assertIsNone(p.external_id)
        inv = Inventory.objects.get(variant=self.variant)
        self.assertEqual(inv.quantity_reserved, 1)

    def test_webhook_invalid_signature(self):
        res = self.client.post('/api/v1/payments/webhooks/mercadopago?data.id=123', data='{}', content_type='application/json')
        self.assertEqual(res.status_code, 401)

    def test_webhook_valid_approved_updates_order_and_payment(self):
        now = timezone.now()
        p = Payment.objects.create(order=self.order, provider='MERCADOPAGO', method='PIX', status='PENDING', amount_cents=1000, external_id='123', idempotency_key='idem-web-1', generated_at=now, expires_at=now+timedelta(minutes=10), metadata={}, created_at=now, updated_at=now)
        # reserve stock manually
        self.inv.quantity_reserved = 1; self.inv.save()
        InventoryMovement.objects.create(variant=self.variant, order=self.order, payment=p, type='RESERVE', quantity=1, reason='r', idempotency_key='reserve:x', created_at=now)
        secret='whsec'
        headers = self._sig_headers(secret, '123')
        with patch.dict(os.environ, {'MERCADO_PAGO_WEBHOOK_SECRET': secret}):
            with patch('apps.payments.gateways.mp_get_payment') as gp:
                gp.return_value = {'id':123,'status':'approved','status_detail':'accredited','external_reference':str(self.order.id),'transaction_amount':10.0,'currency_id':'BRL'}
                res = self.client.post('/api/v1/payments/webhooks/mercadopago?data.id=123', data=json.dumps({'data':{'id':'123'}}), content_type='application/json', **headers)
        self.assertEqual(res.status_code, 200)
        p.refresh_from_db(); self.order.refresh_from_db()
        self.assertEqual(p.status, 'PAID')
        self.assertEqual(self.order.payment_status, 'PAID')
        self.assertEqual(self.order.status, 'PAID')

    def test_webhook_duplicate_is_idempotent(self):
        now = timezone.now()
        p = Payment.objects.create(order=self.order, provider='MERCADOPAGO', method='PIX', status='PAID', amount_cents=1000, external_id='123', idempotency_key='idem-web-dup', generated_at=now, expires_at=now+timedelta(minutes=10), paid_at=now, metadata={}, created_at=now, updated_at=now)
        secret='whsec'
        headers = self._sig_headers(secret, '123')
        with patch.dict(os.environ, {'MERCADO_PAGO_WEBHOOK_SECRET': secret}):
            with patch('apps.payments.gateways.mp_get_payment') as gp:
                gp.return_value = {'id':123,'status':'approved','external_reference':str(self.order.id),'transaction_amount':10.0,'currency_id':'BRL'}
                res = self.client.post('/api/v1/payments/webhooks/mercadopago?data.id=123', data='{}', content_type='application/json', **headers)
        self.assertEqual(res.status_code, 200)
        self.assertTrue(res.json()['data']['idempotent'])

    def test_webhook_rejected_releases_stock(self):
        now = timezone.now()
        p = Payment.objects.create(order=self.order, provider='MERCADOPAGO', method='PIX', status='PENDING', amount_cents=1000, external_id='124', idempotency_key='idem-web-rej', generated_at=now, expires_at=now+timedelta(minutes=10), metadata={}, created_at=now, updated_at=now)
        self.inv.quantity_reserved = 1; self.inv.save()
        InventoryMovement.objects.create(variant=self.variant, order=self.order, payment=p, type='RESERVE', quantity=1, reason='r', idempotency_key='reserve:x2', created_at=now)
        secret='whsec'
        headers = self._sig_headers(secret, '124')
        with patch.dict(os.environ, {'MERCADO_PAGO_WEBHOOK_SECRET': secret}):
            with patch('apps.payments.gateways.mp_get_payment') as gp:
                gp.return_value = {'id':124,'status':'rejected','external_reference':str(self.order.id),'transaction_amount':10.0,'currency_id':'BRL'}
                res = self.client.post('/api/v1/payments/webhooks/mercadopago?data.id=124', data='{}', content_type='application/json', **headers)
        self.assertEqual(res.status_code, 200)
        p.refresh_from_db(); self.order.refresh_from_db(); self.inv.refresh_from_db()
        self.assertEqual(p.status, 'FAILED')
        self.assertEqual(self.order.payment_status, 'FAILED')
        self.assertEqual(self.inv.quantity_reserved, 0)
        self.assertTrue(InventoryMovement.objects.filter(type='RELEASE', payment=p).exists())

    def test_expire_payment_releases_stock_once(self):
        now = timezone.now()
        p = Payment.objects.create(order=self.order, provider='MERCADOPAGO', method='PIX', status='PENDING', amount_cents=1000, external_id=None, idempotency_key='idem-exp', generated_at=now-timedelta(minutes=20), expires_at=now-timedelta(minutes=10), metadata={}, created_at=now-timedelta(minutes=20), updated_at=now-timedelta(minutes=20))
        self.inv.quantity_reserved = 1; self.inv.save()
        InventoryMovement.objects.create(variant=self.variant, order=self.order, payment=p, type='RESERVE', quantity=1, reason='r', idempotency_key='reserve:exp', created_at=now)
        # status endpoint triggers lazy expire
        res = self.client.get(f'/api/v1/checkout/payments/{p.id}/status')
        self.assertEqual(res.status_code, 200)
        p.refresh_from_db(); self.inv.refresh_from_db(); self.order.refresh_from_db()
        self.assertEqual(p.status, 'EXPIRED')
        self.assertEqual(self.inv.quantity_reserved, 0)
        self.assertEqual(self.order.payment_status, 'EXPIRED')
        # run again - should not double release
        res2 = self.client.get(f'/api/v1/checkout/payments/{p.id}/status')
        self.assertEqual(res2.status_code, 200)
        self.inv.refresh_from_db()
        self.assertEqual(self.inv.quantity_reserved, 0)
        self.assertEqual(InventoryMovement.objects.filter(type='RELEASE', payment=p).count(), 1)

    def test_webhook_pending_does_not_mark_paid(self):
        now = timezone.now()
        p = Payment.objects.create(order=self.order, provider='MERCADOPAGO', method='PIX', status='PENDING', amount_cents=1000, external_id='125', idempotency_key='idem-web-pend', generated_at=now, expires_at=now+timedelta(minutes=10), metadata={}, created_at=now, updated_at=now)
        secret='whsec'
        headers = self._sig_headers(secret, '125')
        with patch.dict(os.environ, {'MERCADO_PAGO_WEBHOOK_SECRET': secret}):
            with patch('apps.payments.gateways.mp_get_payment') as gp:
                gp.return_value = {'id':125,'status':'pending','external_reference':str(self.order.id),'transaction_amount':10.0,'currency_id':'BRL'}
                res = self.client.post('/api/v1/payments/webhooks/mercadopago?data.id=125', data='{}', content_type='application/json', **headers)
        self.assertEqual(res.status_code, 200)
        p.refresh_from_db(); self.order.refresh_from_db()
        self.assertEqual(p.status, 'PENDING')
        self.assertEqual(self.order.payment_status, 'PENDING')

    def test_release_reservation_is_idempotent(self):
        from apps.payments.views import release_reservation
        now = timezone.now()
        p = Payment.objects.create(order=self.order, provider='MERCADOPAGO', method='PIX', status='PENDING', amount_cents=1000, external_id=None, idempotency_key='idem-rel', generated_at=now, expires_at=now+timedelta(minutes=10), metadata={}, created_at=now, updated_at=now)
        self.inv.quantity_reserved = 1; self.inv.save()
        InventoryMovement.objects.create(variant=self.variant, order=self.order, payment=p, type='RESERVE', quantity=1, reason='r', idempotency_key='reserve:rel', created_at=now)
        r1 = release_reservation(str(self.order.id), str(p.id), f"release:{p.id}:admin_cancel")
        self.inv.refresh_from_db()
        self.assertEqual(self.inv.quantity_reserved, 0)
        self.assertTrue(r1['released'])
        r2 = release_reservation(str(self.order.id), str(p.id), f"release:{p.id}:admin_cancel")
        self.inv.refresh_from_db()
        self.assertEqual(self.inv.quantity_reserved, 0)
        self.assertTrue(r2['alreadyReleased'])
        self.assertEqual(InventoryMovement.objects.filter(type='RELEASE', payment=p).count(), 1)

    def test_admin_cancel_releases_reservation_and_blocks_paid(self):
        # create admin user and login
        from apps.accounts.models import AdminUser
        from apps.accounts.security import hash_password
        now = timezone.now()
        admin = AdminUser.objects.create(name='Admin', email='admin@test.com', password_hash=hash_password('Senha12345678'), role='ADMIN', is_active=True, created_at=now, updated_at=now)
        # login
        res_login = self.client.post('/api/v1/admin/auth/login', data=json.dumps({'email':'admin@test.com','password':'Senha12345678'}), content_type='application/json', HTTP_SEC_FETCH_SITE='same-origin')
        self.assertEqual(res_login.status_code, 200)
        # create pending payment with reservation
        p = Payment.objects.create(order=self.order, provider='MERCADOPAGO', method='PIX', status='PENDING', amount_cents=1000, external_id=None, idempotency_key='idem-cancel', generated_at=now, expires_at=now+timedelta(minutes=10), metadata={}, created_at=now, updated_at=now)
        self.inv.quantity_reserved = 1; self.inv.save()
        InventoryMovement.objects.create(variant=self.variant, order=self.order, payment=p, type='RESERVE', quantity=1, reason='r', idempotency_key='reserve:cancel', created_at=now)
        # cancel
        res = self.client.patch(f'/api/v1/admin/orders/{self.order.id}/status', data=json.dumps({'status':'CANCELED'}), content_type='application/json', HTTP_SEC_FETCH_SITE='same-origin')
        self.assertEqual(res.status_code, 200)
        self.order.refresh_from_db(); self.inv.refresh_from_db()
        self.assertEqual(self.order.status, 'CANCELED')
        self.assertEqual(self.inv.quantity_reserved, 0)
        # cannot cancel again (already canceled, transition invalid)
        res2 = self.client.patch(f'/api/v1/admin/orders/{self.order.id}/status', data=json.dumps({'status':'CANCELED'}), content_type='application/json', HTTP_SEC_FETCH_SITE='same-origin')
        self.assertEqual(res2.status_code, 409)

    def test_admin_cancel_blocked_for_paid_payment(self):
        from apps.accounts.models import AdminUser
        from apps.accounts.security import hash_password
        now = timezone.now()
        AdminUser.objects.create(name='Admin', email='admin2@test.com', password_hash=hash_password('Senha12345678'), role='ADMIN', is_active=True, created_at=now, updated_at=now)
        self.client.post('/api/v1/admin/auth/login', data=json.dumps({'email':'admin2@test.com','password':'Senha12345678'}), content_type='application/json', HTTP_SEC_FETCH_SITE='same-origin')
        Payment.objects.create(order=self.order, provider='MERCADOPAGO', method='PIX', status='PAID', amount_cents=1000, external_id='x', idempotency_key='idem-paid', generated_at=now, expires_at=now+timedelta(minutes=10), paid_at=now, metadata={}, created_at=now, updated_at=now)
        self.order.payment_status='PAID'; self.order.status='PAID'; self.order.save()
        res = self.client.patch(f'/api/v1/admin/orders/{self.order.id}/status', data=json.dumps({'status':'CANCELED'}), content_type='application/json', HTTP_SEC_FETCH_SITE='same-origin')
        self.assertEqual(res.status_code, 409)
        body=res.json()
        self.assertEqual(body['error']['code'], 'PAID_ORDER_CANCEL_BLOCKED')

    def test_late_approval_after_expiry_sets_review(self):
        now = timezone.now()
        p = Payment.objects.create(order=self.order, provider='MERCADOPAGO', method='PIX', status='EXPIRED', amount_cents=1000, external_id='late1', idempotency_key='idem-late', generated_at=now-timedelta(minutes=20), expires_at=now-timedelta(minutes=10), metadata={}, created_at=now-timedelta(minutes=20), updated_at=now-timedelta(minutes=20))
        secret='whsec'
        headers = self._sig_headers(secret, 'late1')
        with patch.dict(os.environ, {'MERCADO_PAGO_WEBHOOK_SECRET': secret}):
            with patch('apps.payments.gateways.mp_get_payment') as gp:
                gp.return_value = {'id':'late1','status':'approved','external_reference':str(self.order.id),'transaction_amount':10.0,'currency_id':'BRL','date_approved':(now-timedelta(minutes=5)).isoformat()}
                res = self.client.post('/api/v1/payments/webhooks/mercadopago?data.id=late1', data='{}', content_type='application/json', **headers)
        self.assertEqual(res.status_code, 200)
        p.refresh_from_db(); self.order.refresh_from_db()
        self.assertEqual(p.status, 'PAID')
        self.assertEqual(self.order.payment_status, 'PAID')
        self.assertEqual(self.order.status, 'PAYMENT_REVIEW')

    def test_two_payment_attempts_cannot_overreserve_same_stock(self):
        # Simula disputa sequencial (SQLite não prova concorrência real multi-processo).
        self.inv.quantity_on_hand = 1
        self.inv.quantity_reserved = 0
        self.inv.save()
        with patch('apps.payments.gateways.mp_create_payment') as mp:
            mp.return_value = {'id': 'p1', 'status': 'pending', 'status_detail': 'pending', 'point_of_interaction': {'transaction_data': {'qr_code': 'qr'}}}
            res1 = self.client.post(f'/api/v1/checkout/orders/{self.order.id}/payments', data=json.dumps({'method':'PIX','idempotencyKey':'idem-race-1','payerEmail':'a@b.com'}), content_type='application/json', HTTP_SEC_FETCH_SITE='same-origin')
        self.assertEqual(res1.status_code, 201)
        # second order trying same stock
        now=timezone.now()
        order2 = Order.objects.create(code='MYL-2', status='PENDING', channel='WEB', currency='BRL', subtotal_cents=1000, discount_cents=0, shipping_cents=0, total_cents=1000, payment_method='PIX', payment_status='PENDING', idempotency_key='order-idem-2', shipping_recipient_name='Ana', shipping_phone='11999999999', shipping_cep='01001000', shipping_street='Rua', shipping_number='1', shipping_district='Centro', shipping_city='SP', shipping_state='SP', shipping_country='BR', created_at=now, updated_at=now)
        OrderItem.objects.create(order=order2, product=self.product, variant=self.variant, product_name_snapshot='Produto', size_snapshot='M', unit_price_cents=1000, quantity=1, line_total_cents=1000, created_at=now, updated_at=now)
        with patch('apps.payments.gateways.mp_create_payment') as mp:
            mp.return_value = {'id': 'p2', 'status': 'pending', 'status_detail': 'pending', 'point_of_interaction': {'transaction_data': {'qr_code': 'qr'}}}
            res2 = self.client.post(f'/api/v1/checkout/orders/{order2.id}/payments', data=json.dumps({'method':'PIX','idempotencyKey':'idem-race-2','payerEmail':'a@b.com'}), content_type='application/json', HTTP_SEC_FETCH_SITE='same-origin')
        self.assertEqual(res2.status_code, 409)
        self.assertEqual(res2.json()['error']['code'], 'OUT_OF_STOCK')
        self.inv.refresh_from_db()
        self.assertEqual(self.inv.quantity_reserved, 1)


@override_settings(SECURE_SSL_REDIRECT=False)
class MercadoPagoAuditFixTests(PaymentsBase):
    """Correções da auditoria do Mercado Pago (dez/2026)."""

    def _post_webhook(self, data_id, mp_payload, query='', secret='whsec'):
        headers = self._sig_headers(secret, data_id)
        with patch.dict(os.environ, {'MERCADO_PAGO_WEBHOOK_SECRET': secret}):
            with patch('apps.payments.gateways.mp_get_payment') as gp:
                gp.return_value = mp_payload
                res = self.client.post(f'/api/v1/payments/webhooks/mercadopago?data.id={data_id}{query}', data='{}', content_type='application/json', **headers)
                return res, gp

    def test_non_payment_topic_is_acknowledged_without_provider_call(self):
        res, gp = self._post_webhook('999', {}, query='&type=merchant_order')
        self.assertEqual(res.status_code, 200)
        self.assertTrue(res.json()['data']['ignored'])
        gp.assert_not_called()

    def test_refund_of_paid_pix_marks_payment_refunded_and_order_for_review(self):
        now = timezone.now()
        p = Payment.objects.create(order=self.order, provider='MERCADOPAGO', method='PIX', status='PAID', amount_cents=1000, external_id='321', idempotency_key='idem-refund', generated_at=now, expires_at=now+timedelta(minutes=10), paid_at=now, metadata={}, created_at=now, updated_at=now)
        Order.objects.filter(id=self.order.id).update(status='PAID', payment_status='PAID')
        self.inv.quantity_reserved = 1; self.inv.save()
        InventoryMovement.objects.create(variant=self.variant, order=self.order, payment=p, type='RESERVE', quantity=1, reason='r', idempotency_key='reserve:refund', created_at=now)
        res, _ = self._post_webhook('321', {'id': 321, 'status': 'refunded', 'external_reference': str(self.order.id), 'transaction_amount': 10.0, 'currency_id': 'BRL'})
        self.assertEqual(res.status_code, 200)
        p.refresh_from_db(); self.order.refresh_from_db(); self.inv.refresh_from_db()
        self.assertEqual(p.status, 'REFUNDED')
        self.assertEqual(self.order.payment_status, 'REFUNDED')
        self.assertEqual(self.order.status, 'PAYMENT_REVIEW')
        self.assertEqual(self.inv.quantity_reserved, 0)

    def test_refund_after_shipping_keeps_stock_untouched(self):
        now = timezone.now()
        p = Payment.objects.create(order=self.order, provider='MERCADOPAGO', method='PIX', status='PAID', amount_cents=1000, external_id='322', idempotency_key='idem-refund-2', generated_at=now, expires_at=now+timedelta(minutes=10), paid_at=now, metadata={}, created_at=now, updated_at=now)
        Order.objects.filter(id=self.order.id).update(status='SHIPPED', payment_status='PAID')
        self.inv.quantity_reserved = 1; self.inv.save()
        res, _ = self._post_webhook('322', {'id': 322, 'status': 'charged_back', 'external_reference': str(self.order.id), 'transaction_amount': 10.0, 'currency_id': 'BRL'})
        self.assertEqual(res.status_code, 200)
        p.refresh_from_db(); self.inv.refresh_from_db()
        self.assertEqual(p.status, 'REFUNDED')
        self.assertEqual(self.inv.quantity_reserved, 1)

    def test_checkout_config_accepts_both_public_key_names_and_hides_secrets(self):
        with patch.dict(os.environ, {'MERCADO_PAGO_PUBLIC_KEY': 'TEST-pub-key', 'MP_PUBLIC_KEY': '', 'MP_ENVIRONMENT': 'sandbox', 'MERCADO_PAGO_ACCESS_TOKEN': 'TEST-secret-token'}):
            data = self.client.get('/api/v1/checkout/config').json()['data']
        self.assertEqual(data['publicKey'], 'TEST-pub-key')
        self.assertTrue(data['enabled'])
        self.assertEqual(data['methods'], ['PIX'])
        self.assertNotIn('TEST-secret-token', json.dumps(data))


@override_settings(SECURE_SSL_REDIRECT=False)
class StockConsumptionOnApprovalTests(PaymentsBase):
    """Aprovação do PIX transforma a reserva em saída (baixa definitiva, uma única vez)."""

    def _pending_payment_with_reservation(self, external_id, qty=1):
        now = timezone.now()
        p = Payment.objects.create(order=self.order, provider='MERCADOPAGO', method='PIX', status='PENDING', amount_cents=1000, external_id=external_id, idempotency_key=f'idem-{external_id}', generated_at=now, expires_at=now + timedelta(minutes=10), metadata={}, created_at=now, updated_at=now)
        self.inv.quantity_reserved = qty; self.inv.save()
        InventoryMovement.objects.create(variant=self.variant, order=self.order, payment=None, type='RESERVE', quantity=qty, reason='r', idempotency_key=f'reserve:{external_id}', created_at=now)
        return p

    def _webhook(self, data_id, status, secret='whsec'):
        headers = self._sig_headers(secret, data_id)
        with patch.dict(os.environ, {'MERCADO_PAGO_WEBHOOK_SECRET': secret}):
            with patch('apps.payments.gateways.mp_get_payment') as gp:
                gp.return_value = {'id': int(data_id), 'status': status, 'external_reference': str(self.order.id), 'transaction_amount': 10.0, 'currency_id': 'BRL'}
                return self.client.post(f'/api/v1/payments/webhooks/mercadopago?data.id={data_id}', data='{}', content_type='application/json', **headers)

    def test_approval_turns_reservation_into_sale_once(self):
        p = self._pending_payment_with_reservation('501')
        self.assertEqual(self._webhook('501', 'approved').status_code, 200)
        self.assertEqual(self._webhook('501', 'approved').status_code, 200)  # reenvio do Mercado Pago
        self.inv.refresh_from_db(); self.order.refresh_from_db()
        self.assertEqual((self.inv.quantity_on_hand, self.inv.quantity_reserved), (9, 0))
        outs = InventoryMovement.objects.filter(type='OUT', payment=p)
        self.assertEqual(outs.count(), 1)
        self.assertEqual(outs.first().order_id, self.order.id)
        self.assertEqual(self.order.status, 'PAID')

    def test_consume_reservation_is_idempotent_when_called_directly(self):
        from apps.payments.views import consume_reservation
        p = self._pending_payment_with_reservation('502')
        self.assertEqual(consume_reservation(self.order.id, p.id)['consumed'], 1)
        self.assertEqual(consume_reservation(self.order.id, p.id), {'consumed': 0, 'alreadyConsumed': 1})
        self.inv.refresh_from_db()
        self.assertEqual((self.inv.quantity_on_hand, self.inv.quantity_reserved), (9, 0))

    def test_items_of_same_size_are_summed(self):
        from apps.payments.views import consume_reservation
        now = timezone.now()
        OrderItem.objects.create(order=self.order, product=self.product, variant=self.variant, product_name_snapshot='Produto', size_snapshot='M', unit_price_cents=1000, quantity=2, line_total_cents=2000, created_at=now, updated_at=now)
        p = self._pending_payment_with_reservation('503', qty=3)
        consume_reservation(self.order.id, p.id)
        self.inv.refresh_from_db()
        self.assertEqual((self.inv.quantity_on_hand, self.inv.quantity_reserved), (7, 0))
        self.assertEqual(InventoryMovement.objects.get(type='OUT', payment=p).quantity, 3)

    def test_inconsistent_reservation_keeps_payment_and_flags_order(self):
        p = self._pending_payment_with_reservation('504')
        self.inv.quantity_reserved = 0; self.inv.save()  # reserva sumiu (ajuste manual, por exemplo)
        self.assertEqual(self._webhook('504', 'approved').status_code, 200)
        p.refresh_from_db(); self.order.refresh_from_db(); self.inv.refresh_from_db()
        self.assertEqual(p.status, 'PAID')
        self.assertEqual(self.order.payment_status, 'PAID')
        self.assertEqual(self.order.status, 'PAYMENT_REVIEW')
        self.assertEqual(self.inv.quantity_on_hand, 10)
        self.assertFalse(InventoryMovement.objects.filter(type='OUT', payment=p).exists())

    def test_late_approval_after_release_does_not_consume(self):
        from apps.payments.views import expire_payment_by_id
        p = self._pending_payment_with_reservation('505')
        Payment.objects.filter(id=p.id).update(expires_at=timezone.now() - timedelta(minutes=1))
        expire_payment_by_id(p.id)
        self.assertEqual(self._webhook('505', 'approved').status_code, 200)
        self.inv.refresh_from_db(); self.order.refresh_from_db()
        self.assertEqual((self.inv.quantity_on_hand, self.inv.quantity_reserved), (10, 0))
        self.assertEqual(self.order.status, 'PAYMENT_REVIEW')
        self.assertFalse(InventoryMovement.objects.filter(type='OUT', payment=p).exists())

    def test_refund_after_sale_does_not_return_stock_automatically(self):
        p = self._pending_payment_with_reservation('506')
        self._webhook('506', 'approved')
        self.assertEqual(self._webhook('506', 'refunded').status_code, 200)
        p.refresh_from_db(); self.order.refresh_from_db(); self.inv.refresh_from_db()
        self.assertEqual(p.status, 'REFUNDED')
        self.assertEqual(self.order.status, 'PAYMENT_REVIEW')
        self.assertEqual((self.inv.quantity_on_hand, self.inv.quantity_reserved), (9, 0))
        self.assertIn('entrada manual', self.order.admin_note)


@override_settings(SECURE_SSL_REDIRECT=False)
class ConsumePaidReservationsCommandTests(PaymentsBase):
    def _old_paid_order(self, external_id):
        now = timezone.now()
        p = Payment.objects.create(order=self.order, provider='MERCADOPAGO', method='PIX', status='PAID', amount_cents=1000, external_id=external_id, idempotency_key=f'idem-old-{external_id}', generated_at=now, expires_at=now + timedelta(minutes=10), paid_at=now, metadata={}, created_at=now, updated_at=now)
        Order.objects.filter(id=self.order.id).update(status='PAID', payment_status='PAID')
        self.inv.quantity_reserved = 1; self.inv.save()
        InventoryMovement.objects.create(variant=self.variant, order=self.order, payment=None, type='RESERVE', quantity=1, reason='r', idempotency_key=f'reserve:old:{external_id}', created_at=now)
        return p

    def _run(self, *args):
        from io import StringIO
        from django.core.management import call_command
        out = StringIO()
        call_command('consume_paid_reservations', *args, stdout=out, stderr=out)
        return out.getvalue()

    def test_default_run_only_lists(self):
        self._old_paid_order('701')
        out = self._run()
        self.assertIn(str(self.order.id), out)
        self.inv.refresh_from_db()
        self.assertEqual((self.inv.quantity_on_hand, self.inv.quantity_reserved), (10, 1))

    def test_apply_requires_explicit_orders(self):
        from django.core.management.base import CommandError
        self._old_paid_order('702')
        with self.assertRaises(CommandError):
            self._run('--apply')
        self.inv.refresh_from_db()
        self.assertEqual(self.inv.quantity_on_hand, 10)

    def test_apply_consumes_named_order_once(self):
        self._old_paid_order('703')
        self._run('--apply', '--order', str(self.order.id))
        self.inv.refresh_from_db()
        self.assertEqual((self.inv.quantity_on_hand, self.inv.quantity_reserved), (9, 0))
        self.assertIn('Nenhum pedido', self._run())
