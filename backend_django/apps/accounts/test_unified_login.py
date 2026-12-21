"""Login único: conta do painel entra também na loja, e a loja mostra o botão do painel."""
import json

from django.conf import settings
from django.test import Client, TestCase
from django.utils import timezone

from apps.accounts.models import AdminUser
from apps.accounts.security import hash_password
from apps.customers.auth import hash_customer_password
from apps.customers.models import Customer, CustomerCredential, CustomerSession

PWD = 'Senha12345678'
SAME = {'HTTP_SEC_FETCH_SITE': 'same-origin'}


class UnifiedLoginTests(TestCase):
    def setUp(self):
        now = timezone.now()
        self.admin = AdminUser.objects.create(name='Aline Dona', email='dona@myller.com', password_hash=hash_password(PWD), role='ADMIN', is_active=True, created_at=now, updated_at=now)
        self.client = Client(HTTP_HOST='localhost')

    def post(self, url, data):
        return self.client.post(url, data=json.dumps(data), content_type='application/json', **SAME)

    def test_store_login_with_admin_account_opens_both(self):
        res = self.post('/api/v1/store/auth/login', {'email': 'DONA@myller.com', 'password': PWD})
        self.assertEqual(res.status_code, 200, res.content)
        self.assertTrue(res.json()['data']['customer']['canAccessAdminPanel'])
        self.assertIn(settings.ADMIN_SESSION_COOKIE, res.cookies)
        self.assertIn(settings.CUSTOMER_SESSION_COOKIE, res.cookies)
        customer = Customer.objects.get(email='dona@myller.com')
        self.assertEqual(customer.full_name, 'Aline Dona')
        self.assertFalse(CustomerCredential.objects.filter(customer=customer).exists())
        self.assertEqual(self.client.get('/api/v1/admin/auth/me').status_code, 200)
        me = self.client.get('/api/v1/store/auth/me').json()['data']['customer']
        self.assertTrue(me['canAccessAdminPanel'])

    def test_panel_login_also_logs_into_store_and_logout_ends_both(self):
        res = self.post('/api/v1/admin/auth/login', {'email': 'dona@myller.com', 'password': PWD})
        self.assertEqual(res.status_code, 200)
        self.assertEqual(self.client.get('/api/v1/store/auth/me').status_code, 200)
        self.post('/api/v1/admin/auth/logout', {})
        self.assertEqual(self.client.get('/api/v1/store/auth/me').status_code, 401)
        self.assertFalse(CustomerSession.objects.filter(revoked_at__isnull=True).exists())

    def test_store_logout_also_leaves_panel(self):
        self.post('/api/v1/store/auth/login', {'email': 'dona@myller.com', 'password': PWD})
        self.post('/api/v1/store/auth/logout', {})
        self.assertEqual(self.client.get('/api/v1/admin/auth/me').status_code, 401)

    def test_wrong_password_and_plain_customer(self):
        res = self.post('/api/v1/store/auth/login', {'email': 'dona@myller.com', 'password': 'errada123'})
        self.assertEqual(res.status_code, 401)
        self.assertFalse(Customer.objects.exists())
        now = timezone.now()
        c = Customer.objects.create(full_name='Bia', email='bia@ex.com', is_active=True, created_at=now, updated_at=now)
        CustomerCredential.objects.create(customer=c, password_hash=hash_customer_password(PWD), is_active=True, password_updated_at=now, failed_login_count=0, created_at=now, updated_at=now)
        res = self.post('/api/v1/store/auth/login', {'email': 'bia@ex.com', 'password': PWD})
        self.assertEqual(res.status_code, 200)
        self.assertNotIn(settings.ADMIN_SESSION_COOKIE, res.cookies)
        self.assertFalse(self.client.get('/api/v1/store/auth/me').json()['data']['customer']['canAccessAdminPanel'])

    def test_inactive_admin_cannot_use_store_shortcut(self):
        AdminUser.objects.filter(id=self.admin.id).update(is_active=False)
        self.assertEqual(self.post('/api/v1/store/auth/login', {'email': 'dona@myller.com', 'password': PWD}).status_code, 401)

    def test_admin_cookie_of_other_person_does_not_show_button(self):
        now = timezone.now()
        c = Customer.objects.create(full_name='Bia', email='bia@ex.com', is_active=True, created_at=now, updated_at=now)
        CustomerCredential.objects.create(customer=c, password_hash=hash_customer_password(PWD), is_active=True, password_updated_at=now, failed_login_count=0, created_at=now, updated_at=now)
        self.post('/api/v1/admin/auth/login', {'email': 'dona@myller.com', 'password': PWD})
        self.post('/api/v1/store/auth/login', {'email': 'bia@ex.com', 'password': PWD})
        self.assertFalse(self.client.get('/api/v1/store/auth/me').json()['data']['customer']['canAccessAdminPanel'])
        self.assertEqual(self.client.get('/api/v1/admin/auth/me').status_code, 401)
