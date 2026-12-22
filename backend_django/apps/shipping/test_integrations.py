"""Fluxo LEGADO (Melhor Envio + Correios diretos): cotação, comparação, escolha, etiqueta, rastreio.

Esses integradores saíram do fluxo ativo (a SuperFrete os substituiu, veja test_superfrete.py), mas o
código continua para pedidos antigos; aqui eles são religados só dentro do teste.

Todas as chamadas externas são simuladas: nenhuma etiqueta real é comprada.
"""
import base64
import hashlib
import hmac
import json
import os
from datetime import timedelta
from unittest import mock

from django.conf import settings
from django.core.cache import cache
from django.test import Client, override_settings
from django.utils import timezone

from apps.accounts.models import AdminUser
from apps.accounts.security import create_admin_session_token, hash_password
from apps.catalog.models import Product
from apps.orders.models import DeliveryEvent, Order
from apps.orders.test_coupons import ADDRESS, SAME, CouponCheckoutBase
from apps.shipping import quotes, tracking
from apps.shipping.models import Shipment, ShippingQuote
from apps.shipping.providers.base import ProviderError, ShippingOption

ENV = {
    "STORE_ORIGIN_CEP": "01310-100",
    "MELHORENVIO_ENVIRONMENT": "sandbox",
    "MELHORENVIO_ACCESS_TOKEN": "token-de-teste",
    "MELHORENVIO_USER_AGENT": "MYLLER Testes (suporte@example.com)",
    "MELHORENVIO_CLIENT_SECRET": "segredo-de-teste",
    "MELHORENVIO_SENDER_NAME": "Loja Teste", "MELHORENVIO_SENDER_COMPANY_DOCUMENT": "00000000000191",
    "MELHORENVIO_SENDER_ADDRESS": "Av. Teste", "MELHORENVIO_SENDER_NUMBER": "100", "MELHORENVIO_SENDER_DISTRICT": "Centro",
    "MELHORENVIO_SENDER_CITY": "São Paulo", "MELHORENVIO_SENDER_STATE": "SP",
    "CORREIOS_ENVIRONMENT": "homologacao", "CORREIOS_USERNAME": "usuario-teste", "CORREIOS_ACCESS_CODE": "codigo-teste",
    "CORREIOS_POSTCARD": "0000000000", "CORREIOS_SERVICES": "03298:PAC,03220:SEDEX",
}
ME_QUOTE = [
    {"id": 1, "name": "PAC", "price": "30.00", "custom_price": "28.50", "custom_delivery_time": 9,
     "custom_delivery_range": {"min": 8, "max": 9}, "company": {"id": 1, "name": "Correios"},
     "packages": [{"format": "box", "dimensions": {"height": 4, "width": 25, "length": 30}, "weight": "0.40", "insurance_value": "189.90"}]},
    {"id": 3, "name": ".Package", "custom_price": "22.10", "custom_delivery_range": {"min": 5, "max": 6},
     "company": {"id": 2, "name": "Jadlog"}, "packages": [{"dimensions": {"height": 4, "width": 25, "length": 30}, "weight": "0.40"}]},
    {"id": 17, "name": "Mini Envios", "error": "Serviço indisponível para o trecho."},
]


class FakeHttp:
    """Responde por trecho da URL. Guarda as chamadas para conferência."""

    def __init__(self, routes):
        self.routes = routes
        self.calls = []

    def __call__(self, method, url, headers=None, body=None, timeout=None, provider=None):
        self.calls.append((method, url, headers or {}, body))
        for needle, answer in self.routes.items():
            if needle in url:
                if isinstance(answer, Exception):
                    raise answer
                return answer(method, url, body) if callable(answer) else answer
        return 404, None

    def count(self, needle):
        return sum(1 for _m, url, _h, _b in self.calls if needle in url)


