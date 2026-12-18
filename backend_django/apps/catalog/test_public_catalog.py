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


class PublicCatalogFiltersTests(TestCase):
    """Busca, filtros, ordenação e paginação opcionais da vitrine pública."""

    URL = '/api/v1/public/catalog/products'

    def setUp(self):
        now = timezone.now()
        self.now = now
        self.c = Client(HTTP_HOST='localhost')
        vest = Category.objects.create(name='Vestidos', slug='vestidos', created_at=now, updated_at=now)
        blusa = Category.objects.create(name='Blusas', slug='blusas', created_at=now, updated_at=now)
        self.sizes = {l: Size.objects.create(label=l, sort_order=i, created_at=now, updated_at=now) for i, l in enumerate(['P', 'M', 'G'])}
        from datetime import timedelta
        self.products = {}
        rows = [  # chave, nome, categoria, preço, tamanhos {label: (físico, reservado)}, descrição
            ('v-longo', 'Vestido Longo Floral', vest, 18990, {'M': (2, 0)}, 'Tecido leve de viscose'),
            ('v-curto', 'Vestido Curto', vest, 9990, {'P': (1, 1)}, ''),
            ('b-cetim', 'Blusa Cetim', blusa, 5990, {'P': (3, 0), 'G': (1, 0)}, 'Alcinha'),
        ]
        for i, (key, name, cat, price, sizes, desc) in enumerate(rows):
            p = Product.objects.create(external_key=key, name=name, slug=key, category=cat, section='COLECAO',
                                       description=desc, price_pix_cents=price, is_active=True,
                                       created_at=now - timedelta(days=i), updated_at=now)
            for label, (on_hand, reserved) in sizes.items():
                v = ProductVariant.objects.create(product=p, size=self.sizes[label], is_active=True, created_at=now, updated_at=now)
                Inventory.objects.create(variant=v, quantity_on_hand=on_hand, quantity_reserved=reserved, min_stock=0, created_at=now, updated_at=now)

    def keys(self, query=''):
        res = self.c.get(self.URL + query)
        self.assertEqual(res.status_code, 200)
        return [p['externalKey'] for p in res.json()['data']['items']]

    def test_default_is_full_list_newest_first(self):
        self.assertEqual(self.keys(), ['v-longo', 'v-curto', 'b-cetim'])

    def test_search_name_category_description_multiword(self):
        self.assertEqual(self.keys('?q=floral'), ['v-longo'])
        self.assertEqual(self.keys('?q=blusas'), ['b-cetim'])
        self.assertEqual(self.keys('?q=viscose'), ['v-longo'])
        self.assertEqual(self.keys('?q=vestido+curto'), ['v-curto'])
        self.assertEqual(self.keys('?q=inexistente'), [])

    def test_filters(self):
        self.assertEqual(self.keys('?category=blusas'), ['b-cetim'])
        self.assertEqual(self.keys('?category=nao-e-uuid'), [])
        self.assertEqual(self.keys('?size=P'), ['v-curto', 'b-cetim'])
        self.assertEqual(self.keys('?available=1'), ['v-longo', 'b-cetim'])  # v-curto todo reservado
        self.assertEqual(self.keys('?minPrice=6000&maxPrice=19000'), ['v-longo', 'v-curto'])
        self.assertEqual(self.keys('?maxPrice=abc'), ['v-longo', 'v-curto', 'b-cetim'])

    def test_sort(self):
        self.assertEqual(self.keys('?sort=price_asc'), ['b-cetim', 'v-curto', 'v-longo'])
        self.assertEqual(self.keys('?sort=price_desc'), ['v-longo', 'v-curto', 'b-cetim'])
        self.assertEqual(self.keys('?sort=qualquer'), ['v-longo', 'v-curto', 'b-cetim'])

    def test_pagination(self):
        data = self.c.get(self.URL + '?page=2&pageSize=2').json()['data']
        self.assertEqual([p['externalKey'] for p in data['items']], ['b-cetim'])
        self.assertEqual(data['pagination'], {'page': 2, 'pageSize': 2, 'total': 3, 'totalPages': 2})
        self.assertEqual(self.c.get(self.URL + '?page=abc').json()['data']['pagination']['page'], 1)

    def test_query_count_does_not_grow_per_product(self):
        with self.assertNumQueries(5):  # produtos, imagens, variantes, tamanhos, estoque
            self.c.get(self.URL)

    def test_detail_hides_exact_stock(self):
        res = self.c.get(self.URL + '/b-cetim')
        self.assertEqual(res.status_code, 200)
        product = res.json()['data']['product']
        self.assertNotIn('quantityOnHand', str(product))
        self.assertEqual([(v['size'], v['inStock']) for v in product['variants']], [('P', True), ('G', True)])
