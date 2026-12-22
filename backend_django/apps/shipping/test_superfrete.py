"""SuperFrete: cotação, escolha no checkout, soma no pedido, etiqueta, carteira, webhook e rastreio.

Todas as chamadas à SuperFrete são simuladas com as respostas da documentação oficial: nenhuma
cobrança real e nenhuma etiqueta real.
"""
import hashlib
import hmac
import json
import os
from datetime import timedelta
from unittest import mock

from django.conf import settings
from django.test import Client, override_settings
from django.utils import timezone

from apps.accounts.models import AdminUser
from apps.accounts.security import create_admin_session_token, hash_password
from apps.catalog.models import Product
from apps.orders.models import DeliveryEvent, Order
from apps.orders.test_coupons import ADDRESS, SAME, CouponCheckoutBase
from apps.shipping import tracking
from apps.shipping.models import Shipment, ShippingWebhookEvent
from apps.shipping.providers.base import ProviderError
from apps.shipping.test_integrations import FakeHttp

TOKEN = "sf-token-de-teste-sandbox-0001"
SECRET = "segredo-webhook-de-teste"
ENV = {
    "STORE_ORIGIN_CEP": "77750-000",
    "SUPERFRETE_ENVIRONMENT": "sandbox",
    "SUPERFRETE_SANDBOX_TOKEN": TOKEN,
    "SUPERFRETE_SANDBOX_WEBHOOK_SECRET": SECRET,
    "SUPERFRETE_USER_AGENT": "MYLLER Loja (suporte@example.com)",
    "MELHORENVIO_SENDER_NAME": "Loja Teste", "MELHORENVIO_SENDER_ADDRESS": "Avenida Brasil", "MELHORENVIO_SENDER_NUMBER": "",
    "MELHORENVIO_SENDER_DISTRICT": "Centro", "MELHORENVIO_SENDER_CITY": "Couto Magalhães", "MELHORENVIO_SENDER_STATE": "TO",
    "MELHORENVIO_SENDER_PHONE": "63999990000",
    # integrações antigas sem configuração: não podem ser chamadas
    "MELHORENVIO_ACCESS_TOKEN": "", "CORREIOS_ACCESS_CODE": "",
}
SF_ID = "r8p3dhqjn4I0tBpnvkpU"
PKG = [{"price": 18.9, "discount": "5.59", "format": "box", "dimensions": {"height": "4", "width": "25", "length": "30"},
        "weight": "0.4", "insurance_value": 0}]
SF_QUOTE = [
    {"id": 1, "name": "PAC", "price": 18.9, "discount": "5.59", "currency": "R$", "delivery_time": 8,
     "delivery_range": {"min": 7, "max": 8}, "packages": PKG, "company": {"id": 1, "name": "Correios"}, "has_error": False},
    {"id": 2, "name": "SEDEX", "price": 31.4, "discount": "9.10", "currency": "R$", "delivery_time": 3,
     "delivery_range": {"min": 2, "max": 3}, "packages": PKG, "company": {"id": 1, "name": "Correios"}, "has_error": False},
    {"id": 17, "name": "Mini Envios", "error": "Serviço indisponível para o trecho.", "company": {"id": 1, "name": "Correios"}},
    {"id": 3, "name": "JADLOG.PACKAGE", "price": 22.1, "delivery_time": 6, "delivery_range": {"min": 5, "max": 6},
     "packages": PKG, "company": {"id": 2, "name": "Jadlog"}, "has_error": False},
]


def signed(body):
    return hmac.new(SECRET.encode(), body, hashlib.sha256).hexdigest()