def correios_routes(pac="19,90", sedex="35,40", pac_days=7, sedex_days=2):
    def price(method, url, body):
        if "/03298?" in url:
            return 200, {"coProduto": "03298", "pcFinal": pac}
        return 200, {"coProduto": "03220", "pcFinal": sedex}

    def deadline(method, url, body):
        return 200, {"prazoEntrega": pac_days if "/03298?" in url else sedex_days}

    return {
        "/token/v1/autentica/cartaopostagem": (201, {"token": "tok", "expiraEm": "2099-01-01T00:00:00"}),
        "/preco/v1/nacional/": price,
        "/prazo/v1/nacional/": deadline,
    }


@override_settings(SECURE_SSL_REDIRECT=False)
class FreightBase(CouponCheckoutBase):
    def setUp(self):
        super().setUp()
        Product.objects.filter(id=self.product.id).update(weight_grams=400, length_cm=30, width_cm=25, height_cm=4)
        self.env = mock.patch.dict(os.environ, ENV)
        self.env.start()
        self.addCleanup(self.env.stop)
        from apps.shipping.providers import correios as _co, melhorenvio as _me

        legacy = mock.patch.dict(quotes.PROVIDERS, {_me.PROVIDER: _me, _co.PROVIDER: _co}, clear=True)
        legacy.start()
        self.addCleanup(legacy.stop)
        self.me = FakeHttp({"/api/v2/me/shipment/calculate": (200, ME_QUOTE)})
        self.co = FakeHttp(correios_routes())
        for target, fake in (("apps.shipping.providers.melhorenvio.http_json", self.me), ("apps.shipping.providers.correios.http_json", self.co)):
            patcher = mock.patch(target, fake)
            patcher.start()
            self.addCleanup(patcher.stop)

    def _quote(self, client=None, cep="01001-000", qty=1):
        body = {"cep": cep, "items": self._items(qty)}
        return (client or self.client).post("/api/v1/checkout/shipping-quotes", data=json.dumps(body), content_type="application/json", **SAME)

    def _order_with(self, quote_id, key, *, qty=1, extra=None, client=None):
        payload = {"customer": {"fullName": "Ana", "phone": "11999999999"}, "shippingAddress": ADDRESS, "items": self._items(qty),
                   "idempotencyKey": key, "shippingQuoteId": quote_id, "shippingOptionKey": key.split("|")[0], **(extra or {})}
        return (client or self.client).post("/api/v1/checkout/orders", data=json.dumps(payload), content_type="application/json", **SAME)


