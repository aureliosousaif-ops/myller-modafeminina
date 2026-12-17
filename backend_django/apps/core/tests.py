import json
from datetime import timedelta

from django.test import TestCase, Client
from django.utils import timezone
from django.db import connection

from apps.accounts.models import AdminUser
from apps.accounts.security import hash_password
from apps.catalog.models import Category, Product, Size, ProductVariant, ProductImage
from apps.customers.models import Customer, Address, CustomerCredential, CustomerSession
from apps.inventory.models import Inventory, InventoryMovement
from apps.orders.models import Order, OrderItem
from apps.payments.models import Payment
from apps.cms.models import SiteSetting, HomeBanner, CmsPage


def create_unmanaged_tables():
    """Cria tabelas unmanaged apenas no banco de teste local (SQLite)."""
    models = [Category, Size, Product, ProductVariant, ProductImage, Customer, Address, CustomerCredential, CustomerSession, AdminUser, Order, OrderItem, Payment, Inventory, InventoryMovement, SiteSetting, HomeBanner, CmsPage]
    existing = set(connection.introspection.table_names())
    if connection.vendor == 'sqlite':
        connection.connection.execute('PRAGMA foreign_keys=OFF')
    from django.db.backends.sqlite3.schema import DatabaseSchemaEditor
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