@override_settings(SECURE_SSL_REDIRECT=False)
class SuperFreteBase(CouponCheckoutBase):
    def setUp(self):
        super().setUp()
        Product.objects.filter(id=self.product.id).update(weight_grams=400, length_cm=30, width_cm=25, height_cm=4)
        env = mock.patch.dict(os.environ, ENV)
        env.start()
        self.addCleanup(env.stop)
        self.sf = FakeHttp({"/api/v0/calculator": (200, SF_QUOTE)})
        self.legacy = FakeHttp({})
        for target, fake in (("apps.shipping.providers.superfrete.http_json", self.sf),
                             ("apps.shipping.providers.melhorenvio.http_json", self.legacy),
                             ("apps.shipping.providers.correios.http_json", self.legacy)):
            p = mock.patch(target, fake)
            p.start()
            self.addCleanup(p.stop)
        self.admins = {}
        now = timezone.now()
        for role in ("ADMIN", "MANAGER", "OPERATOR"):
            admin = AdminUser.objects.create(email=f"{role.lower()}@sf.com", name=f"Pessoa {role}", role=role,
                                             password_hash=hash_password("x" * 12), is_active=True, created_at=now, updated_at=now)
            c = Client(HTTP_HOST="localhost")
            c.cookies[settings.ADMIN_SESSION_COOKIE] = create_admin_session_token(admin)
            self.admins[role] = c

    def _quote(self, cep="01001-000", qty=1, client=None):
        body = {"cep": cep, "items": self._items(qty)}
        return (client or self.client).post("/api/v1/checkout/shipping-quotes", data=json.dumps(body), content_type="application/json", **SAME)

    def _order(self, quote_id, key, extra=None):
        payload = {"customer": {"fullName": "Ana Souza", "phone": "11999999999"}, "shippingAddress": ADDRESS, "items": self._items(1),
                   "idempotencyKey": key + "-idem", "shippingQuoteId": quote_id, "shippingOptionKey": key, **(extra or {})}
        return self.client.post("/api/v1/checkout/orders", data=json.dumps(payload), content_type="application/json", **SAME)

    def _paid_order(self, key="SUPERFRETE:1"):
        qid = self._quote().json()["data"]["quoteId"]
        self.assertEqual(self._order(qid, key).status_code, 201)
        order = Order.objects.get()
        Order.objects.filter(id=order.id).update(status="PAID", payment_status="PAID")
        order.refresh_from_db()
        return order

    def _admin(self, path, body=None, role="ADMIN", method="post"):
        return getattr(self.admins[role], method)(f"/api/v1/admin/orders/{self.order.id}/{path}", data=json.dumps(body or {}),
                                                  content_type="application/json", **SAME)

    def _hook(self, event, data, signature=None):
        body = json.dumps({"event": event, "data": {"id": SF_ID, "order_id": SF_ID, **data}}).encode()
        return Client(HTTP_HOST="localhost").post("/api/v1/shipping/superfrete/webhook", data=body, content_type="application/json",
                                                  HTTP_X_ME_SIGNATURE=signature if signature is not None else signed(body))