class QuoteTests(FreightBase):
    def test_quotes_from_both_providers_ranked_and_deduplicated(self):
        res = self._quote()
        self.assertEqual(res.status_code, 200, res.content)
        data = res.json()["data"]
        self.assertEqual(data["providers"], {"MELHOR_ENVIO": "ok", "CORREIOS": "ok"})
        by_key = {o["key"]: o for o in data["options"]}
        # PAC: Melhor Envio R$ 28,50 x Correios R$ 19,90 -> diferença relevante, os dois ficam e são identificados
        self.assertEqual(by_key["MELHOR_ENVIO:1"]["priceCents"], 2850)  # usa custom_price
        self.assertEqual(by_key["CORREIOS:03298"]["priceCents"], 1990)
        self.assertEqual(by_key["CORREIOS:03298"]["providerLabel"], "Correios")
        self.assertNotIn("MELHOR_ENVIO:17", by_key)  # serviço com erro não aparece
        self.assertIn("cheapest", by_key["CORREIOS:03298"]["tags"])
        self.assertIn("fastest", by_key["CORREIOS:03220"]["tags"])
        self.assertEqual(sum("best_value" in o["tags"] for o in data["options"]), 1)
        # peso, medidas e valor declarado saíram do banco, não do navegador
        sent = next(b for m, u, h, b in self.me.calls if "calculate" in u)
        self.assertEqual(sent["products"][0]["weight"], 0.4)
        self.assertEqual(sent["products"][0]["insurance_value"], round(self.price / 100, 2))
        self.assertEqual(sent["from"]["postal_code"], "01310100")
        auth = next(h for m, u, h, b in self.co.calls if "autentica" in u)["Authorization"]
        self.assertTrue(auth.startswith("Basic "))
        self.assertTrue(ShippingQuote.objects.filter(customer=self.ana).exists())

    def test_duplicate_service_with_similar_price_is_shown_once(self):
        self.co.routes.update(correios_routes(pac="28,00", pac_days=9))
        options = self._quote().json()["data"]["options"]
        pacs = [o for o in options if o["service"] == "PAC"]
        self.assertEqual(len(pacs), 1)
        self.assertEqual(pacs[0]["provider"], "CORREIOS")
        self.assertIn("Também cotado via Melhor Envio.", pacs[0]["notes"])

    def test_one_provider_down_keeps_the_other(self):
        self.me.routes["/api/v2/me/shipment/calculate"] = ProviderError("fora do ar")
        data = self._quote().json()["data"]
        self.assertEqual(data["providers"]["MELHOR_ENVIO"], "unavailable")
        self.assertTrue(data["partial"])
        self.assertEqual({o["provider"] for o in data["options"]}, {"CORREIOS"})

    def test_both_down_falls_back_to_manual_quote(self):
        self.me.routes["/api/v2/me/shipment/calculate"] = (500, {"message": "erro"})
        self.co.routes["/token/v1/autentica/cartaopostagem"] = (401, {"msgs": ["credencial"]})
        res = self._quote()
        self.assertEqual(res.status_code, 200)
        data = res.json()["data"]
        self.assertEqual(data["options"], [])
        self.assertTrue(data["manualFallback"])
        # o checkout continua: pedido sem frete escolhido vai para a cotação manual
        self.assertEqual(self._order().json()["data"]["order"]["status"], "AWAITING_SHIPPING")

    def test_no_service_available(self):
        self.me.routes["/api/v2/me/shipment/calculate"] = (200, [{"id": 1, "name": "PAC", "error": "Trecho não atendido"}])
        self.co.routes["/preco/v1/nacional/"] = (200, {"txErro": "PRC-001: Serviço indisponível para o trecho"})
        data = self._quote().json()["data"]
        self.assertEqual(data["options"], [])
        self.assertTrue(data["manualFallback"])

    def test_invalid_cep_and_login_required(self):
        self.assertEqual(self._quote(cep="123").status_code, 400)
        self.assertEqual(self._quote(client=self._client_for(None)).status_code, 401)
        self.assertEqual(len(self.me.calls) + len(self.co.calls), 0)

    def test_missing_measures(self):
        Product.objects.filter(id=self.product.id).update(height_cm=None)
        res = self._quote()
        self.assertEqual(res.status_code, 409)
        self.assertEqual(res.json()["error"]["code"], "MISSING_MEASURES")
        self.assertTrue(res.json()["data"]["manualFallback"])

    def test_not_configured_providers_are_skipped(self):
        with mock.patch.dict(os.environ, {"CORREIOS_USERNAME": "", "MELHORENVIO_ACCESS_TOKEN": "", "MELHORENVIO_CLIENT_ID": ""}):
            data = self._quote().json()["data"]
        self.assertEqual(data["providers"], {"MELHOR_ENVIO": "not_configured", "CORREIOS": "not_configured"})
        self.assertEqual(len(self.me.calls) + len(self.co.calls), 0)

    def test_rank_helpers(self):
        a = ShippingOption("MELHOR_ENVIO", "1", "Jadlog", "Package", 2000, 6, 7)
        b = ShippingOption("CORREIOS", "03220", "Correios", "SEDEX", 4000, 1, 2)
        c = ShippingOption("CORREIOS", "03298", "Correios", "PAC", 1800, 9, 12)
        ranked = {o["key"]: o["tags"] for o in quotes.rank([a, b, c])}
        self.assertEqual(ranked["CORREIOS:03298"], ["cheapest"])
        self.assertEqual(ranked["CORREIOS:03220"], ["fastest"])
        self.assertEqual(ranked["MELHOR_ENVIO:1"], ["best_value"])


