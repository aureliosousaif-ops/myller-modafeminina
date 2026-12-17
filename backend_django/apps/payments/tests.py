import json
import os
from datetime import timedelta
from unittest.mock import patch

from django.test import TestCase, Client, override_settings
from django.utils import timezone
from django.db import connection

from apps.catalog.models import Category, Product, Size, ProductVariant
from apps.inventory.models import Inventory, InventoryMovement
from apps.orders.models import Order, OrderItem
from apps.payments.models import Payment
from apps.payments.mercadopago import verify_webhook_signature, map_mp_status


def create_unmanaged_tables():
    # Local test DB only. Needed because models are managed=False.
    from apps.customers.models import Customer, Address
    from apps.accounts.models import AdminUser
    from django.db.backends.sqlite3.schema import DatabaseSchemaEditor
    models = [Category, Size, Product, ProductVariant, Customer, Address, AdminUser, Order, OrderItem, Payment, Inventory, InventoryMovement]
    existing = set(connection.introspection.table_names())
    orig_enter = DatabaseSchemaEditor.__enter__
    def _enter(self):
        self.connection.connection.execute('PRAGMA foreign_keys=OFF')
        return super(DatabaseSchemaEditor, self).__enter__()
    DatabaseSchemaEditor.__enter__ = _enter
    try:
        with connection.schema_editor(atomic=False) as schema_editor:
            for m in models:
                if m._meta.db_table not in existing:
                    schema_editor.create_model(m)
    finally:
        DatabaseSchemaEditor.__enter__ = orig_enter
        try:
            connection.connection.execute('PRAGMA foreign_keys=ON')
        except Exception:
            pass


class PaymentsBase(TestCase):
    @classmethod
    def setUpClass(cls):
        super().setUpClass()
        create_unmanaged_tables()

    def setUp(self):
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
        with patch('apps.payments.views.mp_create_payment') as mp:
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
        with patch('apps.payments.views.mp_create_payment', side_effect=Exception('timeout')):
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
            with patch('apps.payments.views.mp_get_payment') as gp:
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
            with patch('apps.payments.views.mp_get_payment') as gp:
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
            with patch('apps.payments.views.mp_get_payment') as gp:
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
            with patch('apps.payments.views.mp_get_payment') as gp:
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
            with patch('apps.payments.views.mp_get_payment') as gp:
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
        with patch('apps.payments.views.mp_create_payment') as mp:
            mp.return_value = {'id': 'p1', 'status': 'pending', 'status_detail': 'pending', 'point_of_interaction': {'transaction_data': {'qr_code': 'qr'}}}
            res1 = self.client.post(f'/api/v1/checkout/orders/{self.order.id}/payments', data=json.dumps({'method':'PIX','idempotencyKey':'idem-race-1','payerEmail':'a@b.com'}), content_type='application/json', HTTP_SEC_FETCH_SITE='same-origin')
        self.assertEqual(res1.status_code, 201)
        # second order trying same stock
        now=timezone.now()
        order2 = Order.objects.create(code='MYL-2', status='PENDING', channel='WEB', currency='BRL', subtotal_cents=1000, discount_cents=0, shipping_cents=0, total_cents=1000, payment_method='PIX', payment_status='PENDING', idempotency_key='order-idem-2', shipping_recipient_name='Ana', shipping_phone='11999999999', shipping_cep='01001000', shipping_street='Rua', shipping_number='1', shipping_district='Centro', shipping_city='SP', shipping_state='SP', shipping_country='BR', created_at=now, updated_at=now)
        OrderItem.objects.create(order=order2, product=self.product, variant=self.variant, product_name_snapshot='Produto', size_snapshot='M', unit_price_cents=1000, quantity=1, line_total_cents=1000, created_at=now, updated_at=now)
        with patch('apps.payments.views.mp_create_payment') as mp:
            mp.return_value = {'id': 'p2', 'status': 'pending', 'status_detail': 'pending', 'point_of_interaction': {'transaction_data': {'qr_code': 'qr'}}}
            res2 = self.client.post(f'/api/v1/checkout/orders/{order2.id}/payments', data=json.dumps({'method':'PIX','idempotencyKey':'idem-race-2','payerEmail':'a@b.com'}), content_type='application/json', HTTP_SEC_FETCH_SITE='same-origin')
        self.assertEqual(res2.status_code, 409)
        self.assertEqual(res2.json()['error']['code'], 'OUT_OF_STOCK')
        self.inv.refresh_from_db()
        self.assertEqual(self.inv.quantity_reserved, 1)