class QuoteTests(SuperFreteBase):
    def test_quote_valid_cep_lists_services_with_price_and_deadline(self):
        res = self._quote()
        self.assertEqual(res.status_code, 200, res.content)
        data = res.json()["data"]
        self.assertEqual(data["providers"], {"SUPERFRETE": "ok"})
        by_key = {o["key"]: o for o in data["options"]}
        self.assertEqual(set(by_key), {"SUPERFRETE:1", "SUPERFRETE:2", "SUPERFRETE:3"})  # Mini Envios com erro fica de fora
        self.assertEqual(by_key["SUPERFRETE:1"]["priceCents"], 1890)
        self.assertEqual(by_key["SUPERFRETE:1"]["deliveryDays"], {"min": 7, "max": 8})
        self.assertEqual(by_key["SUPERFRETE:2"]["carrier"], "Correios")
        self.assertIn("cheapest", by_key["SUPERFRETE:1"]["tags"])
        self.assertIn("fastest", by_key["SUPERFRETE:2"]["tags"])
        # requisição conforme o contrato oficial, com token só no cabeçalho
        method, url, headers, body = self.sf.calls[0]
        self.assertEqual((method, url), ("POST", "https://sandbox.superfrete.com/api/v0/calculator"))
        self.assertEqual(headers["Authorization"], f"Bearer {TOKEN}")
        self.assertIn("@", headers["User-Agent"])
        self.assertEqual(body["from"], {"postal_code": "77750000"})
        self.assertEqual(body["to"], {"postal_code": "01001000"})
        self.assertEqual(body["products"], [{"quantity": 1, "height": 4, "width": 25, "length": 30, "weight": 0.4}])
        self.assertEqual(body["services"], "1,2,17,3,31")
        self.assertNotIn(TOKEN, res.content.decode())
        self.assertEqual(len(self.legacy.calls), 0)  # Melhor Envio e Correios diretos fora do fluxo

    def test_invalid_cep(self):
        self.assertEqual(self._quote(cep="123").status_code, 400)
        self.assertEqual(len(self.sf.calls), 0)

    def test_product_without_measures_is_not_quoted(self):
        Product.objects.filter(id=self.product.id).update(weight_grams=None)
        res = self._quote()
        self.assertEqual(res.status_code, 409)
        self.assertEqual(res.json()["error"]["code"], "MISSING_MEASURES")
        self.assertEqual(len(self.sf.calls), 0)

    def test_no_service_for_route(self):
        self.sf.routes["/api/v0/calculator"] = (400, {"message": "Ocorreu um ou mais erros.",
                                                      "errors": {"freight.calculator.no_result": ["Nenhum frete válido encontrado para esse serviço."]}})
        data = self._quote().json()["data"]
        self.assertEqual(data["options"], [])
        self.assertTrue(data["manualFallback"])

    def test_temporary_api_failure_and_bad_token(self):
        self.sf.routes["/api/v0/calculator"] = ProviderError("SuperFrete indisponível no momento.")
        data = self._quote().json()["data"]
        self.assertEqual((data["providers"]["SUPERFRETE"], data["options"]), ("unavailable", []))
        self.sf.routes["/api/v0/calculator"] = (401, {"message": "Token inválida!", "error": "Token inválida!"})
        self.assertEqual(self._quote().json()["data"]["providers"]["SUPERFRETE"], "unavailable")

    def test_disabled_or_without_token_is_skipped(self):
        with mock.patch.dict(os.environ, {"SUPERFRETE_SANDBOX_TOKEN": ""}):
            data = self._quote().json()["data"]
        self.assertEqual(data["providers"]["SUPERFRETE"], "not_configured")
        self.assertEqual(len(self.sf.calls), 0)


class CheckoutTests(SuperFreteBase):
    def test_selected_freight_is_saved_and_added_to_total(self):
        qid = self._quote().json()["data"]["quoteId"]
        # preço enviado pelo navegador é ignorado
        res = self._order(qid, "SUPERFRETE:2", extra={"shippingCents": 1, "totalCents": 1})
        self.assertEqual(res.status_code, 201, res.content)
        order = Order.objects.get()
        self.assertEqual(order.shipping_cents, 3140)
        self.assertEqual(order.total_cents, self.price + 3140)  # produtos + frete numa única cobrança
        self.assertEqual((order.carrier, order.shipping_service), ("CORREIOS", "SEDEX"))
        shipment = Shipment.objects.get(order=order)
        self.assertEqual((shipment.provider, shipment.service_id, shipment.price_cents, shipment.label_status),
                         ("SUPERFRETE", "2", 3140, "NONE"))
        detail = self.client.get(f"/api/v1/checkout/orders/{order.id}").json()["data"]["order"]
        self.assertTrue(detail["canPay"])

    def test_manipulated_choice_is_refused(self):
        qid = self._quote().json()["data"]["quoteId"]
        for key in ("SUPERFRETE:17", "SUPERFRETE:999", "MELHOR_ENVIO:1"):
            self.assertEqual(self._order(qid, key).status_code, 409, key)
        self.assertFalse(Order.objects.exists())


