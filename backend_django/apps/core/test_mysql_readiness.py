"""Testes da Etapa 1 (MySQL Cube): PIX obrigatório, código de pedido, comandos e migrations."""
import json
import os
import re
from io import StringIO
from unittest.mock import patch

from django.core.management import CommandError, call_command
from django.db import IntegrityError, transaction
from django.test import Client, TestCase, override_settings
from django.utils import timezone

from apps.accounts.models import AdminUser
from apps.accounts.security import verify_password
from apps.catalog.models import Category, Product, ProductVariant, Size
from apps.inventory.models import Inventory, InventoryMovement
from apps.orders.models import Order
from apps.orders.views import _new_order_code
from apps.payments.models import Payment
from apps.payments.tests import PaymentsBase


def _login_customer(client, email='ana@test.com'):
    """Checkout exige conta: entra com uma cliente de teste no client."""
    from django.conf import settings as dj_settings
    from django.utils import timezone as tz
    from apps.customers.auth import create_customer_session
    from apps.customers.models import Customer
    now = tz.now()
    customer, _ = Customer.objects.get_or_create(email=email, defaults={'full_name': 'Ana', 'is_active': True, 'created_at': now, 'updated_at': now})
    _session, token = create_customer_session(customer)
    client.cookies[dj_settings.CUSTOMER_SESSION_COOKIE] = token
    return customer


CHECKOUT_PAYLOAD = {
    'customer': {'fullName': 'Ana', 'email': 'ana@test.com', 'phone': '11999999999'},
    'shippingAddress': {'cep': '01001000', 'street': 'Rua', 'number': '1', 'complement': '', 'district': 'Centro', 'city': 'Sao Paulo', 'state': 'SP'},
    'items': [{'externalKey': 'vestido-lua', 'size': 'M', 'quantity': 1}],
    'idempotencyKey': 'checkout-pix-only-0001',
}


@override_settings(SECURE_SSL_REDIRECT=False)
class PixOnlyCheckoutTests(TestCase):
    def setUp(self):
        self.client = Client(HTTP_HOST='localhost')
        call_command('seed_catalog', '--stock', '3', stdout=StringIO())
        _login_customer(self.client)

    def _post(self, payload):
        return self.client.post('/api/v1/checkout/orders', data=json.dumps(payload), content_type='application/json', HTTP_SEC_FETCH_SITE='same-origin')

    def test_checkout_config_announces_only_pix(self):
        res = self.client.get('/api/v1/checkout/config')
        self.assertEqual(res.status_code, 200)
        self.assertEqual(res.json()['data']['methods'], ['PIX'])

    def test_card_preference_is_rejected_and_no_order_created(self):
        res = self._post({**CHECKOUT_PAYLOAD, 'paymentMethodPreference': 'CARD'})
        self.assertEqual(res.status_code, 400)
        self.assertEqual(res.json()['error']['code'], 'PAYMENT_METHOD_NOT_ALLOWED')
        self.assertEqual(Order.objects.count(), 0)

    def test_pix_or_missing_preference_creates_pix_order_with_unique_code(self):
        res1 = self._post({**CHECKOUT_PAYLOAD, 'paymentMethodPreference': 'PIX'})
        res2 = self._post({**CHECKOUT_PAYLOAD, 'idempotencyKey': 'checkout-pix-only-0002'})
        self.assertEqual(res1.status_code, 201)
        self.assertEqual(res2.status_code, 201)
        o1, o2 = res1.json()['data']['order'], res2.json()['data']['order']
        self.assertEqual(o1['paymentMethod'], 'PIX')
        self.assertEqual(o2['paymentMethod'], 'PIX')
        self.assertNotEqual(o1['code'], o2['code'])
        self.assertRegex(o1['code'], r'^MYL-\d{14}-[0-9A-F]{6}$')

    def test_order_code_generator_has_random_suffix(self):
        codes = {_new_order_code() for _ in range(50)}
        self.assertEqual(len(codes), 50)