class CheckoutChoiceTests(FreightBase):
    def _quote_id(self):
        return self._quote().json()["data"]["quoteId"]

    def test_choice_is_saved_with_server_price(self):
        qid = self._quote_id()
        res = self._order_with(qid, "CORREIOS:03220", extra={"shippingCents": 1, "shippingPriceCents": 1, "totalCents": 1})
        self.assertEqual(res.status_code, 201, res.content)
        self.assertEqual(res.json()["data"]["nextStep"], "PAYMENT")
        order = Order.objects.get()
        self.assertEqual(order.status, "PENDING")
        self.assertEqual(order.shipping_cents, 3540)
        self.assertEqual(order.total_cents, self.price + 3540)
        self.assertEqual((order.carrier, order.shipping_service), ("CORREIOS", "SEDEX"))
        shipment = Shipment.objects.get(order=order)
        self.assertEqual((shipment.provider, shipment.service_id, shipment.price_cents), ("CORREIOS", "03220", 3540))
        self.assertEqual(str(shipment.quote_id), qid)
        self.assertTrue(self.client.get(f"/api/v1/checkout/orders/{order.id}").json()["data"]["order"]["canPay"])

    def test_manipulation_is_refused(self):
        qid = self._quote_id()
        cases = [
            (qid, "CORREIOS:99999", {}),  # opção inexistente
            (qid, "CORREIOS:03220|qty", {"qty": 2}),  # carrinho mudou depois da cotação
            ("00000000-0000-0000-0000-000000000000", "CORREIOS:03220", {}),
        ]
        for i, (quote_id, key, kw) in enumerate(cases):
            res = self._order_with(quote_id, key + f"|{i}" if "|" not in key else key, qty=kw.get("qty", 1))
            self.assertEqual(res.status_code, 409, (key, res.content))
        other = self._client_for(self._customer("bia@test.com", "Bia"))
        self.assertEqual(self._order_with(qid, "CORREIOS:03220|bia", client=other).status_code, 409)
        ShippingQuote.objects.filter(id=qid).update(expires_at=timezone.now() - timedelta(minutes=1))
        self.assertEqual(self._order_with(qid, "CORREIOS:03220|exp").json()["error"]["code"], "QUOTE_EXPIRED")
        self.assertFalse(Order.objects.exists())


class AdminFreightBase(FreightBase):
    def setUp(self):
        super().setUp()
        self.admins = {}
        now = timezone.now()
        for role in ("ADMIN", "MANAGER", "OPERATOR"):
            admin = AdminUser.objects.create(email=f"{role.lower()}@f.com", name=f"Pessoa {role}", role=role, password_hash=hash_password("x" * 12), is_active=True, created_at=now, updated_at=now)
            c = Client(HTTP_HOST="localhost")
            c.cookies[settings.ADMIN_SESSION_COOKIE] = create_admin_session_token(admin)
            self.admins[role] = c

    def _paid_order(self, key="MELHOR_ENVIO:1"):
        qid = self._quote().json()["data"]["quoteId"]
        self.assertEqual(self._order_with(qid, key).status_code, 201)
        order = Order.objects.get()
        Order.objects.filter(id=order.id).update(status="PAID", payment_status="PAID")
        order.refresh_from_db()
        return order

    def _post(self, path, body=None, role="ADMIN", method="post"):
        return getattr(self.admins[role], method)(f"/api/v1/admin/orders/{self.order.id}/{path}", data=json.dumps(body or {}), content_type="application/json", **SAME)