class ApiContractTests(TestCase):
    @classmethod
    def setUpClass(cls):
        super().setUpClass()
        create_unmanaged_tables()

    def setUp(self):
        self.client = Client(HTTP_HOST='localhost')
        now = timezone.now()
        self.admin = AdminUser.objects.create(name='Admin', email='admin@myller.com', password_hash=hash_password('Senha12345678'), role='ADMIN', is_active=True, created_at=now, updated_at=now)
        self.cat = Category.objects.create(name='Vestidos', slug='vestidos', sort_order=0, is_active=True, created_at=now, updated_at=now)
        self.size = Size.objects.create(label='M', sort_order=0, created_at=now, updated_at=now)
        self.product = Product.objects.create(external_key='vestido-lua', name='Vestido Lua', slug='vestido-lua', category=self.cat, description='desc', section='COLECAO', price_pix_cents=10000, price_normal_cents=12000, is_active=True, created_at=now, updated_at=now)
        self.variant = ProductVariant.objects.create(product=self.product, size=self.size, is_active=True, created_at=now, updated_at=now)
        Inventory.objects.create(variant=self.variant, quantity_on_hand=5, quantity_reserved=0, min_stock=0, created_at=now, updated_at=now)

    def login(self):
        res = self.client.post('/api/v1/admin/auth/login', data=json.dumps({'email':'admin@myller.com','password':'Senha12345678'}), content_type='application/json', HTTP_SEC_FETCH_SITE='same-origin')
        self.assertEqual(res.status_code, 200)
        return res

    def test_health_and_root(self):
        r1 = self.client.get('/health')
        r2 = self.client.get('/')
        r3 = self.client.get('/api/v1/health')
        self.assertEqual(r1.status_code, 200)
        self.assertEqual(r1.json()['status'], 'ok')
        # Root now serves the storefront (frontend_dist) instead of API JSON.
        self.assertEqual(r2.status_code, 200)
        self.assertIn('text/html', (r2.get('Content-Type') or ''))
        body = b''.join(r2.streaming_content) if hasattr(r2, 'streaming_content') else r2.content
        self.assertIn(b'MYLLER', body[:5000])
        self.assertEqual(r3.status_code, 200)
        self.assertTrue(r3.json()['success'])

    def test_admin_auth_flow(self):
        me_unauth = self.client.get('/api/v1/admin/auth/me')
        self.assertEqual(me_unauth.status_code, 401)
        login = self.login()
        body = login.json()
        self.assertTrue(body['success'])
        self.assertEqual(body['data']['admin']['email'], 'admin@myller.com')
        me = self.client.get('/api/v1/admin/auth/me')
        self.assertEqual(me.status_code, 200)
        self.assertEqual(me.json()['data']['admin']['role'], 'ADMIN')
        logout = self.client.post('/api/v1/admin/auth/logout', HTTP_SEC_FETCH_SITE='same-origin')
        self.assertEqual(logout.status_code, 200)
        me2 = self.client.get('/api/v1/admin/auth/me')
        self.assertEqual(me2.status_code, 401)

    def test_admin_categories_and_sizes(self):
        self.login()
        cats = self.client.get('/api/v1/admin/categories')
        self.assertEqual(cats.status_code, 200)
        self.assertTrue(cats.json()['success'])
        self.assertGreaterEqual(len(cats.json()['data']['items']), 1)
        sizes = self.client.get('/api/v1/admin/sizes')
        self.assertEqual(sizes.status_code, 200)
        self.assertTrue(any(i['label']=='M' for i in sizes.json()['data']['items']))

    def test_admin_products_list_and_detail(self):
        self.login()
        res = self.client.get('/api/v1/admin/products?page=1&pageSize=20')
        self.assertEqual(res.status_code, 200)
        body = res.json()
        self.assertTrue(body['success'])
        self.assertIn('items', body['data'])
        self.assertIn('pagination', body['data'])
        detail = self.client.get(f'/api/v1/admin/products/{self.product.id}')
        self.assertEqual(detail.status_code, 200)
        p = detail.json()['data']['product']
        self.assertEqual(p['externalKey'], 'vestido-lua')
        self.assertEqual(p['name'], 'Vestido Lua')

    def test_checkout_create_and_payment_options(self):
        payload = {
            'customer': {'fullName':'Ana','email':'ana@test.com','phone':'11999999999'},
            'shippingAddress': {'cep':'01001000','street':'Rua','number':'1','complement':'','district':'Centro','city':'Sao Paulo','state':'SP'},
            'items': [{'externalKey':'vestido-lua','size':'M','quantity':1}],
            'paymentMethodPreference':'PIX',
            'idempotencyKey':'checkout-idem-0001'
        }
        res = self.client.post('/api/v1/checkout/orders', data=json.dumps(payload), content_type='application/json', HTTP_SEC_FETCH_SITE='same-origin')
        self.assertEqual(res.status_code, 201)
        body = res.json()
        self.assertTrue(body['success'])
        order = body['data']['order']
        self.assertEqual(order['status'], 'AWAITING_SHIPPING')
        # idempotent replay
        res2 = self.client.post('/api/v1/checkout/orders', data=json.dumps(payload), content_type='application/json', HTTP_SEC_FETCH_SITE='same-origin')
        self.assertEqual(res2.status_code, 200)
        self.assertTrue(res2.json()['data'].get('idempotent'))

        # status endpoint
        st = self.client.get(f"/api/v1/checkout/orders/{order['id']}")
        self.assertEqual(st.status_code, 200)
        self.assertIn('canPay', st.json()['data']['order'])

        # quote shipping as admin then payment options
        self.login()
        q = self.client.patch(f"/api/v1/admin/orders/{order['id']}/shipping", data=json.dumps({'shippingCents':1500}), content_type='application/json', HTTP_SEC_FETCH_SITE='same-origin')
        self.assertEqual(q.status_code, 200)
        opts = self.client.get(f"/api/v1/checkout/orders/{order['id']}/payment-options")
        self.assertEqual(opts.status_code, 200)
        data = opts.json()['data']
        self.assertTrue(data['options']['pix']['available'])
        self.assertEqual(data['options']['pix']['totalCents'], data['options']['pix']['subtotalCents'] + data['shippingCents'])

    def test_cms_public_content(self):
        now = timezone.now()
        SiteSetting.objects.create(key='default', brand_name='MYLLER', created_at=now, updated_at=now)
        HomeBanner.objects.create(title='B', image_url='http://x/img.png', position=0, is_active=True, created_at=now, updated_at=now)
        CmsPage.objects.create(slug='sobre', title='Sobre', content='c', is_published=True, published_at=now, created_at=now, updated_at=now)
        res = self.client.get('/api/v1/public/content')
        self.assertEqual(res.status_code, 200)
        data = res.json()['data']
        self.assertEqual(data['settings']['brandName'], 'MYLLER')
        self.assertEqual(len(data['banners']), 1)
        self.assertEqual(len(data['pages']), 1)

    def test_admin_dashboard_and_product_create(self):
        self.login()
        dash = self.client.get('/api/v1/admin/dashboard/summary')
        self.assertEqual(dash.status_code, 200)
        self.assertIn('totalProducts', dash.json()['data'])
        recent = self.client.get('/api/v1/admin/dashboard/recent-orders?page=1&pageSize=10')
        self.assertEqual(recent.status_code, 200)
        # create product
        payload = {
            'name':'Vestido Novo','slug':'vestido-novo','categoryId':str(self.cat.id),
            'pricePixCents':9900,'priceNormalCents':12000,'isActive':True,'section':'DROP',
            'variants':[{'sizeLabel':'M','isActive':True}]
        }
        res = self.client.post('/api/v1/admin/products', data=json.dumps(payload), content_type='application/json', HTTP_SEC_FETCH_SITE='same-origin')
        self.assertEqual(res.status_code, 201)
        self.assertTrue(res.json()['success'])
        # list includes it
        lst = self.client.get('/api/v1/admin/products?page=1&pageSize=20')
        self.assertEqual(lst.status_code, 200)
        names = [i['name'] for i in lst.json()['data']['items']]
        self.assertIn('Vestido Novo', names)

    def test_admin_customers_orders_inventory_contract(self):
        self.login()
        # customer/orders endpoints should respond with expected envelope
        cust = self.client.get('/api/v1/admin/customers?page=1&pageSize=20')
        self.assertEqual(cust.status_code, 200)
        self.assertIn('items', cust.json()['data'])
        inv = self.client.get('/api/v1/admin/inventory?page=1&pageSize=20')
        self.assertEqual(inv.status_code, 200)
        self.assertIn('items', inv.json()['data'])
        orders = self.client.get('/api/v1/admin/orders?page=1&pageSize=20')
        self.assertEqual(orders.status_code, 200)
        self.assertIn('items', orders.json()['data'])


