"""Acesso ao painel administrativo: visibilidade do link e bloqueio no servidor.

Perfis do sistema: ADMIN (nível máximo, usado por proprietário/desenvolvedor),
MANAGER (gerente) e OPERATOR. Clientes da loja têm sessão própria e nunca são
contas administrativas.
"""
import json

from django.conf import settings
from django.test import TestCase, Client
from django.utils import timezone

from apps.accounts.models import AdminUser
from apps.accounts.security import create_admin_session_token, hash_password
from apps.customers.auth import create_customer_session
from apps.customers.models import Customer

PWD = 'Senha12345678'
SAME = {'HTTP_SEC_FETCH_SITE': 'same-origin'}


class AdminPanelAccessTests(TestCase):
    def setUp(self):
        now = timezone.now()
        self.admins = {
            role: AdminUser.objects.create(name=role.title(), email=f'{role.lower()}@teste.local', password_hash=hash_password(PWD), role=role, is_active=True, created_at=now, updated_at=now)
            for role in ('ADMIN', 'MANAGER', 'OPERATOR')
        }
        self.customer = Customer.objects.create(full_name='Cliente Teste', email='cliente@teste.local', is_active=True, created_at=now, updated_at=now)

    def admin_client(self, role):
        c = Client(HTTP_HOST='localhost')
        c.cookies[settings.ADMIN_SESSION_COOKIE] = create_admin_session_token(self.admins[role])
        return c

    def customer_client(self):
        c = Client(HTTP_HOST='localhost')
        _session, token = create_customer_session(self.customer)
        c.cookies[settings.CUSTOMER_SESSION_COOKIE] = token
        return c

    # --- acesso direto à página do painel -------------------------------------------------
    def test_anonymous_is_redirected_from_panel(self):
        for path in ('/admin/', '/admin', '/admin/index.html'):
            res = Client(HTTP_HOST='localhost').get(path)
            self.assertEqual(res.status_code, 302, path)
            self.assertEqual(res['Location'], '/admin/login/')

    def test_customer_session_cannot_open_panel_or_admin_api(self):
        c = self.customer_client()
        self.assertEqual(c.get('/admin/').status_code, 302)
        self.assertEqual(c.get('/api/v1/admin/auth/me').status_code, 401)
        self.assertEqual(c.get('/api/v1/admin/orders').status_code, 401)

    def test_invalid_or_forged_cookie_is_redirected(self):
        c = Client(HTTP_HOST='localhost')
        c.cookies[settings.ADMIN_SESSION_COOKIE] = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ4In0.assinatura-falsa'
        self.assertEqual(c.get('/admin/').status_code, 302)

    def test_inactive_admin_is_redirected(self):
        c = self.admin_client('ADMIN')
        AdminUser.objects.filter(pk=self.admins['ADMIN'].pk).update(is_active=False)
        self.assertEqual(c.get('/admin/').status_code, 302)

    def test_admin_profiles_open_panel_without_shared_cache(self):
        for role in ('ADMIN', 'MANAGER', 'OPERATOR'):
            res = self.admin_client(role).get('/admin/')
            self.assertEqual(res.status_code, 200, role)
            self.assertIn('no-store', res['Cache-Control'])

    def test_login_page_stays_public(self):
        self.assertEqual(Client(HTTP_HOST='localhost').get('/admin/login/').status_code, 200)

    # --- dados que decidem o link "Painel administrativo" ---------------------------------
    def test_me_reports_panel_access_from_server_side_role(self):
        for role in ('ADMIN', 'MANAGER', 'OPERATOR'):
            admin = self.admin_client(role).get('/api/v1/admin/auth/me').json()['data']['admin']
            self.assertIs(admin['canAccessAdminPanel'], True, role)
            self.assertEqual(admin['role'], role)
        self.assertEqual(Client(HTTP_HOST='localhost').get('/api/v1/admin/auth/me').status_code, 401)

    def test_role_comes_from_database_not_from_token_or_request(self):
        # Token emitido quando a conta era ADMIN; depois o perfil foi reduzido no banco.
        c = self.admin_client('ADMIN')
        AdminUser.objects.filter(pk=self.admins['ADMIN'].pk).update(role='OPERATOR')
        me = c.get('/api/v1/admin/auth/me').json()['data']['admin']
        self.assertEqual(me['role'], 'OPERATOR')
        self.assertEqual(c.get('/api/v1/admin/orders/awaiting-shipping').status_code, 403)

    def test_profile_update_cannot_change_role(self):
        c = self.admin_client('OPERATOR')
        res = c.patch('/api/v1/admin/auth/profile', data=json.dumps({'name': 'Operador', 'email': 'operator@teste.local', 'role': 'ADMIN'}), content_type='application/json', **SAME)
        self.assertIn(res.status_code, (200, 400))
        self.admins['OPERATOR'].refresh_from_db()
        self.assertEqual(self.admins['OPERATOR'].role, 'OPERATOR')