class LabelTests(AdminFreightBase):
    def setUp(self):
        super().setUp()
        self.order = self._paid_order()
        self.me.routes.update({
            "/api/v2/me/cart": (201, {"id": "9a6b3c1e-0000-4000-8000-00000000abcd", "protocol": "ORD-1", "price": 27.9, "status": "pending"}),
            "/api/v2/me/shipment/checkout": (200, {"purchase": {"id": "p1", "status": "paid"}}),
            "/api/v2/me/shipment/generate": (200, {"9a6b3c1e-0000-4000-8000-00000000abcd": {"status": True, "message": "Envio gerado com sucesso"}}),
            "/api/v2/me/shipment/print": (200, {"url": "https://sandbox.melhorenvio.com.br/imprimir/abc"}),
        })

    def test_full_label_flow_without_duplicates(self):
        self.assertEqual(self._post("shipment/label", {"recipientDocument": "123"}).status_code, 400)
        res = self._post("shipment/label", {"recipientDocument": "529.982.247-25"})
        self.assertEqual(res.status_code, 200, res.content)
        shipment = Shipment.objects.get(order=self.order)
        self.assertEqual((shipment.label_status, shipment.label_price_cents), ("IN_CART", 2790))
        cart = next(b for m, u, h, b in self.me.calls if u.endswith("/api/v2/me/cart"))
        self.assertEqual(cart["service"], 1)
        self.assertEqual(cart["to"]["document"], "52998224725")
        self.assertTrue(cart["options"]["non_commercial"])
        self.assertEqual(cart["volumes"][0], {"height": 4, "width": 25, "length": 30, "weight": 0.4})
        self.assertFalse(Shipment.objects.filter(order=self.order).values_list("package", flat=True)[0].get("document"))
        # segunda preparação não cria outra etiqueta
        self.assertEqual(self._post("shipment/label", {"recipientDocument": "52998224725"}).status_code, 409)
        self.assertEqual(self.me.count("/api/v2/me/cart"), 1)
        # compra exige confirmação com o valor exibido
        self.assertEqual(self._post("shipment/label/purchase", {"confirm": True, "confirmPriceCents": 100}).status_code, 409)
        self.assertEqual(self._post("shipment/label/purchase", {"confirmPriceCents": 2790}).status_code, 400)
        self.assertEqual(self.me.count("checkout"), 0)
        res = self._post("shipment/label/purchase", {"confirm": True, "confirmPriceCents": 2790})
        self.assertEqual(res.status_code, 200, res.content)
        self.assertEqual(res.json()["data"]["delivery"]["shipment"]["labelStatus"], "GENERATED")
        # nova compra é recusada e o Melhor Envio não é chamado de novo
        self.assertEqual(self._post("shipment/label/purchase", {"confirm": True, "confirmPriceCents": 2790}).status_code, 409)
        self.assertEqual(self.me.count("shipment/checkout"), 1)
        res = self._post("shipment/label/print")
        self.assertEqual(res.json()["data"]["url"], "https://sandbox.melhorenvio.com.br/imprimir/abc")

    def test_remove_from_cart_and_permissions(self):
        self.assertEqual(self._post("shipment/label", {"recipientDocument": "52998224725"}, role="MANAGER").status_code, 403)
        self.assertEqual(self._post("shipment/label", {"recipientDocument": "52998224725"}, role="OPERATOR").status_code, 403)
        anon = Client(HTTP_HOST="localhost")
        self.assertEqual(anon.post(f"/api/v1/admin/orders/{self.order.id}/shipment/label", **SAME).status_code, 401)
        self.assertEqual(self.client.post(f"/api/v1/admin/orders/{self.order.id}/shipment/label/purchase", **SAME).status_code, 401)
        self._post("shipment/label", {"recipientDocument": "52998224725"})
        cart = self.me.routes["/api/v2/me/cart"]
        self.me.routes["/api/v2/me/cart"] = lambda method, url, body: (204, None) if method == "DELETE" else cart
        self.assertEqual(self._post("shipment/label", method="delete").status_code, 200)
        self.assertEqual(Shipment.objects.get(order=self.order).label_status, "NONE")
        self.assertEqual(self.me.count("checkout"), 0)

    def test_provider_error_is_reported(self):
        self.me.routes["/api/v2/me/cart"] = (422, {"message": "The given data was invalid.", "errors": {"to.document": ["inválido"]}})
        res = self._post("shipment/label", {"recipientDocument": "52998224725"})
        self.assertEqual(res.status_code, 502)
        self.assertIn("to.document", res.json()["error"]["message"])
        self.assertEqual(Shipment.objects.get(order=self.order).label_status, "NONE")

    def test_correios_shipment_has_no_label_by_api(self):
        Shipment.objects.filter(order=self.order).update(provider="CORREIOS", service_id="03220")
        self.assertEqual(self._post("shipment/label", {"recipientDocument": "52998224725"}).json()["error"]["code"], "NOT_SUPPORTED")


