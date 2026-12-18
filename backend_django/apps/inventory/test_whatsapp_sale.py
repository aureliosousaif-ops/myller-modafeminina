"""Baixa manual de vendas feitas fora do site (WhatsApp) pelo painel."""
import json

from django.conf import settings
from django.test import TestCase, Client
from django.utils import timezone

from apps.accounts.models import AdminUser
from apps.accounts.security import create_admin_session_token, hash_password
from apps.catalog.models import Category, Product, Size, ProductVariant
from apps.inventory.models import Inventory, InventoryMovement

URL = '/api/v1/admin/inventory/movements'
SAME = {'HTTP_SEC_FETCH_SITE': 'same-origin'}


class WhatsappSaleTests(TestCase):
    def setUp(self):
        now = timezone.now()
        self.admin = AdminUser.objects.create(name='Dona', email='dona@teste.local', password_hash=hash_password('Senha12345678'), role='ADMIN', is_active=True, created_at=now, updated_at=now)
        cat = Category.objects.create(name='Vestidos', slug='vestidos', sort_order=0, is_active=True, created_at=now, updated_at=now)
        size = Size.objects.create(label='M', sort_order=1, created_at=now, updated_at=now)
        product = Product.objects.create(external_key='vestido-sol', name='Vestido Sol', slug='vestido-sol', category=cat, section='COLECAO', price_pix_cents=10000, price_normal_cents=12000, is_active=True, created_at=now, updated_at=now)
        self.variant = ProductVariant.objects.create(product=product, size=size, is_active=True, created_at=now, updated_at=now)
        self.inv = Inventory.objects.create(variant=self.variant, quantity_on_hand=5, quantity_reserved=1, min_stock=0, created_at=now, updated_at=now)
        self.c = Client(HTTP_HOST='localhost')
        self.c.cookies[settings.ADMIN_SESSION_COOKIE] = create_admin_session_token(self.admin)

    def post(self, **body):
        payload = {'variantId': str(self.variant.id), 'type': 'OUT', 'quantity': 1, 'reason': 'Venda pelo WhatsApp'}
        payload.update(body)
        return self.c.post(URL, data=json.dumps(payload), content_type='application/json', **SAME)

    def test_sale_decrements_stock_and_records_author_and_reason(self):
        res = self.post(quantity=2, idempotencyKey='mv-venda-0001')
        self.assertEqual(res.status_code, 201)
        self.inv.refresh_from_db()
        self.assertEqual((self.inv.quantity_on_hand, self.inv.quantity_reserved), (3, 1))
        mv = InventoryMovement.objects.get(idempotency_key='admin:mv-venda-0001')
        self.assertEqual((mv.type, mv.quantity, mv.reason), ('OUT', 2, 'Venda pelo WhatsApp'))
        self.assertEqual(mv.created_by_admin_user_id, self.admin.id)

    def test_repeated_submit_does_not_decrement_twice(self):
        self.assertEqual(self.post(idempotencyKey='mv-venda-0002').status_code, 201)
        again = self.post(idempotencyKey='mv-venda-0002')
        self.assertEqual(again.status_code, 200)
        self.assertTrue(again.json()['data']['idempotent'])
        self.inv.refresh_from_db()
        self.assertEqual(self.inv.quantity_on_hand, 4)
        self.assertEqual(InventoryMovement.objects.filter(type='OUT').count(), 1)

    def test_same_key_with_other_data_is_rejected(self):
        self.post(idempotencyKey='mv-venda-0003')
        res = self.post(quantity=3, idempotencyKey='mv-venda-0003')
        self.assertEqual(res.status_code, 409)
        self.inv.refresh_from_db()
        self.assertEqual(self.inv.quantity_on_hand, 4)

    def test_cannot_sell_stock_reserved_for_site_orders(self):
        # 5 físicas, 1 reservada para um PIX em aberto: só 4 podem sair pelo WhatsApp.
        res = self.post(quantity=5, idempotencyKey='mv-venda-0004')
        self.assertEqual(res.status_code, 409)
        self.inv.refresh_from_db()
        self.assertEqual(self.inv.quantity_on_hand, 5)

    def test_without_key_still_works_as_before(self):
        self.assertEqual(self.post().status_code, 201)
        self.assertEqual(self.post().status_code, 201)
        self.inv.refresh_from_db()
        self.assertEqual(self.inv.quantity_on_hand, 3)

    def test_invalid_key_is_rejected(self):
        self.assertEqual(self.post(idempotencyKey='curta').status_code, 400)
