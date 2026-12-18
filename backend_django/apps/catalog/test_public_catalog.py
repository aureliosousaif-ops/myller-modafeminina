"""Catálogo público consumido pela vitrine (única fonte de produtos da loja)."""
from django.test import TestCase, Client
from django.utils import timezone

from apps.catalog.models import Category, Product, Size, ProductVariant
from apps.inventory.models import Inventory


class PublicCatalogTests(TestCase):
    def setUp(self):
        now = timezone.now()
        self.now = now
        cat = Category.objects.create(name='Vestidos', slug='vestidos', sort_order=0, is_active=True, created_at=now, updated_at=now)
        self.sizes = {label: Size.objects.create(label=label, sort_order=i, created_at=now, updated_at=now) for i, label in enumerate(['P', 'M', 'G'])}
        self.active = Product.objects.create(external_key='vestido-ativo', name='Vestido Ativo', slug='vestido-ativo', category=cat, section='DROP', price_pix_cents=9000, price_normal_cents=11000, is_active=True, created_at=now, updated_at=now)
        Product.objects.create(external_key='vestido-oculto', name='Vestido Oculto', slug='vestido-oculto', category=cat, section='COLECAO', price_pix_cents=9000, is_active=False, created_at=now, updated_at=now)
        self._variant('G', on_hand=2, reserved=0)
        self._variant('P', on_hand=3, reserved=3)
        self._variant('M', on_hand=20, reserved=1, active=False)

    def _variant(self, label, on_hand, reserved, active=True):
        v = ProductVariant.objects.create(product=self.active, size=self.sizes[label], is_active=active, created_at=self.now, updated_at=self.now)
        Inventory.objects.create(variant=v, quantity_on_hand=on_hand, quantity_reserved=reserved, min_stock=0, created_at=self.now, updated_at=self.now)

    def test_only_active_products_and_sizes_with_availability(self):
        res = Client(HTTP_HOST='localhost').get('/api/v1/public/catalog/products')
        self.assertEqual(res.status_code, 200)
        items = res.json()['data']['items']
        self.assertEqual([p['externalKey'] for p in items], ['vestido-ativo'])
        variants = items[0]['variants']
        self.assertEqual([v['size'] for v in variants], ['P', 'G'])  # ordem dos tamanhos; M desativado some
        self.assertEqual([v['inStock'] for v in variants], [False, True])  # P todo reservado
        self.assertEqual(variants[1]['maxQuantity'], 2)
        self.assertNotIn('quantityOnHand', str(variants))

    def test_edits_in_admin_reflect_immediately(self):
        Product.objects.filter(id=self.active.id).update(name='Vestido Novo Nome', price_pix_cents=7990)
        item = Client(HTTP_HOST='localhost').get('/api/v1/public/catalog/products').json()['data']['items'][0]
        self.assertEqual((item['name'], item['pricePixCents']), ('Vestido Novo Nome', 7990))
        Product.objects.filter(id=self.active.id).update(is_active=False)
        self.assertEqual(Client(HTTP_HOST='localhost').get('/api/v1/public/catalog/products').json()['data']['items'], [])
