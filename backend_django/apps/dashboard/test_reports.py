"""Relatórios do painel: números do período, comparação, permissões e planilha."""
from datetime import datetime, time, timedelta
from io import StringIO

from django.conf import settings
from django.core.management import call_command
from django.test import Client, TestCase, override_settings
from django.utils import timezone

from apps.accounts.models import AdminUser
from apps.accounts.security import create_admin_session_token, hash_password
from apps.catalog.models import Product
from apps.orders.models import Coupon, CouponRedemption, Order, OrderItem


def _at(day, hour=12):
    return timezone.make_aware(datetime.combine(day, time(hour)), timezone.get_current_timezone())


@override_settings(SECURE_SSL_REDIRECT=False)
class ReportsTests(TestCase):
    def setUp(self):
        call_command('seed_catalog', '--stock', '5', stdout=StringIO())
        self.product = Product.objects.get(external_key='vestido-lua')
        self.today = timezone.localdate()
        self.clients = {}
        now = timezone.now()
        for role in ('ADMIN', 'MANAGER', 'OPERATOR'):
            admin = AdminUser.objects.create(email=f'{role.lower()}@test.com', name=role, role=role, password_hash=hash_password('x' * 12), is_active=True, created_at=now, updated_at=now)
            c = Client(HTTP_HOST='localhost')
            c.cookies[settings.ADMIN_SESSION_COOKIE] = create_admin_session_token(admin)
            self.clients[role] = c
        self.seq = 0

    def _order(self, day, total, *, paid=True, status='PAID', channel='WEB', qty=1, size='M', discount=0, name=None):
        self.seq += 1
        at = _at(day)
        o = Order.objects.create(
            code=f'T-{self.seq:04d}', status=status, channel=channel, subtotal_cents=total + discount - 1000,
            discount_cents=discount, shipping_cents=1000, total_cents=total, payment_method='PIX',
            payment_status='PAID' if paid else 'PENDING', created_at=at, updated_at=at)
        OrderItem.objects.create(order=o, product=self.product, product_name_snapshot=name or self.product.name,
                                 size_snapshot=size, unit_price_cents=total, quantity=qty, line_total_cents=total * qty,
                                 created_at=at, updated_at=at)
        return o

    def _get(self, role='MANAGER', **params):
        return self.clients[role].get('/api/v1/admin/dashboard/reports', params)

    def test_totals_comparison_and_breakdowns(self):
        d = self.today - timedelta(days=2)
        o1 = self._order(d, 20000, qty=2, size='M', discount=1000)
        self._order(d, 10000, channel='WHATSAPP', size='P')
        self._order(d, 5000, paid=False, status='PENDING')
        self._order(d, 7000, paid=False, status='CANCELED')
        self._order(self.today - timedelta(days=40), 15000)  # período anterior
        now = timezone.now()
        coupon = Coupon.objects.create(code='BEMVINDA10', kind='PERCENT', value=10, created_at=now, updated_at=now)
        CouponRedemption.objects.create(coupon=coupon, order=o1, code_snapshot='BEMVINDA10', discount_cents=1000, created_at=now)

        res = self._get()
        self.assertEqual(res.status_code, 200)
        self.assertEqual(res['Cache-Control'], 'no-store')
        data = res.json()['data']
        t = data['totals']
        self.assertEqual((t['ordersCreated'], t['paidOrders'], t['revenueCents']), (4, 2, 30000))
        self.assertEqual(t['avgTicketCents'], 15000)
        self.assertEqual(t['canceledOrders'], 1)
        self.assertEqual(t['conversionPct'], 50.0)
        self.assertEqual(t['itemsSold'], 3)
        self.assertEqual(t['discountCents'], 1000)
        self.assertEqual(data['previous']['revenueCents'], 15000)
        self.assertEqual(data['comparison']['revenueCents'], 100.0)
        self.assertEqual(len(data['byDay']), 30)
        self.assertEqual(sum(x['revenueCents'] for x in data['byDay']), 30000)
        self.assertEqual({c['label']: c['revenueCents'] for c in data['byChannel']}, {'Site': 20000, 'WhatsApp': 10000})
        self.assertEqual(data['topProducts'][0]['quantity'], 3)
        self.assertEqual({s['size']: s['quantity'] for s in data['bySize']}, {'M': 2, 'P': 1})
        self.assertEqual(data['coupons'], [{'code': 'BEMVINDA10', 'uses': 1, 'discountCents': 1000}])

    def test_custom_period_and_validation(self):
        d = self.today - timedelta(days=100)
        self._order(d, 9000)
        data = self._get(**{'from': d.isoformat(), 'to': d.isoformat()}).json()['data']
        self.assertEqual(data['totals']['revenueCents'], 9000)
        self.assertEqual(data['period']['days'], 1)
        self.assertEqual(self._get(**{'from': 'ontem'}).status_code, 400)
        self.assertEqual(self._get(**{'from': self.today.isoformat(), 'to': (self.today - timedelta(days=1)).isoformat()}).status_code, 400)
        self.assertEqual(self._get(**{'from': (self.today - timedelta(days=400)).isoformat()}).status_code, 400)
        future = self._get(**{'to': (self.today + timedelta(days=10)).isoformat()}).json()['data']
        self.assertEqual(future['period']['to'], self.today.isoformat())

    def test_permissions(self):
        self.assertEqual(self._get('OPERATOR').status_code, 403)
        self.assertEqual(self._get('ADMIN').status_code, 200)
        anon = Client(HTTP_HOST='localhost')
        self.assertEqual(anon.get('/api/v1/admin/dashboard/reports').status_code, 401)
        self.assertEqual(self.clients['OPERATOR'].get('/api/v1/admin/dashboard/reports/sales.csv').status_code, 403)

    def test_csv_export_only_paid_and_safe(self):
        d = self.today - timedelta(days=1)
        self._order(d, 12345, name='=HYPERLINK("x")')
        self._order(d, 5000, paid=False, status='PENDING')
        res = self.clients['MANAGER'].get('/api/v1/admin/dashboard/reports/sales.csv')
        self.assertEqual(res.status_code, 200)
        self.assertIn('attachment;', res['Content-Disposition'])
        body = res.content.decode('utf-8-sig')
        lines = [l for l in body.splitlines() if l]
        self.assertEqual(len(lines), 2)  # cabeçalho + 1 venda paga
        self.assertIn('123,45', lines[1])
        self.assertNotIn(';=HYPERLINK', lines[1])