class LabelTests(SuperFreteBase):
    def setUp(self):
        super().setUp()
        self.order = self._paid_order()
        self.sf.routes.update({
            "/api/v0/cart": (200, {"id": SF_ID, "protocol": SF_ID, "price": 18.9, "self_tracking": "", "status": "pending", "tags": []}),
            "/api/v0/checkout": (200, {"success": True, "purchase": {"status": "paid", "orders": [
                {"id": SF_ID, "price": 18.9, "service_id": 1, "tracking": "", "print": {"url": "https://sandbox.superfrete.com/_etiqueta/pdf/x"}}]}}),
            "/api/v0/tag/print": (200, {"url": "https://sandbox.superfrete.com/_etiqueta/pdf/abc"}),
        })

    def test_label_not_allowed_before_payment(self):
        Order.objects.filter(id=self.order.id).update(status="PENDING", payment_status="PENDING")
        res = self._admin("shipment/label", {"recipientDocument": "52998224725"})
        self.assertEqual(res.json()["error"]["code"], "ORDER_NOT_READY")
        self.assertEqual(self.sf.count("/api/v0/cart"), 0)

    def test_full_flow_create_pay_print_without_duplicates(self):
        self.assertEqual(self._admin("shipment/label", {"recipientDocument": "123"}).status_code, 400)
        res = self._admin("shipment/label", {"recipientDocument": "529.982.247-25"})
        self.assertEqual(res.status_code, 200, res.content)
        shipment = Shipment.objects.get(order=self.order)
        self.assertEqual((shipment.label_status, shipment.label_price_cents, shipment.provider_order_id), ("IN_CART", 1890, SF_ID))
        cart = next(b for m, u, h, b in self.sf.calls if u.endswith("/api/v0/cart"))
        self.assertEqual(cart["service"], 1)
        self.assertEqual(cart["to"]["document"], "52998224725")
        self.assertEqual(cart["to"]["postal_code"], "01001000")
        self.assertEqual(cart["from"]["postal_code"], "77750000")
        self.assertEqual(cart["volumes"], {"height": 4.0, "width": 25.0, "length": 30.0, "weight": 0.4})
        self.assertEqual(cart["options"]["tags"], [{"tag": self.order.code}])
        self.assertEqual(cart["products"][0]["quantity"], 1)
        # imprimir antes de pagar é recusado
        self.assertEqual(self._admin("shipment/label/print").status_code, 409)
        # repetir a criação não cria outra etiqueta
        self.assertEqual(self._admin("shipment/label", {"recipientDocument": "52998224725"}).status_code, 409)
        self.assertEqual(self.sf.count("/api/v0/cart"), 1)
        # pagamento exige o valor exibido
        self.assertEqual(self._admin("shipment/label/purchase", {"confirm": True, "confirmPriceCents": 100}).status_code, 409)
        self.assertEqual(self.sf.count("/api/v0/checkout"), 0)
        res = self._admin("shipment/label/purchase", {"confirm": True, "confirmPriceCents": 1890})
        self.assertEqual(res.status_code, 200, res.content)
        self.assertEqual(res.json()["data"]["delivery"]["shipment"]["labelStatus"], "PURCHASED")
        self.assertTrue(res.json()["data"]["delivery"]["shipment"]["labelPrintable"])
        self.assertEqual(next(b for m, u, h, b in self.sf.calls if u.endswith("/api/v0/checkout")), {"orders": [SF_ID]})
        # pagar de novo não chama a SuperFrete
        self.assertEqual(self._admin("shipment/label/purchase", {"confirm": True, "confirmPriceCents": 1890}).status_code, 409)
        self.assertEqual(self.sf.count("/api/v0/checkout"), 1)
        res = self._admin("shipment/label/print")
        self.assertEqual(res.json()["data"]["url"], "https://sandbox.superfrete.com/_etiqueta/pdf/abc")

    def test_insufficient_balance_blocks_shipping(self):
        self._admin("shipment/label", {"recipientDocument": "52998224725"})
        self.sf.routes["/api/v0/checkout"] = (409, {"message": "Sem saldo na carteira! Utilize o app para recarregar a carteira.",
                                                    "error": "Sem saldo na carteira!"})
        res = self._admin("shipment/label/purchase", {"confirm": True, "confirmPriceCents": 1890})
        self.assertEqual(res.status_code, 402)
        self.assertEqual(res.json()["error"]["code"], "INSUFFICIENT_BALANCE")
        shipment = Shipment.objects.get(order=self.order)
        self.assertEqual(shipment.label_status, "IN_CART")
        self.assertIn("saldo", shipment.last_error.lower())
        # não pode marcar como enviado sem etiqueta paga (movimentação e mudança de etapa)
        ev = self._admin("delivery/events", {"status": "SHIPPED"})
        self.assertEqual(ev.json()["error"]["code"], "LABEL_NOT_PAID")
        st = self.admins["ADMIN"].patch(f"/api/v1/admin/orders/{self.order.id}/status", data=json.dumps({"status": "PICKING"}),
                                        content_type="application/json", **SAME)
        self.assertEqual(st.status_code, 200, st.content)
        st = self.admins["ADMIN"].patch(f"/api/v1/admin/orders/{self.order.id}/status", data=json.dumps({"status": "SHIPPED"}),
                                        content_type="application/json", **SAME)
        self.assertEqual(st.json()["error"]["code"], "LABEL_NOT_PAID")
        self.order.refresh_from_db()
        self.assertNotEqual(self.order.status, "SHIPPED")
        errors = self.admins["ADMIN"].get("/api/v1/admin/shipping/shipments?filter=errors").json()["data"]["items"]
        self.assertEqual([i["code"] for i in errors], [self.order.code])

    def test_provider_error_and_network_failure(self):
        self.sf.routes["/api/v0/cart"] = (400, {"message": "Ocorreu um ou mais erros.",
                                                "errors": {"to.document": ["Campo CPF/CNPJ do destinatário é obrigatório."]}})
        res = self._admin("shipment/label", {"recipientDocument": "52998224725"})
        self.assertEqual(res.status_code, 502)
        self.assertIn("to.document", res.json()["error"]["message"])
        self.sf.routes["/api/v0/cart"] = ProviderError("SuperFrete indisponível no momento.")
        self.assertEqual(self._admin("shipment/label", {"recipientDocument": "52998224725"}).status_code, 502)
        self.assertEqual(Shipment.objects.get(order=self.order).label_status, "NONE")

    def test_remove_unpaid_label_and_permissions(self):
        self.assertEqual(self._admin("shipment/label", {"recipientDocument": "52998224725"}, role="OPERATOR").status_code, 403)
        self._admin("shipment/label", {"recipientDocument": "52998224725"})
        self.sf.routes["/api/v0/order/cancel"] = (200, {SF_ID: {"canceled": True}})
        self.assertEqual(self._admin("shipment/label", method="delete").status_code, 200)
        body = next(b for m, u, h, b in self.sf.calls if u.endswith("/order/cancel"))
        self.assertEqual(body["order"]["id"], SF_ID)
        shipment = Shipment.objects.get(order=self.order)
        self.assertEqual((shipment.label_status, shipment.provider_order_id), ("NONE", None))

    def test_shipments_lists_for_panel(self):
        items = self.admins["ADMIN"].get("/api/v1/admin/shipping/shipments?filter=awaiting").json()["data"]["items"]
        self.assertEqual([i["code"] for i in items], [self.order.code])
        self._admin("shipment/label", {"recipientDocument": "52998224725"})
        api = self.admins["ADMIN"]
        self.assertEqual(api.get("/api/v1/admin/shipping/shipments?filter=awaiting").json()["data"]["items"], [])
        self.assertEqual(len(api.get("/api/v1/admin/shipping/shipments?filter=in_progress").json()["data"]["items"]), 1)
        self.assertEqual(len(api.get("/api/v1/admin/shipping/shipments?filter=history").json()["data"]["items"]), 1)
        self.assertEqual(api.get("/api/v1/admin/shipping/shipments?filter=x").status_code, 400)
        self.assertEqual(Client(HTTP_HOST="localhost").get("/api/v1/admin/shipping/shipments").status_code, 401)


