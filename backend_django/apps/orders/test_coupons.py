"""Checkout só com conta e cupons de desconto."""
import json
from datetime import timedelta
from io import StringIO

from django.conf import settings
from django.core.management import call_command
from django.test import Client, TestCase, override_settings
from django.utils import timezone

from apps.accounts.models import AdminUser
from apps.accounts.security import create_admin_session_token, hash_password
from apps.catalog.models import Product
from apps.customers.auth import create_customer_session
from apps.customers.models import Customer

from .models import Coupon, CouponRedemption, Order

SAME = {'HTTP_SEC_FETCH_SITE': 'same-origin'}
ADDRESS = {'cep': '01001000', 'street': 'Rua', 'number': '1', 'complement': '', 'district': 'Centro', 'city': 'Sao Paulo', 'state': 'SP'}


def _now():
    return timezone.now()


@override_settings(SECURE_SSL_REDIRECT=False)
class CouponCheckoutBase(TestCase):
    def setUp(self):
        from django.core.cache import cache
        cache.clear()
        call_command('seed_catalog', '--stock', '5', stdout=StringIO())
        self.product = Product.objects.get(external_key='vestido-lua')
        self.price = self.product.price_pix_cents
        self.ana = self._customer('ana@test.com', 'Ana Conta')
        self.client = self._client_for(self.ana)

    def _customer(self, email, name):
        now = _now()
        return Customer.objects.create(full_name=name, email=email, phone='11988887777', is_active=True, created_at=now, updated_at=now)

    def _client_for(self, customer):
        c = Client(HTTP_HOST='localhost')
        if customer is not None:
            _s, token = create_customer_session(customer)
            c.cookies[settings.CUSTOMER_SESSION_COOKIE] = token
        return c

    def _coupon(self, code='BEMVINDA10', kind='PERCENT', value=10, **kw):
        now = _now()
        return Coupon.objects.create(code=code, kind=kind, value=value, created_at=now, updated_at=now, **kw)

    def _items(self, qty=1):
        return [{'externalKey': 'vestido-lua', 'size': 'M', 'quantity': qty}]

    def _order(self, client=None, key='idem-coupon-0001', coupon=None, qty=1):
        payload = {
            'customer': {'fullName': 'Ana Entrega', 'email': 'outro@test.com', 'phone': '11999999999'},
            'shippingAddress': ADDRESS, 'items': self._items(qty), 'idempotencyKey': key,
        }
        if coupon is not None:
            payload['couponCode'] = coupon
        return (client or self.client).post('/api/v1/checkout/orders', data=json.dumps(payload), content_type='application/json', **SAME)

    def _preview(self, code, client=None, qty=1):
        body = {'code': code, 'items': self._items(qty)}
        return (client or self.client).post('/api/v1/checkout/coupon', data=json.dumps(body), content_type='application/json', **SAME)


class LoginRequiredCheckoutTests(CouponCheckoutBase):
    def test_anonymous_checkout_is_refused(self):
        res = self._order(client=self._client_for(None))
        self.assertEqual(res.status_code, 401)
        self.assertEqual(res.json()['error']['code'], 'LOGIN_REQUIRED')
        self.assertFalse(Order.objects.exists())

    def test_order_belongs_to_account_and_uses_account_email(self):
        res = self._order()
        self.assertEqual(res.status_code, 201, res.content)
        order = Order.objects.get()
        self.assertEqual(order.customer_id, self.ana.id)
        self.assertEqual(order.shipping_recipient_name, 'Ana Entrega')
        mine = self.client.get('/api/v1/store/me/orders')
        self.assertEqual(len(mine.json()['data']['items']), 1)

    def test_idempotency_key_of_other_customer_conflicts(self):
        self.assertEqual(self._order().status_code, 201)
        bia = self._client_for(self._customer('bia@test.com', 'Bia'))
        res = self._order(client=bia)
        self.assertEqual(res.status_code, 409)

    def test_anonymous_coupon_preview_is_refused(self):
        self._coupon()
        self.assertEqual(self._preview('BEMVINDA10', client=self._client_for(None)).status_code, 401)