class CustomerAuthTests(TestCase):
    @classmethod
    def setUpClass(cls):
        super().setUpClass()
        create_unmanaged_tables()

    def setUp(self):
        from django.core.cache import cache
        cache.clear()
        self.client = Client(HTTP_HOST='localhost')
        now = timezone.now()
        self.admin = AdminUser.objects.create(name='Admin', email='admin@myller.com', password_hash=hash_password('Senha12345678'), role='ADMIN', is_active=True, created_at=now, updated_at=now)
        self.cat = Category.objects.create(name='Vestidos', slug='vestidos', sort_order=0, is_active=True, created_at=now, updated_at=now)
        self.size = Size.objects.create(label='M', sort_order=0, created_at=now, updated_at=now)
        self.product = Product.objects.create(external_key='vestido-lua', name='Vestido Lua', slug='vestido-lua', category=self.cat, description='desc', section='COLECAO', price_pix_cents=10000, price_normal_cents=12000, is_active=True, created_at=now, updated_at=now)
        self.variant = ProductVariant.objects.create(product=self.product, size=self.size, is_active=True, created_at=now, updated_at=now)
        Inventory.objects.create(variant=self.variant, quantity_on_hand=5, quantity_reserved=0, min_stock=0, created_at=now, updated_at=now)
        self.legacy_customer = Customer.objects.create(full_name='Cliente Legado', email='legado@test.com', phone=None, is_active=True, created_at=now, updated_at=now)

    def _register(self, email='cliente@test.com', password='Senha12345', full_name='Cliente Teste', confirm=None, origin=True):
        payload = {'fullName': full_name, 'email': email, 'password': password, 'confirmPassword': confirm if confirm is not None else password}
        headers = {'HTTP_SEC_FETCH_SITE': 'same-origin'} if origin else {}
        return self.client.post('/api/v1/store/auth/register', data=json.dumps(payload), content_type='application/json', **headers)

    def _login(self, email='cliente@test.com', password='Senha12345', origin=True):
        payload = {'email': email, 'password': password}
        headers = {'HTTP_SEC_FETCH_SITE': 'same-origin'} if origin else {}
        return self.client.post('/api/v1/store/auth/login', data=json.dumps(payload), content_type='application/json', **headers)

    def test_register_login_me_logout_flow(self):
        r = self._register()
        self.assertEqual(r.status_code, 201)
        body = r.json()
        self.assertTrue(body['success'])
        self.assertEqual(body['data']['customer']['email'], 'cliente@test.com')
        self.assertEqual(body['data']['customer']['role'], 'CLIENTE')
        self.assertNotIn('passwordHash', str(body))
        self.assertNotIn('password_hash', str(body))
        # session cookie set
        self.assertIn('myller_customer_session', r.cookies)

        me = self.client.get('/api/v1/store/auth/me')
        self.assertEqual(me.status_code, 200)
        self.assertEqual(me.json()['data']['customer']['email'], 'cliente@test.com')

        logout = self.client.post('/api/v1/store/auth/logout', HTTP_SEC_FETCH_SITE='same-origin')
        self.assertEqual(logout.status_code, 200)
        me2 = self.client.get('/api/v1/store/auth/me')
        self.assertEqual(me2.status_code, 401)

        login = self._login()
        self.assertEqual(login.status_code, 200)
        self.assertTrue(login.json()['success'])

    def test_register_duplicate_email_and_existing_legacy_customer_requires_claim(self):
        r1 = self._register(email='dup@test.com')
        self.assertEqual(r1.status_code, 201)
        r2 = self._register(email='dup@test.com')
        self.assertEqual(r2.status_code, 409)
        # Existing customer without credential must NOT be auto-linked by email alone
        r3 = self._register(email='legado@test.com')
        self.assertEqual(r3.status_code, 409)
        self.assertEqual(r3.json()['error']['code'], 'ACCOUNT_CLAIM_REQUIRED')
        self.assertFalse(CustomerCredential.objects.filter(customer_id=self.legacy_customer.id).exists())

    def test_register_password_validation_and_origin(self):
        short = self._register(email='short@test.com', password='123', confirm='123')
        self.assertEqual(short.status_code, 400)
        mismatch = self._register(email='mismatch@test.com', password='Senha12345', confirm='Senha54321')
        self.assertEqual(mismatch.status_code, 400)
        bad_origin = self._register(email='origin@test.com', origin=False)
        self.assertEqual(bad_origin.status_code, 403)

    def test_login_invalid_password_inactive_and_without_credential(self):
        self._register(email='login@test.com')
        bad = self._login(email='login@test.com', password='errada12345')
        self.assertEqual(bad.status_code, 401)
        self.assertNotIn('password', bad.json().get('error', {}).get('message', '').lower() + ' hash')

        # inactive customer
        c = Customer.objects.get(email='login@test.com')
        Customer.objects.filter(id=c.id).update(is_active=False)
        inactive = self._login(email='login@test.com', password='Senha12345')
        self.assertEqual(inactive.status_code, 401)

        # legacy customer with no credential
        no_cred = self._login(email='legado@test.com', password='qualquer123')
        self.assertEqual(no_cred.status_code, 401)

    def test_logout_revokes_session_server_side(self):
        self._register(email='revoke@test.com')
        me = self.client.get('/api/v1/store/auth/me')
        self.assertEqual(me.status_code, 200)
        # steal cookie value before logout
        cookie = self.client.cookies.get('myller_customer_session').value
        logout = self.client.post('/api/v1/store/auth/logout', HTTP_SEC_FETCH_SITE='same-origin')
        self.assertEqual(logout.status_code, 200)
        # try using old cookie after logout -> should fail because session revoked
        c2 = Client(HTTP_HOST='localhost')
        c2.cookies['myller_customer_session'] = cookie
        me2 = c2.get('/api/v1/store/auth/me')
        self.assertEqual(me2.status_code, 401)

    def test_expired_session_is_rejected(self):
        self._register(email='expira@test.com')
        sess = CustomerSession.objects.latest('created_at')
        CustomerSession.objects.filter(id=sess.id).update(expires_at=timezone.now() - timedelta(minutes=1))
        me = self.client.get('/api/v1/store/auth/me')
        self.assertEqual(me.status_code, 401)

    def test_customer_cannot_access_other_customer_orders_or_addresses(self):
        self._register(email='a@test.com', password='Senha12345')
        # create order for customer A
        customer_a = Customer.objects.get(email='a@test.com')
        now = timezone.now()
        order = Order.objects.create(code='MYL-A', customer=customer_a, status='PENDING', channel='WEB', currency='BRL', subtotal_cents=1000, discount_cents=0, shipping_cents=0, total_cents=1000, payment_status='PENDING', created_at=now, updated_at=now)
        Address.objects.create(customer=customer_a, cep='01001000', street='Rua A', number='1', district='Centro', city='SP', state='SP', country='BR', is_default=True, created_at=now, updated_at=now)

        # login as B
        c2 = Client(HTTP_HOST='localhost')
        reg = c2.post('/api/v1/store/auth/register', data=json.dumps({'fullName':'Cliente B','email':'b@test.com','password':'Senha12345','confirmPassword':'Senha12345'}), content_type='application/json', HTTP_SEC_FETCH_SITE='same-origin')
        self.assertEqual(reg.status_code, 201)

        detail = c2.get(f'/api/v1/store/me/orders/{order.id}')
        self.assertEqual(detail.status_code, 404)
        addr_list = c2.get('/api/v1/store/me/addresses')
        self.assertEqual(addr_list.status_code, 200)
        self.assertEqual(len(addr_list.json()['data']['items']), 0)

    def test_rate_limit_login_attempts(self):
        self._register(email='rate@test.com')
        from django.core.cache import cache
        cache.clear()
        last = None
        for i in range(0, 11):
            last = self._login(email='rate@test.com', password='errada12345')
        self.assertEqual(last.status_code, 429)

    def test_password_change_revokes_other_sessions(self):
        self._register(email='pwd@test.com', password='Senha12345')
        cookie_current = self.client.cookies.get('myller_customer_session').value
        # login another session
        c2 = Client(HTTP_HOST='localhost')
        l2 = c2.post('/api/v1/store/auth/login', data=json.dumps({'email':'pwd@test.com','password':'Senha12345'}), content_type='application/json', HTTP_SEC_FETCH_SITE='same-origin')
        self.assertEqual(l2.status_code, 200)
        cookie_other = c2.cookies.get('myller_customer_session').value

        # change password on current session
        ch = self.client.post('/api/v1/store/auth/password', data=json.dumps({'currentPassword':'Senha12345','newPassword':'NovaSenha12345','confirmPassword':'NovaSenha12345'}), content_type='application/json', HTTP_SEC_FETCH_SITE='same-origin')
        self.assertEqual(ch.status_code, 200)

        # current session still works
        me_current = self.client.get('/api/v1/store/auth/me')
        self.assertEqual(me_current.status_code, 200)
        # other session revoked
        me_other = c2.get('/api/v1/store/auth/me')
        self.assertEqual(me_other.status_code, 401)

        # old password fails
        c3 = Client(HTTP_HOST='localhost')
        bad = c3.post('/api/v1/store/auth/login', data=json.dumps({'email':'pwd@test.com','password':'Senha12345'}), content_type='application/json', HTTP_SEC_FETCH_SITE='same-origin')
        self.assertEqual(bad.status_code, 401)

    def test_checkout_and_admin_regression_after_auth_changes(self):
        # checkout
        payload = {
            'customer': {'fullName':'Ana','email':'ana@test.com','phone':'11999999999'},
            'shippingAddress': {'cep':'01001000','street':'Rua','number':'1','complement':'','district':'Centro','city':'Sao Paulo','state':'SP'},
            'items': [{'externalKey':'vestido-lua','size':'M','quantity':1}],
            'paymentMethodPreference':'PIX',
            'idempotencyKey':'checkout-auth-reg-0001'
        }
        res = self.client.post('/api/v1/checkout/orders', data=json.dumps(payload), content_type='application/json', HTTP_SEC_FETCH_SITE='same-origin')
        self.assertEqual(res.status_code, 201)
        # admin login/me still works
        admin_login = self.client.post('/api/v1/admin/auth/login', data=json.dumps({'email':'admin@myller.com','password':'Senha12345678'}), content_type='application/json', HTTP_SEC_FETCH_SITE='same-origin')
        self.assertEqual(admin_login.status_code, 200)
        me = self.client.get('/api/v1/admin/auth/me')
        self.assertEqual(me.status_code, 200)
        self.assertEqual(me.json()['data']['admin']['role'], 'ADMIN')