class WebhookAndTrackingTests(SuperFreteBase):
    def setUp(self):
        super().setUp()
        self.order = self._paid_order()
        Shipment.objects.filter(order=self.order).update(provider_order_id=SF_ID, label_status="IN_CART", label_price_cents=1890)

    def test_signature_is_required(self):
        self.assertEqual(self._hook("order.released", {"status": "released"}, signature="").status_code, 401)
        self.assertEqual(self._hook("order.released", {"status": "released"}, signature="0" * 64).status_code, 401)
        with mock.patch.dict(os.environ, {"SUPERFRETE_SANDBOX_WEBHOOK_SECRET": ""}):
            self.assertEqual(self._hook("order.released", {"status": "released"}).status_code, 401)
        self.assertEqual(Shipment.objects.get(order=self.order).label_status, "IN_CART")
        self.assertFalse(ShippingWebhookEvent.objects.exists())

    def test_events_update_order_idempotent_and_out_of_order(self):
        res = self._hook("order.generated", {"status": "generated", "tracking": "AB123456789BR"})
        self.assertEqual(res.json()["data"]["result"], "processed")
        shipment = Shipment.objects.get(order=self.order)
        self.order.refresh_from_db()
        self.assertEqual((shipment.label_status, self.order.tracking_code), ("GENERATED", "AB123456789BR"))
        # "released" chegou atrasado: não volta a situação
        self._hook("order.released", {"status": "released"})
        self.assertEqual(Shipment.objects.get(order=self.order).label_status, "GENERATED")
        # entregue antes do "postado": registra a postagem e a entrega
        self._hook("order.delivered", {"status": "delivered", "posted_at": "2026-12-19T10:00:00-03:00",
                                       "delivered_at": "2026-12-20T15:00:00-03:00", "tracking_url": "https://rastreio.example/AB123456789BR"})
        self.order.refresh_from_db()
        self.assertEqual((self.order.status, self.order.delivery_status), ("DELIVERED", "DELIVERED"))
        # repetido e postado atrasado: nada novo
        self.assertEqual(self._hook("order.delivered", {"status": "delivered"}).json()["data"]["result"], "duplicate")
        self._hook("order.posted", {"status": "posted", "posted_at": "2026-12-19T10:00:00-03:00"})
        statuses = list(DeliveryEvent.objects.filter(order=self.order).order_by("occurred_at").values_list("status", flat=True))
        self.assertEqual(statuses.count("SHIPPED"), 1)
        self.assertEqual(statuses.count("DELIVERED"), 1)
        # cancelamento depois da postagem é ignorado
        self._hook("order.cancelled", {"status": "cancelled"})
        self.assertEqual(Shipment.objects.get(order=self.order).label_status, "GENERATED")
        self.assertEqual(ShippingWebhookEvent.objects.filter(dedupe_key=f"order.delivered:{SF_ID}").count(), 1)
        # cliente acompanha com código de rastreio
        detail = self.client.get(f"/api/v1/store/me/orders/{self.order.id}").json()["data"]["order"]["delivery"]
        self.assertEqual(detail["trackingCode"], "AB123456789BR")
        self.assertEqual(detail["statusLabel"], "Entregue")

    def test_unknown_order_is_logged_without_changes(self):
        body = json.dumps({"event": "order.posted", "data": {"id": "outro", "status": "posted"}}).encode()
        res = Client(HTTP_HOST="localhost").post("/api/v1/shipping/superfrete/webhook", data=body, content_type="application/json",
                                                 HTTP_X_ME_SIGNATURE=signed(body))
        self.assertEqual(res.json()["data"]["result"], "unknown_order")

    def test_cancel_before_posting(self):
        self._hook("order.cancelled", {"status": "cancelled", "canceled_at": "2026-12-19T10:00:00-03:00"})
        shipment = Shipment.objects.get(order=self.order)
        self.assertEqual(shipment.label_status, "CANCELED")
        items = self.admins["ADMIN"].get("/api/v1/admin/shipping/shipments?filter=awaiting").json()["data"]["items"]
        self.assertEqual([i["code"] for i in items], [self.order.code])  # volta para "aguardando etiqueta"

    def test_recovery_by_polling_when_webhook_is_missing(self):
        Shipment.objects.filter(order=self.order).update(label_status="PURCHASED")
        self.assertIn(self.order.id, tracking.due_for_auto_sync())
        self.sf.routes[f"/api/v0/order/info/{SF_ID}"] = (200, {"id": SF_ID, "status": "posted", "tracking": "AB123456789BR",
                                                               "posted_at": "2026-12-19T10:00:00-03:00"})
        changed = tracking.sync_order(self.order.id, interval=timedelta(0))
        self.assertEqual(changed, 1)
        self.order.refresh_from_db()
        self.assertEqual((self.order.status, self.order.tracking_code), ("SHIPPED", "AB123456789BR"))
        tracking.sync_order(self.order.id, interval=timedelta(0))
        self.assertEqual(DeliveryEvent.objects.filter(order=self.order, status="SHIPPED").count(), 1)
        self.sf.routes[f"/api/v0/order/info/{SF_ID}"] = ProviderError("SuperFrete indisponível no momento.")
        with self.assertRaises(tracking.TrackingError):
            tracking.sync_order(self.order.id, interval=timedelta(0))