class CouponRulesTests(CouponCheckoutBase):
    def test_preview_percent_discount(self):
        self._coupon()
        res = self._preview(' bemvinda10 ')
        self.assertEqual(res.status_code, 200, res.content)
        data = res.json()['data']
        self.assertEqual(data['code'], 'BEMVINDA10')
        self.assertEqual(data['subtotalCents'], self.price)
        self.assertEqual(data['discountCents'], self.price * 10 // 100)

    def test_order_with_coupon_records_discount_and_redemption(self):
        self._coupon(code='FIXO20', kind='FIXED', value=2000)
        res = self._order(coupon='fixo20')
        self.assertEqual(res.status_code, 201, res.content)
        order = Order.objects.get()
        self.assertEqual(order.discount_cents, 2000)
        self.assertEqual(res.json()['data']['order']['discountCents'], 2000)
        red = CouponRedemption.objects.get()
        self.assertEqual((red.order_id, red.customer_id, red.code_snapshot), (order.id, self.ana.id, 'FIXO20'))

    def test_invalid_coupon_blocks_order(self):
        res = self._order(coupon='NAOEXISTE')
        self.assertEqual(res.status_code, 400)
        self.assertEqual(res.json()['error']['code'], 'COUPON_INVALID')
        self.assertFalse(Order.objects.exists())

    def test_one_use_per_customer_and_cancel_frees_it(self):
        self._coupon()
        self.assertEqual(self._order(key='idem-a-00001', coupon='BEMVINDA10').status_code, 201)
        again = self._order(key='idem-a-00002', coupon='BEMVINDA10')
        self.assertEqual(again.json()['error']['code'], 'COUPON_ALREADY_USED')
        Order.objects.update(status='CANCELED')
        self.assertEqual(self._order(key='idem-a-00003', coupon='BEMVINDA10').status_code, 201)

    def test_total_use_limit(self):
        self._coupon(max_uses=1)
        self.assertEqual(self._order(key='idem-b-00001', coupon='BEMVINDA10').status_code, 201)
        bia = self._client_for(self._customer('bia@test.com', 'Bia'))
        res = self._order(client=bia, key='idem-b-00002', coupon='BEMVINDA10')
        self.assertEqual(res.json()['error']['code'], 'COUPON_EXHAUSTED')

    def test_dates_active_flag_and_minimum(self):
        now = _now()
        cases = [
            ('FUTURO', {'starts_at': now + timedelta(hours=1)}, 'COUPON_NOT_STARTED'),
            ('VENCIDO', {'ends_at': now - timedelta(minutes=1)}, 'COUPON_EXPIRED'),
            ('PARADO', {'is_active': False}, 'COUPON_INVALID'),
            ('MINIMO', {'min_subtotal_cents': self.price + 1}, 'COUPON_MIN_SUBTOTAL'),
        ]
        for code, kw, expected in cases:
            self._coupon(code=code, **kw)
            res = self._preview(code)
            self.assertEqual(res.status_code, 400, code)
            self.assertEqual(res.json()['error']['code'], expected, code)

    def test_fixed_discount_always_leaves_one_real(self):
        self._coupon(code='GIGANTE', kind='FIXED', value=self.price * 10)
        res = self._preview('GIGANTE')
        self.assertEqual(res.json()['data']['discountCents'], self.price - 100)

    def test_payment_options_subtract_discount(self):
        self._coupon(code='FIXO20', kind='FIXED', value=2000)
        self._order(coupon='FIXO20')
        order = Order.objects.get()
        order.status = 'PENDING'
        order.shipping_cents = 1500
        order.total_cents = order.subtotal_cents - order.discount_cents + 1500
        order.save()
        res = self.client.get(f'/api/v1/checkout/orders/{order.id}/payment-options')
        pix = res.json()['data']['options']['pix']
        self.assertEqual(pix['totalCents'], order.total_cents)
        from apps.payments.views import _recalculate_amount
        self.assertEqual(_recalculate_amount(order, 'PIX'), (order.total_cents, None))


@override_settings(SECURE_SSL_REDIRECT=False)
class CouponAdminTests(TestCase):
    def setUp(self):
        now = _now()
        self.admins = {
            role: AdminUser.objects.create(name=role.title(), email=f'{role.lower()}@teste.local', password_hash=hash_password('Senha12345678'), role=role, is_active=True, created_at=now, updated_at=now)
            for role in ('ADMIN', 'MANAGER', 'OPERATOR')
        }

    def _c(self, role):
        c = Client(HTTP_HOST='localhost')
        c.cookies[settings.ADMIN_SESSION_COOKIE] = create_admin_session_token(self.admins[role])
        return c

    def _create(self, client, **body):
        payload = {'code': 'natal15', 'kind': 'PERCENT', 'value': 15, **body}
        return client.post('/api/v1/admin/coupons', data=json.dumps(payload), content_type='application/json', **SAME)

    def test_manager_creates_lists_and_deactivates(self):
        c = self._c('MANAGER')
        res = self._create(c, maxUses=50, startsAt='2026-12-20T14:00')
        self.assertEqual(res.status_code, 201, res.content)
        coupon = res.json()['data']['coupon']
        self.assertEqual((coupon['code'], coupon['maxUses'], coupon['uses']), ('NATAL15', 50, 0))
        self.assertEqual(res['Cache-Control'], 'no-store')
        listed = c.get('/api/v1/admin/coupons').json()['data']['items']
        self.assertEqual([i['code'] for i in listed], ['NATAL15'])
        off = c.patch(f"/api/v1/admin/coupons/{coupon['id']}", data=json.dumps({'isActive': False}), content_type='application/json', **SAME)
        self.assertEqual(off.status_code, 200)
        self.assertFalse(Coupon.objects.get().is_active)

    def test_operator_cannot_see_or_create(self):
        c = self._c('OPERATOR')
        self.assertEqual(c.get('/api/v1/admin/coupons').status_code, 403)
        self.assertEqual(self._create(c).status_code, 403)
        self.assertFalse(Coupon.objects.exists())

    def test_validation(self):
        c = self._c('ADMIN')
        self.assertEqual(self._create(c, value=95).status_code, 400)
        self.assertEqual(self._create(c, code='a b').status_code, 400)
        self.assertEqual(self._create(c, startsAt='2026-12-20T14:00', endsAt='2026-12-20T13:00').status_code, 400)
        self.assertEqual(self._create(c).status_code, 201)
        self.assertEqual(self._create(c).status_code, 409)
        cid = Coupon.objects.get().id
        res = c.patch(f'/api/v1/admin/coupons/{cid}', data=json.dumps({'code': 'OUTRO'}), content_type='application/json', **SAME)
        self.assertEqual(res.status_code, 400)

    def test_untrusted_origin_is_refused(self):
        c = self._c('ADMIN')
        res = c.post('/api/v1/admin/coupons', data=json.dumps({'code': 'X123', 'kind': 'PERCENT', 'value': 5}), content_type='application/json', HTTP_SEC_FETCH_SITE='cross-site')
        self.assertEqual(res.status_code, 403)
        self.assertFalse(Coupon.objects.exists())


@override_settings(CHECKOUT_COUPON_RATE_LIMIT=3, CHECKOUT_ORDER_RATE_LIMIT=2)
class CheckoutRateLimitTests(CouponCheckoutBase):
    def test_coupon_preview_is_rate_limited_per_customer(self):
        codes = [self._preview('NAOEXISTE').status_code for _ in range(3)]
        self.assertNotIn(429, codes)
        r = self._preview('NAOEXISTE')
        self.assertEqual(r.status_code, 429)
        self.assertEqual(r.json()['error']['code'], 'TOO_MANY_REQUESTS')
        # Outra cliente não é afetada
        bia = self._client_for(self._customer('bia@test.com', 'Bia'))
        self.assertNotEqual(self._preview('NAOEXISTE', client=bia).status_code, 429)

    def test_order_creation_is_rate_limited(self):
        self._order(key='idem-rl-0001')
        self._order(key='idem-rl-0002')
        r = self._order(key='idem-rl-0003')
        self.assertEqual(r.status_code, 429)
        self.assertEqual(Order.objects.count(), 2)
