"""Contratos usados pelo painel administrativo reformado (frontend/admin)."""
import json

from django.test import TestCase, Client
from django.utils import timezone

from apps.accounts.models import AdminUser
from apps.accounts.security import hash_password
from apps.accounts.views import _LOGIN_ATTEMPTS
from apps.catalog.models import Category, Product, Size, ProductVariant
from apps.inventory.models import Inventory, InventoryMovement
from apps.orders.models import Order, OrderItem

PWD = 'Senha12345678'
SAME = {'HTTP_SEC_FETCH_SITE': 'same-origin'}


class AdminPanelContractTests(TestCase):
    def setUp(self):
        _LOGIN_ATTEMPTS.clear()  # limite de logins seguidos
        now = timezone.now()
        self.now = now
        for role in ('ADMIN', 'MANAGER', 'OPERATOR'):
            AdminUser.objects.create(name=role.title(), email=f'{role.lower()}@myller.com', password_hash=hash_password(PWD), role=role, is_active=True, created_at=now, updated_at=now)
        self.cat = Category.objects.create(name='Vestidos', slug='vestidos', sort_order=0, is_active=True, created_at=now, updated_at=now)
        self.size_m = Size.objects.create(label='M', sort_order=1, created_at=now, updated_at=now)
        self.size_g = Size.objects.create(label='G', sort_order=2, created_at=now, updated_at=now)
        self.product = Product.objects.create(external_key='vestido-lua', name='Vestido Lua', slug='vestido-lua', category=self.cat, section='COLECAO', price_pix_cents=10000, price_normal_cents=12000, is_active=True, created_at=now, updated_at=now)
        self.v_m = ProductVariant.objects.create(product=self.product, size=self.size_m, is_active=True, created_at=now, updated_at=now)
        self.v_g = ProductVariant.objects.create(product=self.product, size=self.size_g, is_active=True, created_at=now, updated_at=now)
        Inventory.objects.create(variant=self.v_m, quantity_on_hand=7, quantity_reserved=2, min_stock=1, created_at=now, updated_at=now)
        Inventory.objects.create(variant=self.v_g, quantity_on_hand=1, quantity_reserved=0, min_stock=2, created_at=now, updated_at=now)
        InventoryMovement.objects.create(variant=self.v_g, type='IN', quantity=1, created_at=now)

    def client_for(self, role='ADMIN'):
        c = Client(HTTP_HOST='localhost')
        res = c.post('/api/v1/admin/auth/login', data=json.dumps({'email': f'{role.lower()}@myller.com', 'password': PWD}), content_type='application/json', **SAME)
        self.assertEqual(res.status_code, 200)
        return c

    def test_me_exposes_permissions_by_role(self):
        admin = self.client_for('ADMIN').get('/api/v1/admin/auth/me').json()['data']['admin']
        operator = self.client_for('OPERATOR').get('/api/v1/admin/auth/me').json()['data']['admin']
        self.assertIn('shipping:quote', admin['permissions'])
        self.assertIn('products:read', operator['permissions'])
        self.assertNotIn('products:create', operator['permissions'])
        self.assertNotIn('orders:update', operator['permissions'])

    def test_backend_enforces_rbac_regardless_of_frontend(self):
        c = self.client_for('OPERATOR')
        payload = {'name': 'X', 'categoryId': str(self.cat.id), 'pricePixCents': 100}
        self.assertEqual(c.post('/api/v1/admin/products', data=json.dumps(payload), content_type='application/json', **SAME).status_code, 403)
        self.assertEqual(c.patch(f'/api/v1/admin/products/{self.product.id}/toggle', **SAME).status_code, 403)
        self.assertEqual(c.post('/api/v1/admin/inventory/movements', data=json.dumps({'variantId': str(self.v_m.id), 'type': 'IN', 'quantity': 1}), content_type='application/json', **SAME).status_code, 403)
        self.assertEqual(c.get('/api/v1/admin/orders/awaiting-shipping').status_code, 403)
        self.assertEqual(Client(HTTP_HOST='localhost').get('/api/v1/admin/products').status_code, 401)

    def test_product_list_has_stock_and_image_fields(self):
        items = self.client_for().get('/api/v1/admin/products').json()['data']['items']
        row = next(i for i in items if i['id'] == str(self.product.id))
        self.assertEqual(row['stockOnHand'], 8)
        self.assertEqual(row['stockAvailable'], 6)
        self.assertEqual(row['variantsCount'], 2)
        self.assertIn('primaryImageUrl', row)

    def test_invalid_pagination_does_not_500(self):
        c = self.client_for()
        for url in ('/api/v1/admin/products?page=abc&pageSize=x', '/api/v1/admin/orders?page=-1', '/api/v1/admin/customers?pageSize=zz',
                    '/api/v1/admin/inventory?page=x', '/api/v1/admin/payments?page=x', '/api/v1/admin/dashboard/summary?days=abc'):
            self.assertEqual(c.get(url).status_code, 200, url)

    def test_invalid_prices_return_400_not_500(self):
        c = self.client_for()
        for bad in (-1, 'abc', 10.5, True):
            res = c.post('/api/v1/admin/products', data=json.dumps({'name': 'Novo', 'categoryId': str(self.cat.id), 'pricePixCents': bad}), content_type='application/json', **SAME)
            self.assertEqual(res.status_code, 400, bad)
        res = c.patch(f'/api/v1/admin/products/{self.product.id}', data=json.dumps({'pricePixCents': -5}), content_type='application/json', **SAME)
        self.assertEqual(res.status_code, 400)
        self.product.refresh_from_db()
        self.assertEqual(self.product.price_pix_cents, 10000)

    def test_section_only_in_all_pieces(self):
        """ "Só em Todas as peças": salva, filtra na lista e continua na loja."""
        c = self.client_for()
        url = f'/api/v1/admin/products/{self.product.id}'
        res = c.patch(url, data=json.dumps({'section': 'ESTOQUE'}), content_type='application/json', **SAME)
        self.assertEqual(res.status_code, 200, res.content)
        self.product.refresh_from_db()
        self.assertEqual((self.product.section, self.product.price_pix_cents), ('ESTOQUE', 10000))
        items = c.get('/api/v1/admin/products?section=ESTOQUE').json()['data']['items']
        self.assertEqual([p['id'] for p in items], [str(self.product.id)])
        public = c.get('/api/v1/public/catalog/products').json()['data']['items']
        self.assertEqual([p['section'] for p in public], ['ESTOQUE'])
        res = c.patch(url, data=json.dumps({'section': 'OUTRA'}), content_type='application/json', **SAME)
        self.assertEqual(res.status_code, 400)

    def test_patch_variants_deactivates_instead_of_deleting(self):
        c = self.client_for()
        res = c.patch(f'/api/v1/admin/products/{self.product.id}', data=json.dumps({'variants': [{'sizeLabel': 'M', 'isActive': True}]}), content_type='application/json', **SAME)
        self.assertEqual(res.status_code, 200)
        self.v_g.refresh_from_db()
        self.assertFalse(self.v_g.is_active)
        self.assertTrue(Inventory.objects.filter(variant=self.v_g).exists())
        self.assertEqual(InventoryMovement.objects.filter(variant=self.v_g).count(), 1)

    def test_patch_is_atomic_when_category_invalid(self):
        c = self.client_for()
        res = c.patch(f'/api/v1/admin/products/{self.product.id}', data=json.dumps({'name': 'Outro', 'categoryId': '00000000000000000000000000000000'}), content_type='application/json', **SAME)
        self.assertEqual(res.status_code, 400)
        self.product.refresh_from_db()
        self.assertEqual(self.product.name, 'Vestido Lua')

    def _order(self, code, status='PENDING', payment_status='PENDING', total=15000, recipient='Ana Souza'):
        return Order.objects.create(code=code, status=status, channel='WEB', currency='BRL', subtotal_cents=total, discount_cents=0, shipping_cents=0, total_cents=total,
                                    payment_method='PIX', payment_status=payment_status, shipping_recipient_name=recipient, created_at=timezone.now(), updated_at=timezone.now())

    def test_dashboard_summary_series_and_low_stock(self):
        self._order('MYL-1', status='PAID', payment_status='PAID', total=20000)
        self._order('MYL-2')
        self._order('MYL-3', status='AWAITING_SHIPPING', total=5000)
        data = self.client_for('OPERATOR').get('/api/v1/admin/dashboard/summary?days=7').json()['data']
        self.assertEqual(data['periodDays'], 7)
        self.assertEqual(len(data['ordersByDay']), 7)
        self.assertEqual(data['periodOrders'], 3)
        self.assertEqual(data['periodPaidRevenueCents'], 20000)
        self.assertEqual(data['ordersByDay'][-1]['orders'], 3)
        self.assertEqual(data['pendingPaymentOrders'], 1)
        self.assertEqual(data['awaitingShippingOrders'], 1)
        # G: disponível 1 <= mínimo 2 (baixo); M: disponível 5 > mínimo 1
        self.assertEqual(data['lowStockCount'], 1)

    def test_order_list_search_and_detail_transitions(self):
        order = self._order('MYL-ABC', recipient='Beatriz Lima')
        OrderItem.objects.create(order=order, product=self.product, variant=self.v_m, product_name_snapshot='Vestido Lua', size_snapshot='M', quantity=1, unit_price_cents=15000, line_total_cents=15000, created_at=timezone.now(), updated_at=timezone.now())
        c = self.client_for()
        items = c.get('/api/v1/admin/orders?q=beatriz').json()['data']['items']
        self.assertEqual([i['code'] for i in items], ['MYL-ABC'])
        self.assertEqual(items[0]['recipientName'], 'Beatriz Lima')
        self.assertEqual(items[0]['_count']['items'], 1)
        detail = c.get(f'/api/v1/admin/orders/{order.id}').json()['data']['order']
        # Sem pagamento confirmado, "PAID" não é oferecido (o PATCH recusaria com 409).
        self.assertEqual(detail['allowedTransitions'], ['CONFIRMED', 'CANCELED', 'PAYMENT_REVIEW'])
        paid = self._order('MYL-PAGO', status='PAID', payment_status='PAID', total=15000)
        paid_detail = c.get(f'/api/v1/admin/orders/{paid.id}').json()['data']['order']
        # Pedido pago não pode ser cancelado pelo painel (estorno é no provedor).
        self.assertEqual(paid_detail['allowedTransitions'], ['PICKING'])

    def test_order_marked_paid_requires_confirmed_payment(self):
        order = self._order('MYL-P')
        res = self.client_for('MANAGER').patch(f'/api/v1/admin/orders/{order.id}/status', data=json.dumps({'status': 'PAID'}), content_type='application/json', **SAME)
        self.assertEqual(res.status_code, 409)
        order.refresh_from_db()
        self.assertEqual(order.payment_status, 'PENDING')
