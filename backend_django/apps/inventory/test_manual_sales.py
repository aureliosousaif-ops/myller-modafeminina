"""Baixa do perfil MYLLER no financeiro: lançamento automático, auditoria e regularização."""
import json
from datetime import timedelta

from django.conf import settings
from django.test import Client, TestCase
from django.utils import timezone

from apps.accounts.models import AdminUser
from apps.accounts.security import create_admin_session_token, hash_password
from apps.catalog.models import Category, Product, ProductVariant, Size
from apps.inventory.models import Inventory, InventoryMovement, ManualSale
from apps.orders.models import Order, OrderItem

MOVES = '/api/v1/admin/inventory/movements'
AUDIT = '/api/v1/admin/inventory/sales-audit'
SAME = {'HTTP_SEC_FETCH_SITE': 'same-origin'}


def rows_paid(client, url):
    data = client.get(url).json()['data']
    return [i['amountCents'] for i in data['items']], data['pagination']['total'], data['received']


class ManualSalesTests(TestCase):
    def setUp(self):
        self.now = timezone.now()
        self.store = self._admin('MYLLER')
        self.other = self._admin('Outra Pessoa')
        cat = Category.objects.create(name='Vestidos', slug='vestidos', sort_order=0, is_active=True, created_at=self.now, updated_at=self.now)
        size = Size.objects.create(label='M', sort_order=1, created_at=self.now, updated_at=self.now)
        self.product = Product.objects.create(external_key='sol', name='Vestido Sol', slug='sol', category=cat, section='COLECAO', price_pix_cents=10000, cost_cents=4000, is_active=True, created_at=self.now, updated_at=self.now)
        self.variant = ProductVariant.objects.create(product=self.product, size=size, is_active=True, created_at=self.now, updated_at=self.now)
        Inventory.objects.create(variant=self.variant, quantity_on_hand=20, quantity_reserved=0, min_stock=0, created_at=self.now, updated_at=self.now)
        self.c = self._client(self.store)

    def _admin(self, name, role='ADMIN'):
        slug = name.lower().replace(' ', '')
        return AdminUser.objects.create(name=name, email=f'{slug}@teste.local', password_hash=hash_password('Senha12345678'), role=role, is_active=True, created_at=self.now, updated_at=self.now)

    def _client(self, admin):
        c = Client(HTTP_HOST='localhost')
        c.cookies[settings.ADMIN_SESSION_COOKIE] = create_admin_session_token(admin)
        return c

    def _old(self, admin, qty=1, days=10, mtype='OUT', **extra):
        return InventoryMovement.objects.create(variant=self.variant, type=mtype, quantity=qty, reason='Venda pelo WhatsApp', created_by_admin_user=admin, created_at=self.now - timedelta(days=days), **extra)

    def _move(self, client=None, **body):
        payload = {'variantId': str(self.variant.id), 'type': 'OUT', 'quantity': 1, **body}
        return (client or self.c).post(MOVES, data=json.dumps(payload), content_type='application/json', **SAME)

    def _apply(self, *movements, client=None, **extra):
        return (client or self.c).post(AUDIT, data=json.dumps({'movementIds': [str(m.id) for m in movements], **extra}), content_type='application/json', **SAME)

    def _order(self, **kw):
        order = Order.objects.create(code='P-1', status='PAID', channel='WEB', subtotal_cents=10000, discount_cents=1000, shipping_cents=500, total_cents=9500, payment_method='PIX', payment_status='PAID', created_at=self.now - timedelta(days=12), updated_at=self.now)
        OrderItem.objects.create(order=order, product=self.product, variant=self.variant, product_name_snapshot='Vestido Sol', size_snapshot='M', unit_price_cents=10000, quantity=1, line_total_cents=10000, created_at=self.now, updated_at=self.now)
        return order

    def _report(self):
        return self.c.get('/api/v1/admin/dashboard/reports').json()['data']

    def test_new_write_off_enters_revenue_and_profit_once(self):
        for _ in range(2):
            self.assertIn(self._move(quantity=2, idempotencyKey='mv-financeiro-1').status_code, (200, 201))
        sale = ManualSale.objects.get()
        self.assertEqual((sale.revenue_cents, sale.cost_cents, sale.origin), (20000, 8000, 'AUTO'))
        self.assertEqual(sale.sold_at, sale.movement.created_at)
        report = self._report()
        t = report['totals']
        self.assertEqual((t['revenueCents'], t['profitCents'], t['itemsSold'], t['paidOrders']), (20000, 12000, 2, 1))
        self.assertEqual(sum(d['revenueCents'] for d in report['byDay']), 20000)
        self.assertEqual(report['byChannel'][0]['label'], 'Baixa no painel')
        self.assertEqual(report['topProducts'][0]['quantity'], 2)
        overview = self.c.get('/api/v1/admin/dashboard/summary').json()['data']
        self.assertEqual((overview['paidRevenueCents'], overview['periodPaidRevenueCents'], overview['manualSoldItems']), (20000, 20000, 2))
        self.assertIn('Baixa no painel', self.c.get('/api/v1/admin/dashboard/reports/sales.csv').content.decode())

    def test_other_profiles_and_adjustments_do_not_enter(self):
        self._move(client=self._client(self.other))
        self._move(type='ADJUSTMENT_OUT', reason='Peça com defeito')
        self._move(type='IN')
        self.assertEqual(ManualSale.objects.count(), 0)

    def test_price_and_cost_are_frozen_on_the_sale(self):
        self._move()
        Product.objects.update(price_pix_cents=99900, cost_cents=50000)
        self.assertEqual(self._report()['totals']['profitCents'], 6000)

    def test_audit_is_read_only_and_regularization_is_idempotent(self):
        a, b = self._old(self.store, qty=2), self._old(self.store, days=5)
        foreign = self._old(self.other, qty=3)
        self._old(self.store, mtype='ADJUSTMENT_OUT')
        stock = Inventory.objects.values_list('quantity_on_hand', flat=True).get()
        history = list(InventoryMovement.objects.order_by('id').values())
        data = self.c.get(AUDIT).json()['data']['audit']
        self.assertEqual((data['totals']['pieces'], data['totals']['pendingPieces'], data['totals']['pendingRevenueCents']), (3, 3, 30000))
        self.assertEqual((data['ignored']['pieces'], data['ignored']['storeAdjustments']), (3, 1))
        self.assertEqual(ManualSale.objects.count(), 0)

        self.assertEqual(self._apply(a, foreign).status_code, 409)
        self.assertEqual(ManualSale.objects.count(), 0)

        first = self._apply(a, b).json()['data']
        self.assertEqual((first['result']['createdPieces'], first['result']['revenueCents'], first['result']['costCents'], first['result']['profitCents']), (3, 30000, 12000, 18000))
        again = self._apply(a, b).json()['data']
        self.assertEqual((again['result']['createdMovements'], again['result']['alreadyRecordedMovements']), (0, 2))
        self.assertEqual(again['audit']['totals']['revenueCents'], 30000)
        self.assertEqual(ManualSale.objects.get(movement=a).sold_at, a.created_at)
        self.assertEqual(list(InventoryMovement.objects.order_by('id').values()), history)
        self.assertEqual(Inventory.objects.values_list('quantity_on_hand', flat=True).get(), stock)

    def test_missing_cost_is_reported_and_completed_later(self):
        Product.objects.update(cost_cents=None)
        self._apply(self._old(self.store))
        t = self._report()['totals']
        self.assertEqual((t['revenueCents'], t['profitCents'], t['itemsWithoutCost']), (10000, 0, 1))
        res = self.c.patch(f'/api/v1/admin/products/{self.product.id}', data=json.dumps({'costCents': 3000}), content_type='application/json', **SAME)
        self.assertEqual(res.status_code, 200)
        self.assertEqual(self._report()['totals']['profitCents'], 7000)

    def test_write_off_that_may_belong_to_a_paid_order_waits_for_review(self):
        order = self._order()
        self._old(self.store)
        item = self.c.get(AUDIT).json()['data']['audit']['items'][0]
        self.assertEqual(item['status'], 'REVIEW')
        self.assertIn('P-1', item['note'])
        # Com a baixa automática do pedido registrada, a baixa manual é outra venda.
        self._old(None, order=order)
        self.assertEqual(self.c.get(AUDIT).json()['data']['audit']['items'][0]['status'], 'PENDING')

    def test_each_paid_write_off_counts_as_an_order_everywhere(self):
        self._order()  # pedido do site: R$ 95,00 pago, há 12 dias
        self._old(self.store, days=3)  # sem lançamento: não conta em lugar nenhum
        sales = [self._old(self.store, days=2), self._old(self.store, qty=2, days=1)]
        InventoryMovement.objects.filter(id=sales[0].id).update(reason='Venda pelo WhatsApp: rafaela')
        self._apply(*sales)

        summary = self.c.get('/api/v1/admin/dashboard/summary').json()['data']
        self.assertEqual([summary[k] for k in ('totalOrders', 'paidOrders', 'periodOrders', 'recentOrdersCount', 'manualSales', 'paidRevenueCents')], [3, 3, 3, 2, 2, 39500])
        self.assertEqual(sum(d['orders'] for d in summary['ordersByDay']), 3)

        report = self._report()
        t = report['totals']
        self.assertEqual([t[k] for k in ('ordersCreated', 'paidOrders', 'manualSales', 'revenueCents', 'avgTicketCents', 'conversionPct')], [3, 3, 2, 39500, 13167, 100.0])
        for key in ('orders', 'paidOrders'):
            self.assertEqual(sum(d[key] for d in report['byDay']), 3)
        self.assertEqual(sum(s['count'] for s in report['byStatus']), 3)
        self.assertEqual(sum(c['paidOrders'] for c in report['byChannel']), 3)

        def rows(url):
            data = self.c.get(url).json()['data']
            return [i['totalCents'] for i in data['items']], data['pagination']['total']
        self.assertEqual(rows('/api/v1/admin/orders'), ([20000, 10000, 9500], 3))
        self.assertEqual(rows('/api/v1/admin/dashboard/recent-orders'), ([20000, 10000, 9500], 3))
        self.assertEqual(rows('/api/v1/admin/orders?pageSize=2&page=1'), ([20000, 10000], 3))
        self.assertEqual(rows('/api/v1/admin/orders?pageSize=2&page=2'), ([9500], 3))
        self.assertEqual(rows('/api/v1/admin/orders?q=rafaela'), ([10000], 1))
        self.assertEqual(rows('/api/v1/admin/orders?status=DELIVERED&paymentStatus=PAID'), ([20000, 10000], 2))
        self.assertEqual(rows('/api/v1/admin/orders?status=CANCELED'), ([], 0))
        self.assertEqual(rows('/api/v1/admin/orders?paymentStatus=PENDING'), ([], 0))
        row = self.c.get('/api/v1/admin/orders?q=rafaela').json()['data']['items'][0]
        self.assertEqual((row['kind'], row['recipientName'], row['channel']), ('WRITE_OFF', 'rafaela', 'STORE'))

        payments = '/api/v1/admin/payments'
        self.assertEqual(rows_paid(self.c, payments), ([20000, 10000], 2, {'count': 2, 'amountCents': 30000, 'writeOffs': 2}))
        self.assertEqual(rows_paid(self.c, payments + '?status=PAID&method=STORE&q=rafaela'), ([10000], 1, {'count': 1, 'amountCents': 10000, 'writeOffs': 1}))
        for query in ('?status=PENDING', '?method=PIX', '?attention=1'):
            self.assertEqual(rows_paid(self.c, payments + query)[1], 0)

        self._apply(sales[1], action='dismiss')
        self.assertEqual(rows_paid(self.c, payments)[2]['amountCents'], 10000)
        self.assertEqual((self._report()['totals']['paidOrders'], rows('/api/v1/admin/orders')[1]), (2, 2))

    def test_not_a_sale_leaves_finance_and_can_be_restored(self):
        mv = self._old(self.store)
        self._apply(mv)
        self.assertEqual(self._report()['totals']['revenueCents'], 10000)
        data = self._apply(mv, action='dismiss').json()['data']['audit']
        self.assertEqual((data['items'][0]['status'], data['totals']['dismissedPieces'], data['totals']['pendingPieces']), ('DISMISSED', 1, 0))
        self.assertEqual(mv.dismissal.dismissed_by_id, self.store.id)
        self.assertEqual(self._report()['totals']['revenueCents'], 0)
        self.assertEqual(self._apply(mv).status_code, 409)  # marcada não entra por engano
        self.assertEqual(self._apply(mv, action='restore').json()['data']['audit']['items'][0]['status'], 'PENDING')
        self.assertEqual(self._apply(self._old(self.other), action='dismiss').status_code, 409)
        self.assertEqual(self._apply(mv, action='apagar').status_code, 400)
        self.assertTrue(InventoryMovement.objects.filter(id=mv.id).exists())

    def test_site_order_profit_uses_discount_and_ignores_shipping(self):
        self._order()
        t = self._report()['totals']
        self.assertEqual((t['revenueCents'], t['costCents'], t['profitCents']), (9500, 4000, 5000))

    def test_only_owner_role_audits_and_public_api_hides_cost(self):
        manager = self._client(self._admin('Gerente', role='MANAGER'))
        self.assertEqual(manager.get(AUDIT).status_code, 403)
        self.assertEqual(self._apply(self._old(self.store), client=manager).status_code, 403)
        self.assertEqual(Client(HTTP_HOST='localhost').get(AUDIT).status_code, 401)
        self.assertEqual(self.c.post(AUDIT, data=json.dumps({'movementIds': ['x']}), content_type='application/json', **SAME).status_code, 400)
        operator = self._client(self._admin('Operadora', role='OPERATOR'))
        self.assertNotIn('costCents', operator.get(f'/api/v1/admin/products/{self.product.id}').content.decode())
        public = Client(HTTP_HOST='localhost').get('/api/v1/public/catalog/products')
        self.assertEqual(public.status_code, 200)
        self.assertNotIn('cost', public.content.decode().lower())
