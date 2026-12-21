"""Favoritos da cliente e histórico (linha do tempo) do pedido."""
import json

from django.conf import settings
from django.test import Client, override_settings

from apps.accounts.models import AdminUser
from apps.accounts.security import create_admin_session_token, hash_password
from apps.catalog.models import Product
from apps.customers.models import Favorite

from .models import Order, OrderEvent
from .test_coupons import SAME, CouponCheckoutBase, _now


@override_settings(SECURE_SSL_REDIRECT=False)
class FavoritesTests(CouponCheckoutBase):
    def _put(self, key, client=None):
        return (client or self.client).put(f'/api/v1/store/me/favorites/{key}', content_type='application/json', **SAME)

    def test_requires_login(self):
        anon = self._client_for(None)
        self.assertEqual(anon.get('/api/v1/store/me/favorites').status_code, 401)
        self.assertEqual(self._put('vestido-lua', client=anon).status_code, 401)

    def test_add_list_remove(self):
        self.assertEqual(self._put('vestido-lua').status_code, 200)
        self.assertEqual(self._put('vestido-lua').status_code, 200)  # idempotente
        self.assertEqual(Favorite.objects.filter(customer=self.ana).count(), 1)
        res = self.client.get('/api/v1/store/me/favorites')
        self.assertEqual(res.json()['data']['keys'], ['vestido-lua'])
        self.assertEqual(res['Cache-Control'], 'no-store')
        res = self.client.delete('/api/v1/store/me/favorites/vestido-lua', **SAME)
        self.assertEqual(res.status_code, 200)
        self.assertFalse(Favorite.objects.exists())

    def test_favorites_are_private_per_customer(self):
        self._put('vestido-lua')
        bia = self._client_for(self._customer('bia@test.com', 'Bia'))
        self.assertEqual(bia.get('/api/v1/store/me/favorites').json()['data']['keys'], [])

    def test_unknown_or_inactive_product(self):
        self.assertEqual(self._put('nao-existe').status_code, 404)
        Product.objects.filter(external_key='vestido-lua').update(is_active=False)
        self.assertEqual(self._put('vestido-lua').status_code, 404)

    def test_untrusted_origin_is_refused(self):
        res = self.client.put('/api/v1/store/me/favorites/vestido-lua', content_type='application/json', HTTP_ORIGIN='https://evil.example')
        self.assertEqual(res.status_code, 403)
        self.assertFalse(Favorite.objects.exists())


@override_settings(SECURE_SSL_REDIRECT=False)
class OrderHistoryTests(CouponCheckoutBase):
    def setUp(self):
        super().setUp()
        now = _now()
        admin = AdminUser.objects.create(email='gerente@test.com', name='Gerente', role='MANAGER', password_hash=hash_password('x' * 12), is_active=True, created_at=now, updated_at=now)
        self.admin = Client(HTTP_HOST='localhost')
        self.admin.cookies[settings.ADMIN_SESSION_COOKIE] = create_admin_session_token(admin)

    def _detail(self, order):
        return self.client.get(f'/api/v1/store/me/orders/{order.id}').json()['data']['order']

    def _patch(self, order, body):
        return self.admin.patch(f'/api/v1/admin/orders/{order.id}/status', data=json.dumps(body), content_type='application/json', **SAME)

    def test_events_follow_the_order_lifecycle(self):
        self.assertEqual(self._order().status_code, 201)
        order = Order.objects.get()
        self.assertEqual(OrderEvent.objects.filter(order=order).count(), 1)  # criação
        Order.objects.filter(id=order.id).update(status='PENDING', shipping_cents=1000, total_cents=order.subtotal_cents + 1000)
        Order.objects.filter(id=order.id).update(status='PAID', payment_status='PAID')
        Order.objects.filter(id=order.id).update(updated_at=_now())  # sem mudança de status: sem evento
        order.refresh_from_db()
        self.assertEqual(self._patch(order, {'status': 'PICKING'}).status_code, 200)
        res = self._patch(order, {'status': 'SHIPPED', 'trackingCode': 'qb123456789br'})
        self.assertEqual(res.status_code, 200)

        data = self._detail(order)
        labels = [e['label'] for e in data['timeline']]
        self.assertEqual(labels, ['Pedido feito', 'Frete calculado, aguardando o pagamento', 'Pagamento aprovado', 'Em separação', 'Pedido enviado'])
        self.assertEqual(data['trackingCode'], 'QB123456789BR')
        self.assertEqual(data['progress']['current'], 2)  # Enviado
        self.assertEqual(data['statusLabel'], 'Pedido enviado')
        self.assertNotIn('adminNote', data)
        admin_view = self.admin.get(f'/api/v1/admin/orders/{order.id}').json()['data']['order']
        self.assertEqual(len(admin_view['events']), 5)
        self.assertEqual(admin_view['trackingCode'], 'QB123456789BR')

    def test_order_list_has_thumbnails_and_profile_has_join_date(self):
        self.assertEqual(self._order().status_code, 201)
        with self.assertNumQueries(5):  # sessão (2) + pedidos + itens + imagens, sem consulta por pedido
            items = self.client.get('/api/v1/store/me/orders').json()['data']['items']
        order = Order.objects.get()
        self.assertEqual(items[0]['itemsCount'], sum(order.items.values_list('quantity', flat=True)))
        self.assertTrue(items[0]['preview'][0]['name'])
        self.assertTrue(items[0]['preview'][0]['imageUrl'])
        self.assertTrue(self.client.get('/api/v1/store/auth/me').json()['data']['customer']['createdAt'])

    def test_invalid_tracking_code(self):
        self._order()
        order = Order.objects.get()
        Order.objects.filter(id=order.id).update(status='PICKING')
        res = self._patch(order, {'status': 'SHIPPED', 'trackingCode': '<script>'})
        self.assertEqual(res.status_code, 400)
        order.refresh_from_db()
        self.assertEqual(order.status, 'PICKING')

    def test_payment_failure_and_cancel_labels(self):
        self._order()
        order = Order.objects.get()
        Order.objects.filter(id=order.id).update(status='PENDING')
        Order.objects.filter(id=order.id).update(payment_status='EXPIRED')
        order.refresh_from_db()
        self.assertEqual(self._patch(order, {'status': 'CANCELED'}).status_code, 200)
        data = self._detail(order)
        labels = [e['label'] for e in data['timeline']]
        self.assertIn('O PIX expirou sem pagamento', labels)
        self.assertEqual(labels[-1], 'Pedido cancelado')
        self.assertTrue(data['progress']['canceled'])

    def test_legacy_order_without_events_still_has_timeline(self):
        self._order()
        order = Order.objects.get()
        OrderEvent.objects.all().delete()
        Order.objects.filter(id=order.id).update(updated_at=_now())
        labels = [e['label'] for e in self._detail(order)['timeline']]
        self.assertEqual(labels, ['Pedido feito'])

    def test_legacy_order_keeps_creation_time_and_first_change(self):
        self._order()
        order = Order.objects.get()
        OrderEvent.objects.all().delete()
        Order.objects.filter(id=order.id).update(status='PENDING')
        timeline = self._detail(order)['timeline']
        self.assertEqual([e['label'] for e in timeline], ['Pedido feito', 'Frete calculado, aguardando o pagamento'])
        self.assertEqual(timeline[0]['at'], order.created_at.isoformat())

    def test_other_customer_cannot_see_history(self):
        self._order()
        order = Order.objects.get()
        bia = self._client_for(self._customer('bia@test.com', 'Bia'))
        self.assertEqual(bia.get(f'/api/v1/store/me/orders/{order.id}').status_code, 404)
