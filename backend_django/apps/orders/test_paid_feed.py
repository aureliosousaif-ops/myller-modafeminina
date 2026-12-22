"""Alerta de pedido novo pago no painel."""
from datetime import timedelta

from django.conf import settings
from django.test import Client
from django.utils import timezone

from apps.accounts.models import AdminUser
from apps.accounts.security import create_admin_session_token, hash_password

from .models import Order, OrderEvent
from .test_pickup import PickupBase


class PaidFeedTests(PickupBase):
    def _admin(self, role='ADMIN'):
        now = timezone.now()
        admin = AdminUser.objects.create(name=role.title(), email=f'{role.lower()}@feed.local', password_hash=hash_password('Senha12345678'),
                                         role=role, is_active=True, created_at=now, updated_at=now)
        c = Client(HTTP_HOST='localhost')
        c.cookies[settings.ADMIN_SESSION_COOKIE] = create_admin_session_token(admin)
        return c

    def _feed(self, c, since):
        return c.get('/api/v1/admin/orders/paid-feed', {'since': since.isoformat()})

    def test_new_paid_order_appears_once(self):
        self._enable()
        self._pickup_order()
        c = self._admin()
        before = timezone.now() - timedelta(seconds=1)
        self.assertEqual(self._feed(c, before).json()['data']['items'], [])  # ainda não pago
        order = Order.objects.get()
        order.payment_status, order.status = 'PAID', 'PAID'
        order.save()
        data = self._feed(c, before).json()['data']
        self.assertEqual([i['code'] for i in data['items']], [order.code])
        self.assertEqual(data['items'][0]['deliveryMethod'], 'PICKUP')
        self.assertEqual(data['toHandle'], 1)
        # Depois de visto, mudar a etapa não repete o alerta.
        seen = timezone.now()
        order.status = 'PICKING'
        order.save()
        data = self._feed(c, seen).json()['data']
        self.assertEqual(data['items'], [])
        self.assertEqual(data['toHandle'], 0)
        self.assertTrue(OrderEvent.objects.filter(order=order, payment_status='PAID').exists())

    def test_requires_admin(self):
        res = Client(HTTP_HOST='localhost').get('/api/v1/admin/orders/paid-feed')
        self.assertIn(res.status_code, (401, 403))

    def test_bad_since_is_ignored(self):
        res = self._admin().get('/api/v1/admin/orders/paid-feed', {'since': 'ontem'})
        self.assertEqual(res.status_code, 200)
        self.assertEqual(res.json()['data']['items'], [])