class TrackingTests(AdminFreightBase):
    def setUp(self):
        super().setUp()
        self.order = self._paid_order()
        Shipment.objects.filter(order=self.order).update(provider_order_id="9a6b3c1e-0000-4000-8000-00000000abcd", label_status="GENERATED")

    def test_melhorenvio_tracking_and_no_duplicates(self):
        self.me.routes["/api/v2/me/shipment/tracking"] = (200, {"9a6b3c1e-0000-4000-8000-00000000abcd": {
            "status": "posted", "tracking": "ME23002OWZ7BR", "posted_at": "2026-12-17 10:00:00"}})
        res = self._post("shipment/tracking/sync")
        self.assertEqual(res.status_code, 200, res.content)
        self.assertEqual(self.co.count("srorastro"), 0)  # etiqueta do Melhor Envio não usa o contrato dos Correios
        self.order.refresh_from_db()
        self.assertEqual((self.order.status, self.order.delivery_status, self.order.tracking_code), ("SHIPPED", "SHIPPED", "ME23002OWZ7BR"))
        self.assertEqual(self._post("shipment/tracking/sync").status_code, 429)  # consulta controlada
        tracking.sync_order(self.order.id, interval=timedelta(0))
        self.assertEqual(DeliveryEvent.objects.filter(order=self.order).count(), 1)
        self.assertEqual(self._post("shipment/tracking/sync", role="OPERATOR").status_code, 403)

    def test_correios_tracking_events(self):
        Shipment.objects.filter(order=self.order).update(provider="CORREIOS", provider_order_id=None, label_status="NONE")
        Order.objects.filter(id=self.order.id).update(tracking_code="DG049186226BR", carrier="CORREIOS")
        self.co.routes["/srorastro/v1/objetos/"] = (200, {"objetos": [{"codObjeto": "DG049186226BR", "eventos": [
            {"codigo": "BDE", "tipo": "01", "dtHrCriado": "2026-12-18T10:03:00", "descricao": "Objeto entregue ao destinatário", "unidade": {"endereco": {"uf": "SP", "cidade": "SAO PAULO"}}},
            {"codigo": "XYZ", "tipo": "09", "dtHrCriado": "2026-12-17T17:02:45", "descricao": "Evento sem etapa equivalente"},
            {"codigo": "RO", "tipo": "01", "dtHrCriado": "2026-12-17T08:02:35", "descricao": "Objeto em trânsito", "unidade": {"endereco": {"uf": "PR", "cidade": "CURITIBA"}}},
            {"codigo": "PO", "tipo": "01", "dtHrCriado": "2026-12-16T19:10:36", "descricao": "Objeto postado"},
        ]}]})
        tracking.sync_order(self.order.id, interval=timedelta(0))
        self.order.refresh_from_db()
        self.assertEqual(self.order.status, "DELIVERED")
        statuses = list(DeliveryEvent.objects.filter(order=self.order).order_by("occurred_at").values_list("status", flat=True))
        self.assertEqual(statuses, ["SHIPPED", "IN_TRANSIT", "CARRIER_UPDATE", "DELIVERED"])
        tracking.sync_order(self.order.id, interval=timedelta(0))
        self.assertEqual(DeliveryEvent.objects.filter(order=self.order).count(), 4)
        detail = self.client.get(f"/api/v1/store/me/orders/{self.order.id}").json()["data"]["order"]["delivery"]
        self.assertEqual(detail["statusLabel"], "Entregue")
        self.assertEqual(detail["service"], "PAC")
        self.assertIsNotNone(detail["lastUpdate"])
        self.assertEqual(detail["trackingPage"], "https://rastreamento.correios.com.br/app/index.php")
        other = self._client_for(self._customer("bia@test.com", "Bia"))
        self.assertEqual(other.get(f"/api/v1/store/me/orders/{self.order.id}").status_code, 404)

    def test_melhorenvio_webhook(self):
        body = json.dumps({"event": "order.delivered", "data": {"id": "9a6b3c1e-0000-4000-8000-00000000abcd", "status": "delivered",
                           "tracking": "ME23002OWZ7BR", "posted_at": "2026-12-17 10:00:00", "delivered_at": "2026-12-18 09:00:00",
                           "tracking_url": "https://melhorrastreio.com.br/rastreio/ME23002OWZ7BR"}}).encode()
        anon = Client(HTTP_HOST="localhost")
        bad = anon.post("/api/v1/shipping/melhorenvio/webhook", data=body, content_type="application/json", HTTP_X_ME_SIGNATURE="x")
        self.assertEqual(bad.status_code, 401)
        sig = base64.b64encode(hmac.new(b"segredo-de-teste", body, hashlib.sha256).digest()).decode()
        ok = anon.post("/api/v1/shipping/melhorenvio/webhook", data=body, content_type="application/json", HTTP_X_ME_SIGNATURE=sig)
        self.assertEqual(ok.status_code, 200)
        self.order.refresh_from_db()
        self.assertEqual(self.order.status, "DELIVERED")
        self.assertEqual(list(DeliveryEvent.objects.filter(order=self.order).order_by("occurred_at").values_list("status", flat=True)), ["SHIPPED", "DELIVERED"])
        # o mesmo aviso repetido não duplica
        anon.post("/api/v1/shipping/melhorenvio/webhook", data=body, content_type="application/json", HTTP_X_ME_SIGNATURE=sig)
        self.assertEqual(DeliveryEvent.objects.filter(order=self.order).count(), 2)