KEY = __import__("cryptography.fernet", fromlist=["Fernet"]).Fernet.generate_key().decode()


@override_settings(SETTINGS_ENCRYPTION_KEY=KEY)
class PanelTokenTests(SuperFreteBase):
    def setUp(self):
        super().setUp()
        from apps.shipping import config

        self.addCleanup(config.invalidate)

    def test_token_saved_on_panel_is_encrypted_used_and_never_returned(self):
        from apps.shipping.models import ShippingSetting

        panel_token = "sf-token-salvo-pelo-painel-9876"
        panel_secret = "segredo-webhook-do-painel"
        with mock.patch.dict(os.environ, {"SUPERFRETE_SANDBOX_TOKEN": "", "SUPERFRETE_SANDBOX_WEBHOOK_SECRET": ""}):
            res = self.admins["ADMIN"].put("/api/v1/admin/shipping/settings/integrations/superfrete", data=json.dumps({
                "environment": "sandbox", "userAgent": "MYLLER (dev@example.com)", "enabled": True,
                "sandboxToken": panel_token, "sandboxWebhookSecret": panel_secret}), content_type="application/json", **SAME)
            self.assertEqual(res.status_code, 200, res.content)
            body = res.content.decode()
            self.assertNotIn(panel_token, body)
            self.assertNotIn(panel_secret, body)
            sf = res.json()["data"]["superfrete"]
            self.assertEqual((sf["secrets"]["sandboxToken"]["source"], sf["secrets"]["sandboxToken"]["hint"]), ("panel", "••••9876"))
            row = ShippingSetting.objects.get(scope="SUPERFRETE")
            self.assertNotIn(panel_token, json.dumps(row.secrets_enc))
            self.assertNotIn(panel_token, json.dumps(row.values))
            # usado na cotação
            self.assertEqual(self._quote().status_code, 200)
            self.assertEqual(self.sf.calls[-1][2]["Authorization"], f"Bearer {panel_token}")
            # webhook assinado com o segredo do painel
            raw = json.dumps({"event": "order.released", "data": {"id": "x", "status": "released"}}).encode()
            ok = Client(HTTP_HOST="localhost").post("/api/v1/shipping/superfrete/webhook", data=raw, content_type="application/json",
                                                    HTTP_X_ME_SIGNATURE=hmac.new(panel_secret.encode(), raw, hashlib.sha256).hexdigest())
            self.assertEqual(ok.status_code, 200)
            # salvar sem o campo mantém o token; remover apaga
            self.admins["ADMIN"].put("/api/v1/admin/shipping/settings/integrations/superfrete", data=json.dumps({
                "environment": "sandbox", "userAgent": "MYLLER (dev@example.com)", "enabled": True}), content_type="application/json", **SAME)
            self.assertTrue(self.admins["ADMIN"].get("/api/v1/admin/shipping/settings").json()["data"]["superfrete"]["secrets"]["sandboxToken"]["set"])
            gone = self.admins["ADMIN"].put("/api/v1/admin/shipping/settings/integrations/superfrete", data=json.dumps({
                "environment": "sandbox", "userAgent": "MYLLER (dev@example.com)", "clearSecrets": ["sandboxToken"]}),
                content_type="application/json", **SAME)
            self.assertFalse(gone.json()["data"]["superfrete"]["secrets"]["sandboxToken"]["set"])
            # gerente não salva credencial
            self.assertEqual(self.admins["MANAGER"].put("/api/v1/admin/shipping/settings/integrations/superfrete",
                                                        data=json.dumps({"sandboxToken": "x" * 20}), content_type="application/json",
                                                        **SAME).status_code, 403)