@override_settings(SECURE_SSL_REDIRECT=False)
class PixOnlyPaymentTests(PaymentsBase):
    def test_card_payment_is_rejected_before_any_reservation(self):
        with patch('apps.payments.gateways.mp_create_payment') as mp:
            res = self.client.post(
                f'/api/v1/checkout/orders/{self.order.id}/payments',
                data=json.dumps({'method': 'CARD', 'idempotencyKey': 'idem-card-123456', 'token': 'tok', 'paymentMethodId': 'visa'}),
                content_type='application/json', HTTP_SEC_FETCH_SITE='same-origin',
            )
        self.assertEqual(res.status_code, 400)
        self.assertEqual(res.json()['error']['code'], 'PAYMENT_METHOD_NOT_ALLOWED')
        mp.assert_not_called()
        self.assertEqual(Payment.objects.count(), 0)
        self.inv.refresh_from_db()
        self.assertEqual(self.inv.quantity_reserved, 0)

    def test_card_history_is_still_storable(self):
        # Histórico de cartão precisa caber no schema (preservação de pedidos antigos).
        now = timezone.now()
        p = Payment.objects.create(order=self.order, provider='MERCADOPAGO', method='CARD', status='PAID', amount_cents=1000,
                                   external_id='legacy-1', idempotency_key='legacy-card-1', generated_at=now, expires_at=now,
                                   paid_at=now, metadata=None, created_at=now, updated_at=now)
        self.assertEqual(Payment.objects.get(pk=p.pk).method, 'CARD')

    def test_invalid_enum_is_blocked_by_check_constraint(self):
        now = timezone.now()
        with self.assertRaises(IntegrityError), transaction.atomic():
            Payment.objects.create(order=self.order, provider='MERCADOPAGO', method='BOLETO', status='PENDING', amount_cents=1000,
                                   generated_at=now, expires_at=now, created_at=now, updated_at=now)

    def test_provider_external_id_is_unique(self):
        now = timezone.now()
        kw = dict(order=self.order, provider='MERCADOPAGO', method='PIX', status='PENDING', amount_cents=1000,
                  generated_at=now, expires_at=now, created_at=now, updated_at=now)
        Payment.objects.create(external_id='dup-1', **kw)
        Payment.objects.create(external_id=None, **kw)
        Payment.objects.create(external_id=None, **kw)  # NULL não conflita
        with self.assertRaises(IntegrityError), transaction.atomic():
            Payment.objects.create(external_id='dup-1', **kw)


class SeedCatalogTests(TestCase):
    def test_seed_is_idempotent_and_matches_storefront(self):
        call_command('seed_catalog', stdout=StringIO())
        self.assertEqual(Product.objects.count(), 6)
        self.assertEqual(Category.objects.count(), 3)
        self.assertEqual(Size.objects.count(), 3)
        self.assertEqual(ProductVariant.objects.count(), 18)
        self.assertEqual(Inventory.objects.count(), 0)  # sem --stock não cria estoque
        lua = Product.objects.get(external_key='vestido-lua')
        self.assertEqual((lua.price_pix_cents, lua.section, lua.slug), (10000, 'DROP', 'vestido-lua'))

        call_command('seed_catalog', '--stock', '4', stdout=StringIO())
        call_command('seed_catalog', '--stock', '9', stdout=StringIO())  # não sobrescreve estoque existente
        self.assertEqual(Product.objects.count(), 6)
        self.assertEqual(Inventory.objects.count(), 18)
        self.assertEqual(set(Inventory.objects.values_list('quantity_on_hand', flat=True)), {4})
        self.assertEqual(InventoryMovement.objects.filter(type='IN').count(), 18)

    def test_dry_run_writes_nothing(self):
        out = StringIO()
        call_command('seed_catalog', '--dry-run', '--stock', '2', stdout=out)
        self.assertIn('DRY-RUN', out.getvalue())
        self.assertEqual(Product.objects.count(), 0)


class CreateAdminTests(TestCase):
    PASSWORD = 'SenhaForte123'

    def test_create_admin_from_env_password(self):
        with patch.dict(os.environ, {'MYLLER_ADMIN_PASSWORD': self.PASSWORD}):
            call_command('create_admin', '--email', 'Dona@Exemplo.com', '--name', 'Dona', stdout=StringIO())
        admin = AdminUser.objects.get()
        self.assertEqual(admin.email, 'dona@exemplo.com')
        self.assertEqual(admin.role, 'ADMIN')
        self.assertTrue(verify_password(self.PASSWORD, admin.password_hash))
        self.assertNotIn(self.PASSWORD, admin.password_hash)

    def test_weak_password_and_duplicate_are_rejected(self):
        with patch.dict(os.environ, {'MYLLER_ADMIN_PASSWORD': 'fraca'}):
            with self.assertRaises(CommandError):
                call_command('create_admin', '--email', 'a@b.com', '--name', 'A', stdout=StringIO())
        with patch.dict(os.environ, {'MYLLER_ADMIN_PASSWORD': self.PASSWORD}):
            call_command('create_admin', '--email', 'a@b.com', '--name', 'A', stdout=StringIO())
            with self.assertRaises(CommandError):
                call_command('create_admin', '--email', 'a@b.com', '--name', 'A', stdout=StringIO())
            call_command('create_admin', '--email', 'a@b.com', '--name', 'A', '--reset-password', stdout=StringIO())
        self.assertEqual(AdminUser.objects.count(), 1)


class MigrationsTests(TestCase):
    def test_models_and_migrations_are_in_sync(self):
        out = StringIO()
        try:
            call_command('makemigrations', '--check', '--dry-run', stdout=out, stderr=out)
        except SystemExit:
            self.fail('Há alterações de model sem migration:\n' + out.getvalue())

    def test_all_store_models_are_managed(self):
        from django.apps import apps
        for model in apps.get_models():
            if model.__module__.startswith('apps.'):
                self.assertTrue(model._meta.managed, f'{model.__name__} deveria ser managed=True')