class IntegrationsAndMeasuresTests(AdminFreightBase):
    def test_integration_status_shows_no_secret(self):
        res = self.admins["MANAGER"].get("/api/v1/admin/shipping/integrations")
        self.assertEqual(res.status_code, 200)
        text = res.content.decode()
        for secret in ("token-de-teste", "segredo-de-teste", "codigo-teste"):
            self.assertNotIn(secret, text)
        self.assertEqual(res.json()["data"]["melhorEnvio"]["connectionMode"], "env_token")
        self.assertEqual(self.admins["MANAGER"].post("/api/v1/admin/shipping/melhorenvio/authorize", **SAME).status_code, 403)

    def test_oauth_state_is_required(self):
        res = self.admins["ADMIN"].get("/api/v1/shipping/melhorenvio/callback?code=abc&state=forjado")
        self.assertEqual(res.status_code, 302)
        self.assertIn("melhorenvio=erro", res["Location"])

    def test_product_measures_validation(self):
        url = f"/api/v1/admin/products/{self.product.id}"
        bad = self.admins["ADMIN"].patch(url, data=json.dumps({"weightGrams": 0}), content_type="application/json", **SAME)
        self.assertEqual(bad.status_code, 400)
        ok = self.admins["ADMIN"].patch(url, data=json.dumps({"weightGrams": 350, "heightCm": ""}), content_type="application/json", **SAME)
        self.assertEqual(ok.status_code, 200)
        self.product.refresh_from_db()
        self.assertEqual((self.product.weight_grams, self.product.height_cm), (350, None))
        detail = self.admins["ADMIN"].get(url).json()["data"]["product"]
        self.assertEqual(detail["weightGrams"], 350)