class PanelTests(SuperFreteBase):
    def test_account_status_never_shows_token(self):
        self.sf.routes["/api/v0/user"] = (200, {"id": "u1", "firstname": "Loja", "lastname": "Teste", "document": "00000000000",
                                                "balance": 0, "limits": {"shipments": 100, "shipments_available": 99}})
        res = self.admins["ADMIN"].get("/api/v1/admin/shipping/superfrete/account")
        data = res.json()["data"]
        self.assertEqual((data["connection"], data["account"]["balanceCents"]), ("ok", 0))
        self.assertIn("sem saldo", data["message"].lower())
        self.assertNotIn("00000000000", res.content.decode())
        settings_res = self.admins["ADMIN"].get("/api/v1/admin/shipping/settings")
        sf = settings_res.json()["data"]["superfrete"]
        self.assertTrue(sf["token"]["set"])
        self.assertEqual(sf["token"]["hint"], "••••0001")
        for content in (res.content.decode(), settings_res.content.decode()):
            self.assertNotIn(TOKEN, content)
            self.assertNotIn(SECRET, content)

    def test_settings_environment_and_toggle(self):
        api = self.admins["ADMIN"]
        res = api.put("/api/v1/admin/shipping/settings/integrations/superfrete",
                      data=json.dumps({"environment": "production", "userAgent": "MYLLER (dev@example.com)", "services": "1,2", "enabled": True}),
                      content_type="application/json", **SAME)
        self.assertEqual(res.status_code, 200, res.content)
        sf = res.json()["data"]["superfrete"]
        self.assertEqual(sf["environment"], "production")
        self.assertFalse(sf["token"]["set"])  # produção sem SUPERFRETE_TOKEN
        self.assertIn("Token da SuperFrete (produção)", sf["missing"])
        bad = api.put("/api/v1/admin/shipping/settings/integrations/superfrete", data=json.dumps({"services": "1,99"}),
                      content_type="application/json", **SAME)
        self.assertEqual(bad.status_code, 400)
        api.put("/api/v1/admin/shipping/settings/integrations/superfrete",
                data=json.dumps({"environment": "sandbox", "userAgent": "MYLLER (dev@example.com)", "services": "1,2", "enabled": False}),
                content_type="application/json", **SAME)
        self.assertEqual(self._quote().json()["data"]["providers"]["SUPERFRETE"], "disabled")
        self.assertEqual(self.admins["MANAGER"].put("/api/v1/admin/shipping/settings/integrations/superfrete", data="{}",
                                                    content_type="application/json", **SAME).status_code, 403)
