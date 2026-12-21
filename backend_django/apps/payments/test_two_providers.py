"""PIX por dois provedores: criação, confirmação, troca segura e permissões. Nenhuma chamada sai do computador."""
import hashlib
import hmac
import json
import os
import time
from datetime import timedelta
from unittest import mock

from cryptography.fernet import Fernet
from django.conf import settings
from django.core.cache import cache
from django.test import Client, SimpleTestCase, TestCase, override_settings
from django.utils import timezone
from django.utils.dateparse import parse_datetime

from apps.accounts.models import AdminUser
from apps.accounts.security import create_admin_session_token
from apps.customers.auth import create_customer_session
from apps.customers.models import Customer
from apps.inventory.models import InventoryMovement
from apps.payments import asaas, flow, gateways
from apps.payments import provider_settings as ps
from apps.payments.documents import document_type
from apps.payments.mercadopago import MercadoPagoApiError, verify_webhook_signature
from apps.payments.models import Payment, PaymentEvent, PaymentProviderSetting
from apps.payments.tests import PaymentsBase

SAME = {"HTTP_SEC_FETCH_SITE": "same-origin"}
CPF = "529.982.247-25"  # CPF fictício, com dígitos verificadores válidos
ASAAS_KEY = "$aact_hmlg_chave-ficticia-de-teste-0001"
ASAAS_TOKEN = "token-ficticio-do-webhook-com-32-caracteres"
MP_SECRET = "assinatura-ficticia"
ENV = {"ASAAS_API_KEY": ASAAS_KEY, "ASAAS_WEBHOOK_TOKEN": ASAAS_TOKEN, "ASAAS_ENVIRONMENT": "sandbox",
       "MERCADO_PAGO_WEBHOOK_SECRET": MP_SECRET}


class FakeAsaas:
    """Asaas em memória, no nível HTTP: devolve (status, corpo)."""

    BASE = "https://api-sandbox.asaas.com/v3"

    def __init__(self):
        self.customers, self.payments, self.calls, self.fail = {}, {}, [], {}

    def __call__(self, method, url, api_key, body=None):
        assert url.startswith(self.BASE + "/"), url
        assert api_key == ASAAS_KEY
        path, _, query = url.removeprefix(self.BASE).partition("?")
        self.calls.append((method, path, body))
        failure = self.fail.get(f"{method} {'qr' if path.endswith('/pixQrCode') else path.split('/')[1]}")
        if failure:
            return failure
        if path == "/customers":
            if method == "GET":
                return 200, {"data": [c for c in self.customers.values() if f"cpfCnpj={c['cpfCnpj']}" in query]}
            cid = f"cus_{len(self.customers) + 1}"
            self.customers[cid] = {"id": cid, **body}
            return 200, self.customers[cid]
        if path == "/payments":
            if method == "GET":
                return 200, {"data": [p for p in self.payments.values() if f"externalReference={p['externalReference']}" in query]}
            pid = f"pay_{len(self.payments) + 1}"
            self.payments[pid] = {"id": pid, "status": "PENDING", "deleted": False, "invoiceUrl": "https://sandbox.asaas.com/i/x", **body}
            return 200, dict(self.payments[pid])
        pid = path.split("/")[2]
        row = self.payments.get(pid)
        if not row:
            return 404, None
        if path.endswith("/pixQrCode"):
            return 200, {"payload": f"00020126-{pid}", "encodedImage": "aW1n", "expirationDate": "2027-12-21 23:59:59"}
        if method == "DELETE":
            if row["status"] not in ("PENDING", "OVERDUE"):
                return 400, {"errors": [{"code": "invalid_action", "description": "Cliente Ana, CPF 52998224725"}]}
            row["deleted"] = True
            return 200, {"deleted": True, "id": pid}
        return 200, dict(row)

    def count(self, method, path):
        return sum(1 for m, p, _b in self.calls if (m, p) == (method, path))


def mp_body(order, pid="mp1", status="pending", amount=10.0, **extra):
    return {"id": pid, "status": status, "external_reference": str(order.id), "transaction_amount": amount, "currency_id": "BRL",
            "point_of_interaction": {"transaction_data": {"qr_code": f"qr-{pid}", "qr_code_base64": "aW1n"}}, **extra}


@override_settings(SECURE_SSL_REDIRECT=False)
class TwoProvidersBase(PaymentsBase):
    def setUp(self):
        super().setUp()
        cache.clear()
        now = timezone.now()
        self.ana = Customer.objects.create(full_name="Ana Teste", email="ana@example.com", created_at=now, updated_at=now)
        self.order.customer = self.ana
        self.order.save()
        self.login(self.client, self.ana)
        PaymentProviderSetting.objects.create(provider="asaas", enabled=True, created_at=now, updated_at=now)
        self.asaas = FakeAsaas()
        surprise = AssertionError("Mercado Pago não esperado")
        for p in (mock.patch.dict(os.environ, ENV), mock.patch("apps.payments.asaas.http", self.asaas),
                  mock.patch("apps.payments.gateways.mp_create_payment", side_effect=surprise),
                  mock.patch("apps.payments.gateways.mp_get_payment", side_effect=surprise),
                  mock.patch("apps.payments.gateways.mp_cancel_payment", side_effect=surprise)):
            p.start()
            self.addCleanup(p.stop)
        self.mp_create, self.mp_get, self.mp_cancel = gateways.mp_create_payment, gateways.mp_get_payment, gateways.mp_cancel_payment

    def login(self, client, customer):
        _s, token = create_customer_session(customer)
        client.cookies[settings.CUSTOMER_SESSION_COOKIE] = token

    def pay(self, provider="ASAAS", key="chave-12345678", client=None, **extra):
        body = {"method": "PIX", "provider": provider, "idempotencyKey": key, "payerDocument": CPF, **extra}
        return (client or self.client).post(f"/api/v1/checkout/orders/{self.order.id}/payments", json.dumps(body),
                                            content_type="application/json", **SAME)

    def asaas_hook(self, event="PAYMENT_RECEIVED", pid="pay_1", event_id="evt_1", token=ASAAS_TOKEN):
        body = {"id": event_id, "event": event, "payment": {"id": pid, "status": "RECEIVED", "value": 10}}
        return self.client.post("/api/v1/payments/webhooks/asaas", json.dumps(body), content_type="application/json", HTTP_ASAAS_ACCESS_TOKEN=token)

    def mp_hook(self, pid="mp1", secret=MP_SECRET):
        ts = str(int(time.time()))
        v1 = hmac.new(secret.encode(), f"id:{pid};request-id:r1;ts:{ts};".encode(), hashlib.sha256).hexdigest()
        return self.client.post(f"/api/v1/payments/webhooks/mercadopago?data.id={pid}&type=payment", json.dumps({"id": 77, "action": "payment.updated"}),
                                content_type="application/json", HTTP_X_SIGNATURE=f"ts={ts},v1={v1}", HTTP_X_REQUEST_ID="r1")

    def mp_answers(self, **body):
        self.mp_get.side_effect = None
        self.mp_get.return_value = {**mp_body(self.order), **body}

    def reload(self):
        self.order.refresh_from_db()
        self.inv.refresh_from_db()
        return self.order

    def create_mp(self):
        self.mp_create.side_effect = None
        self.mp_create.return_value = mp_body(self.order)
        res = self.pay("MERCADOPAGO", key="chave-mp-123456")
        self.assertEqual(res.status_code, 201, res.content)
        return Payment.objects.get(provider="MERCADOPAGO")


class CreateChargeTests(TwoProvidersBase):
    def test_asaas_creates_customer_charge_and_qr(self):
        res = self.pay()
        self.assertEqual(res.status_code, 201, res.content)
        p = res.json()["data"]["payment"]
        self.assertEqual((p["provider"], p["status"], p["qrCode"], p["qrCodeBase64"], p["amountCents"]), ("ASAAS", "PENDING", "00020126-pay_1", "aW1n", 1000))
        self.assertTrue(p["expiresAt"])
        body = next(b for m, path, b in self.asaas.calls if (m, path) == ("POST", "/payments"))
        self.assertEqual((body["billingType"], body["value"], body["externalReference"]), ("PIX", 10.0, p["id"]))
        self.assertTrue(self.asaas.customers["cus_1"]["notificationDisabled"])
        self.reload()
        self.assertEqual(self.inv.quantity_reserved, 1)
        # O CPF só passa pelo provedor: não fica gravado aqui.
        row = Payment.objects.get()
        self.assertNotIn("52998224725", json.dumps(row.metadata) + "".join(PaymentEvent.objects.values_list("detail", flat=True)))
        self.assertNotIn(ASAAS_KEY, res.content.decode())

    def test_asaas_reuses_existing_customer(self):
        self.asaas.customers["cus_9"] = {"id": "cus_9", "cpfCnpj": "52998224725"}
        self.assertEqual(self.pay().status_code, 201)
        self.assertEqual(self.asaas.payments["pay_1"]["customer"], "cus_9")
        self.assertEqual(self.asaas.count("POST", "/customers"), 0)

    def test_document_is_checked_before_any_call(self):
        for doc, code in (("", "DOCUMENT_REQUIRED"), ("111.111.111-11", "INVALID_DOCUMENT"), ("52998224724", "INVALID_DOCUMENT")):
            res = self.pay(payerDocument=doc)
            self.assertEqual((res.status_code, res.json()["error"]["code"]), (400, code))
        self.assertEqual(self.asaas.calls, [])
        self.assertFalse(Payment.objects.exists())

    def test_mercadopago_payload_has_expiration_payer_and_stable_key(self):
        p = self.create_mp()
        payload, key = self.mp_create.call_args.args
        self.assertEqual(key, p.idempotency_key)
        self.assertEqual((payload["payment_method_id"], payload["transaction_amount"]), ("pix", 10.0))
        self.assertEqual(payload["payer"]["email"], "ana@example.com")
        self.assertEqual(payload["payer"]["identification"], {"type": "CPF", "number": "52998224725"})
        margin = parse_datetime(payload["date_of_expiration"]) - timezone.now()
        self.assertGreater(margin, timedelta(minutes=30))
        self.assertLess(margin, timedelta(minutes=33))

    def test_browser_cannot_choose_the_amount(self):
        self.assertEqual(self.pay(amountCents=1, value=0.01, totalCents=1).status_code, 201)
        self.assertEqual(self.asaas.payments["pay_1"]["value"], 10.0)

    def test_disabled_or_unknown_provider(self):
        PaymentProviderSetting.objects.filter(provider="asaas").update(enabled=False)
        self.assertEqual(self.pay().json()["error"]["code"], "PAYMENT_PROVIDER_DISABLED")
        self.assertEqual(self.pay("PAYPAL").json()["error"]["code"], "INVALID_PROVIDER")
        ids = [o["id"] for o in self.client.get(f"/api/v1/checkout/orders/{self.order.id}/payment-options").json()["data"]["providers"]]
        self.assertEqual(ids, ["MERCADOPAGO"])

    def test_unconfigured_provider_reserves_nothing(self):
        with mock.patch.dict(os.environ, {"ASAAS_API_KEY": "$aact_prod_chave-de-producao"}):  # chave de Produção no Sandbox
            res = self.pay()
        self.assertEqual(res.status_code, 503)
        self.assertNotIn("aact", res.content.decode())
        self.assertFalse(Payment.objects.exists())
        self.assertEqual(self.asaas.calls, [])

    def test_definitive_refusal_releases_stock(self):
        self.asaas.fail["POST payments"] = (400, {"errors": [{"code": "invalid_value", "description": "Ana CPF 52998224725"}]})
        res = self.pay()
        self.assertEqual((res.status_code, res.json()["error"]["code"]), (502, "PAYMENT_PROVIDER_REJECTED"))
        self.reload()
        self.assertEqual((Payment.objects.get().status, self.inv.quantity_reserved), ("FAILED", 0))
        self.assertEqual(PaymentEvent.objects.filter(result="falha", detail="HTTP 400 invalid_value").count(), 1)


class DuplicateAttemptTests(TwoProvidersBase):
    def test_second_click_returns_the_same_charge(self):
        a = self.pay(key="clique-000001").json()["data"]["payment"]
        b = self.pay(key="clique-000002").json()["data"]
        c = self.pay(key="clique-000001").json()["data"]
        self.assertEqual((a["id"], a["id"]), (b["payment"]["id"], c["payment"]["id"]))
        self.assertTrue(b["reused"])
        self.assertEqual(self.asaas.count("POST", "/payments"), 1)
        self.reload()
        self.assertEqual(self.inv.quantity_reserved, 1)

    def test_timeout_then_retry_recovers_the_existing_charge(self):
        lost = []

        def lose_first_reply(method, url, key, body=None):
            result = self.asaas(method, url, key, body)
            if method == "POST" and url.endswith("/payments") and not lost:
                lost.append(1)
                raise asaas.AsaasApiError(None, "sem resposta", code="network")
            return result

        with mock.patch("apps.payments.asaas.http", lose_first_reply):
            first = self.pay()
            self.assertEqual((first.status_code, first.json()["error"]["code"]), (502, "PAYMENT_PROVIDER_ERROR"))
            again = self.pay(key="outra-chave-123")
        self.assertEqual(again.status_code, 201)
        self.assertEqual(len(self.asaas.payments), 1)
        self.assertEqual(again.json()["data"]["payment"]["qrCode"], "00020126-pay_1")
        self.reload()
        self.assertEqual(self.inv.quantity_reserved, 1)

    def test_qr_failure_keeps_charge_and_retry_only_fetches_qr(self):
        self.asaas.fail["GET qr"] = (503, None)
        self.assertEqual(self.pay().status_code, 502)
        self.assertEqual(Payment.objects.get().external_id, "pay_1")
        self.asaas.fail.clear()
        self.assertEqual(self.pay().status_code, 201)
        self.assertEqual(self.asaas.count("POST", "/payments"), 1)

    def test_request_while_first_is_still_creating(self):
        now = timezone.now()
        Payment.objects.create(order=self.order, provider="ASAAS", method="PIX", status="PENDING", amount_cents=1000, idempotency_key="em-andamento",
                               generated_at=now, expires_at=now + timedelta(minutes=30), created_at=now, updated_at=now,
                               metadata={"environment": "sandbox", "providerCreateState": "creating", "creatingAt": now.timestamp()})
        self.assertEqual(self.pay().json()["error"]["code"], "PAYMENT_IN_PROGRESS")
        res = self.pay("MERCADOPAGO", key="troca-1234567", switchProvider=True)
        self.assertEqual(res.json()["error"]["code"], "SWITCH_UNAVAILABLE")

    def test_key_of_another_order_is_refused(self):
        self.pay()
        self.order.pk = "11111111-1111-4111-8111-111111111111"
        self.order.code, self.order.idempotency_key = "MYL-9", "outro-pedido"
        self.order.save(force_insert=True)
        res = self.pay()
        self.assertEqual((res.status_code, res.json()["error"]["code"]), (409, "IDEMPOTENCY_CONFLICT"))
        self.assertNotIn("qrCode", res.content.decode())


class SwitchProviderTests(TwoProvidersBase):
    def test_switch_needs_confirmation_and_cancels_the_first(self):
        self.pay()
        res = self.pay("MERCADOPAGO", key="troca-1234567")
        self.assertEqual((res.status_code, res.json()["error"]["code"]), (409, "ACTIVE_PAYMENT"))
        self.mp_create.side_effect = None
        self.mp_create.return_value = mp_body(self.order)
        res = self.pay("MERCADOPAGO", key="troca-1234567", switchProvider=True)
        self.assertEqual(res.status_code, 201, res.content)
        self.assertTrue(self.asaas.payments["pay_1"]["deleted"])
        self.assertEqual(sorted(Payment.objects.values_list("provider", "status")), [("ASAAS", "CANCELED"), ("MERCADOPAGO", "PENDING")])
        self.reload()
        self.assertEqual((self.inv.quantity_reserved, self.order.payment_status), (1, "PENDING"))

    def test_switch_when_first_was_already_paid(self):
        self.pay()
        self.asaas.payments["pay_1"]["status"] = "RECEIVED"
        res = self.pay("MERCADOPAGO", key="troca-1234567", switchProvider=True)
        self.assertEqual((res.status_code, res.json()["error"]["code"]), (409, "ALREADY_PAID"))
        self.assertEqual(self.reload().status, "PAID")
        self.assertEqual(self.inv.quantity_on_hand, 9)

    def test_paid_between_check_and_cancel(self):
        self.create_mp()
        self.mp_get.side_effect = [mp_body(self.order), mp_body(self.order, status="approved")]
        self.mp_cancel.side_effect = MercadoPagoApiError(400, "2018", definitive=True)
        res = self.pay(switchProvider=True)
        self.assertEqual(res.json()["error"]["code"], "ALREADY_PAID")
        self.assertEqual(self.asaas.count("POST", "/payments"), 0)

    def test_no_second_charge_when_cancel_cannot_be_confirmed(self):
        self.pay()
        self.asaas.fail["DELETE payments"] = (503, None)
        res = self.pay("MERCADOPAGO", key="troca-1234567", switchProvider=True)
        self.assertEqual((res.status_code, res.json()["error"]["code"]), (409, "SWITCH_UNAVAILABLE"))
        self.assertEqual(Payment.objects.get().status, "PENDING")

    def test_both_charges_paid_is_flagged(self):
        self.pay()
        now = timezone.now()
        Payment.objects.create(order=self.order, provider="MERCADOPAGO", method="PIX", status="PAID", amount_cents=1000, external_id="mp0", paid_at=now,
                               generated_at=now, expires_at=now, created_at=now, updated_at=now, metadata={})
        self.order.status = self.order.payment_status = "PAID"
        self.order.save()
        self.asaas.payments["pay_1"]["status"] = "RECEIVED"
        self.assertTrue(self.asaas_hook().json()["data"]["duplicatePayment"])
        self.reload()
        self.assertEqual((self.order.status, self.order.payment_status, self.inv.quantity_reserved, self.inv.quantity_on_hand), ("PAYMENT_REVIEW", "PAID", 0, 10))
        self.assertIn("duas vezes", self.order.admin_note)
        # Devolver o PIX em dobro não desfaz a venda.
        self.asaas.payments["pay_1"]["status"] = "REFUNDED"
        self.asaas_hook("PAYMENT_REFUNDED", event_id="evt_2")
        self.assertEqual(self.reload().payment_status, "PAID")


class AsaasWebhookTests(TwoProvidersBase):
    def test_confirmed_by_api_and_repeated_event_does_nothing(self):
        self.pay()
        self.asaas.payments["pay_1"]["status"] = "RECEIVED"
        self.assertEqual(self.asaas_hook().status_code, 200)
        self.reload()
        self.assertEqual((self.order.status, self.order.payment_status, self.inv.quantity_on_hand, self.inv.quantity_reserved), ("PAID", "PAID", 9, 0))
        calls = len(self.asaas.calls)
        self.assertTrue(self.asaas_hook().json()["data"]["duplicate"])
        self.assertEqual(len(self.asaas.calls), calls)
        self.assertTrue(self.asaas_hook(event_id="evt_2").json()["data"]["idempotent"])
        self.reload()
        self.assertEqual(self.inv.quantity_on_hand, 9)
        self.assertEqual(InventoryMovement.objects.filter(type="OUT").count(), 1)
        event = PaymentEvent.objects.get(event_id="evt_1")
        self.assertEqual((event.attempts, event.payment.external_id), (2, "pay_1"))

    def test_body_saying_paid_is_not_enough(self):
        self.pay()  # no provedor segue PENDING, embora o corpo do webhook diga RECEIVED
        self.assertEqual(self.asaas_hook().status_code, 200)
        self.assertEqual((self.reload().payment_status, Payment.objects.get().status), ("PENDING", "PENDING"))

    def test_invalid_or_missing_token(self):
        self.pay()
        self.asaas.payments["pay_1"]["status"] = "RECEIVED"
        self.assertEqual(self.asaas_hook(token="errado").status_code, 401)
        self.assertEqual(self.asaas_hook(token="").status_code, 401)
        with mock.patch.dict(os.environ, {"ASAAS_WEBHOOK_TOKEN": ""}):
            self.assertEqual(self.asaas_hook(token="").status_code, 401)
        self.assertEqual(self.reload().payment_status, "PENDING")
        self.assertFalse(PaymentEvent.objects.filter(source="webhook").exists())

    def test_amount_mismatch_goes_to_review(self):
        self.pay()
        self.asaas.payments["pay_1"].update(status="RECEIVED", value=1.0)
        self.assertTrue(self.asaas_hook().json()["data"]["review"])
        self.assertEqual(self.reload().status, "PAYMENT_REVIEW")
        self.assertEqual(self.inv.quantity_on_hand, 10)

    def test_reference_of_another_payment_is_not_approved(self):
        self.pay()
        self.asaas.payments["pay_1"].update(status="RECEIVED", externalReference="00000000-0000-0000-0000-000000000000")
        self.assertTrue(self.asaas_hook().json()["data"]["review"])
        self.reload()
        self.assertEqual((self.order.status, Payment.objects.get().status), ("PAYMENT_REVIEW", "FAILED"))

    def test_unknown_charge_and_other_events_are_acknowledged(self):
        self.asaas.payments["pay_x"] = {"id": "pay_x", "status": "RECEIVED", "value": 5, "externalReference": None}
        self.assertTrue(self.asaas_hook(pid="pay_x").json()["data"]["ignored"])
        self.assertTrue(self.asaas_hook("TRANSFER_DONE", event_id="evt_t").json()["data"]["ignored"])

    def test_provider_down_answers_500_and_recovers(self):
        self.pay()
        self.asaas.payments["pay_1"]["status"] = "RECEIVED"
        self.asaas.fail["GET payments"] = (503, None)
        self.assertEqual(self.asaas_hook().status_code, 500)
        self.assertEqual(PaymentEvent.objects.get(event_id="evt_1").result, "falha")
        self.asaas.fail.clear()
        self.assertEqual(self.asaas_hook().status_code, 200)
        self.assertEqual(self.reload().payment_status, "PAID")

    def test_webhook_before_external_id_is_saved(self):
        self.pay()
        Payment.objects.update(external_id=None)
        self.asaas.payments["pay_1"]["status"] = "RECEIVED"
        self.asaas_hook()
        self.assertEqual((self.reload().payment_status, Payment.objects.get().external_id), ("PAID", "pay_1"))

    def test_confirmed_waits_for_release(self):
        self.pay()
        self.asaas.payments["pay_1"]["status"] = "CONFIRMED"
        self.assertTrue(self.asaas_hook("PAYMENT_CONFIRMED").json()["data"]["hold"])
        self.assertEqual((self.reload().status, self.order.payment_status), ("PAYMENT_REVIEW", "PAID"))
        self.asaas.payments["pay_1"]["status"] = "RECEIVED"
        self.asaas_hook(event_id="evt_2")
        self.assertEqual(self.reload().status, "PAID")
        self.assertEqual(self.inv.quantity_on_hand, 9)

    def test_late_event_never_unpays_and_refund_goes_to_review(self):
        self.pay()
        self.asaas.payments["pay_1"]["status"] = "RECEIVED"
        self.asaas_hook()
        self.asaas.payments["pay_1"]["status"] = "PENDING"  # resposta atrasada
        self.asaas_hook(event_id="evt_2")
        self.assertEqual(self.reload().payment_status, "PAID")
        self.asaas.payments["pay_1"]["status"] = "REFUNDED"
        self.asaas_hook("PAYMENT_REFUNDED", event_id="evt_3")
        self.assertEqual((self.reload().payment_status, self.order.status), ("REFUNDED", "PAYMENT_REVIEW"))


class ExpirationAndSyncTests(TwoProvidersBase):
    def expire(self):
        Payment.objects.update(expires_at=timezone.now() - timedelta(seconds=1))

    def status(self):
        return self.client.get(f"/api/v1/checkout/payments/{Payment.objects.get().id}/status")

    def run_routine(self):
        with mock.patch.dict(os.environ, {"CRON_SECRET": "segredo-cron"}):
            return self.client.post("/api/v1/internal/payments/expire", HTTP_X_CRON_SECRET="segredo-cron").json()["data"]

    def test_expired_charge_is_removed_at_provider(self):
        self.pay()
        self.expire()
        p = self.status().json()["data"]["payment"]
        self.assertEqual((p["status"], p["qrCode"]), ("EXPIRED", None))
        self.assertTrue(self.asaas.payments["pay_1"]["deleted"])
        self.reload()
        self.assertEqual((self.inv.quantity_reserved, self.order.payment_status), (0, "EXPIRED"))
        self.assertEqual(self.pay(key="nova-tentativa").status_code, 201)

    def test_paid_just_before_expiring_is_approved(self):
        self.pay()
        self.expire()
        self.asaas.payments["pay_1"]["status"] = "RECEIVED"
        self.assertEqual(self.status().json()["data"]["payment"]["status"], "PAID")
        self.assertEqual(self.reload().status, "PAID")

    def test_provider_down_on_expiry_is_retried_by_the_routine(self):
        self.pay()
        self.expire()
        self.asaas.fail["GET payments"] = (503, None)
        self.assertEqual(self.run_routine()["processed"], 1)
        self.assertEqual(Payment.objects.get().metadata["closeState"], "uncertain")
        self.assertFalse(self.asaas.payments["pay_1"]["deleted"])
        self.asaas.fail.clear()
        self.assertEqual(self.run_routine(), {"processed": 0, "closed": 1})
        self.assertTrue(self.asaas.payments["pay_1"]["deleted"])
        self.assertNotIn("closeState", Payment.objects.get().metadata)

    def test_paid_after_expiring_goes_to_review(self):
        self.pay()
        self.expire()
        self.asaas.fail["GET payments"] = (503, None)
        self.status()
        self.asaas.fail.clear()
        self.asaas.payments["pay_1"]["status"] = "RECEIVED"
        self.assertTrue(self.asaas_hook().json()["data"]["lateApproval"])
        self.assertEqual((self.reload().status, self.order.payment_status, self.inv.quantity_on_hand), ("PAYMENT_REVIEW", "PAID", 10))

    def test_status_page_confirms_without_webhook_and_is_throttled(self):
        self.pay()
        self.status()
        before = len(self.asaas.calls)
        self.status()
        self.assertEqual(len(self.asaas.calls), before)
        self.asaas.payments["pay_1"]["status"] = "RECEIVED"
        cache.clear()
        self.assertEqual(self.status().json()["data"]["payment"]["status"], "PAID")

    def test_admin_cancel_closes_the_charge(self):
        self.pay()
        now = timezone.now()
        admin = AdminUser.objects.create(name="A", email="a@t.local", password_hash="x", role="ADMIN", is_active=True, created_at=now, updated_at=now)
        self.client.cookies[settings.ADMIN_SESSION_COOKIE] = create_admin_session_token(admin)
        r = self.client.patch(f"/api/v1/admin/orders/{self.order.id}/status", {"status": "CANCELED"}, content_type="application/json", **SAME)
        self.assertEqual(r.status_code, 200, r.content)
        self.assertTrue(self.asaas.payments["pay_1"]["deleted"])
        self.reload()
        self.assertEqual((self.order.status, Payment.objects.get().status, self.inv.quantity_reserved), ("CANCELED", "CANCELED", 0))
        self.assertEqual(self.pay(key="depois-cancelar").json()["error"]["code"], "ORDER_NOT_PAYABLE")


class MercadoPagoFlowTests(TwoProvidersBase):
    def check_status(self, provider_status, local):
        self.create_mp()
        self.mp_answers(status=provider_status)
        self.assertEqual(self.mp_hook().status_code, 200)
        self.assertEqual(Payment.objects.get().status, local)
        self.assertEqual(self.reload().payment_status, local)

    def test_pending(self):
        self.check_status("pending", "PENDING")

    def test_rejected(self):
        self.check_status("rejected", "FAILED")

    def test_cancelled_or_expired_at_provider(self):
        self.check_status("cancelled", "CANCELED")

    def test_approved(self):
        self.check_status("approved", "PAID")

    def test_wrong_signature_and_unknown_order(self):
        self.create_mp()
        self.assertEqual(self.mp_hook(secret="outra").status_code, 401)
        self.mp_answers(id="zzz", status="approved", external_reference="nao-existe")
        self.assertTrue(self.mp_hook("zzz").json()["data"]["ignored"])
        self.assertEqual(self.reload().payment_status, "PENDING")

    def test_canceled_locally_but_paid_later_is_recorded(self):
        p = self.create_mp()
        flow.close_locally(p.id, "CANCELED", "provider_switch")
        self.mp_answers(status="approved")
        self.assertTrue(self.mp_hook().json()["data"]["lateApproval"])
        p.refresh_from_db()
        self.assertEqual((p.status, self.reload().status), ("PAID", "PAYMENT_REVIEW"))

    def test_real_charge_in_sandbox_is_cancelled(self):
        self.mp_create.side_effect = None
        self.mp_create.return_value = mp_body(self.order, live_mode=True)
        self.mp_cancel.side_effect = None
        self.mp_cancel.return_value = mp_body(self.order, status="cancelled")
        with mock.patch("apps.payments.gateways.mp_is_test_account", return_value=False):
            res = self.pay("MERCADOPAGO")
        self.assertEqual(res.json()["error"]["code"], "PAYMENT_PROVIDER_REJECTED")
        self.mp_cancel.assert_called_once_with("mp1")
        self.reload()
        self.assertEqual((Payment.objects.get().status, self.inv.quantity_reserved), ("FAILED", 0))

    def test_test_payment_never_approves_a_production_order(self):
        p = self.create_mp()
        p.metadata["environment"] = "production"
        p.save()
        self.mp_answers(status="approved", live_mode=False)
        self.mp_hook()
        self.assertEqual(self.reload().payment_status, "PENDING")

    def test_signature_accepts_seconds_and_milliseconds(self):
        now = 1_700_000_000_000
        for ts in ("1700000000", "1700000000000"):
            v1 = hmac.new(b"s", f"id:1;request-id:r;ts:{ts};".encode(), hashlib.sha256).hexdigest()
            args = dict(x_signature=f"ts={ts},v1={v1}", x_request_id="r", data_id="1", secret="s")
            self.assertTrue(verify_webhook_signature(**args, now_ms=now))
            self.assertFalse(verify_webhook_signature(**args, now_ms=now + 3_600_000))


class IsolationTests(TwoProvidersBase):
    def test_other_customer_and_anonymous_see_nothing(self):
        pid = self.pay().json()["data"]["payment"]["id"]
        now = timezone.now()
        bia = Customer.objects.create(full_name="Bia", email="bia@example.com", created_at=now, updated_at=now)
        other, anon = Client(), Client()
        self.login(other, bia)
        for c in (other, anon):
            for url in (f"checkout/orders/{self.order.id}", f"checkout/orders/{self.order.id}/payment-options", f"checkout/payments/{pid}/status"):
                self.assertEqual(c.get(f"/api/v1/{url}").status_code, 404, url)
            self.assertEqual(self.pay(client=c, key="invasor-123456").status_code, 404)
            self.assertEqual(self.pay(client=c).status_code, 404)  # nem com a chave de outra cliente
        self.assertEqual(self.client.get(f"/api/v1/checkout/orders/{self.order.id}").status_code, 200)
        self.assertEqual(self.client.get("/api/v1/checkout/payments/nao-e-uuid/status").status_code, 404)


@override_settings(SETTINGS_ENCRYPTION_KEY=Fernet.generate_key().decode())
class AdminTests(TwoProvidersBase):
    URL = "/api/v1/admin/settings/asaas"

    def as_role(self, role):
        now = timezone.now()
        defaults = dict(name=role, password_hash="x", role=role, is_active=True, created_at=now, updated_at=now)
        user, _ = AdminUser.objects.get_or_create(email=f"{role.lower()}@t.local", defaults=defaults)
        self.client.cookies[settings.ADMIN_SESSION_COOKIE] = create_admin_session_token(user)

    def save(self, **body):
        return self.client.put(self.URL, body, content_type="application/json", **SAME)

    def run_test(self, status=200, body=None):
        with mock.patch("apps.payments.asaas.http", return_value=(status, body or {"data": []})) as http:
            return self.client.post(f"{self.URL}/test", **SAME).json()["data"], http

    def test_only_admin_manages_providers(self):
        self.assertIn(self.client.get(self.URL).status_code, (401, 403))
        for role in ("MANAGER", "OPERATOR"):
            self.as_role(role)
            self.assertEqual(self.client.get(self.URL).status_code, 403)
            self.assertEqual(self.save(enabled=False).status_code, 403)
            self.assertEqual(self.client.post(f"{self.URL}/test", **SAME).status_code, 403)

    def test_save_test_and_use_panel_key(self):
        self.as_role("ADMIN")
        key = "$aact_hmlg_chave-do-painel::$aach_0002"
        self.assertEqual(self.save(accessToken="$aact_prod_xxxxxxxxxxxx").status_code, 400)
        self.assertEqual(self.save(webhookSecret="curto").status_code, 400)
        res = self.save(accessToken=key, webhookSecret="t" * 40)
        self.assertEqual(res.status_code, 200, res.content)
        self.assertNotIn(key, res.content.decode())
        self.assertNotIn(key, PaymentProviderSetting.objects.get(provider="asaas").access_token_enc)
        self.assertEqual(ps.get_effective_config("asaas").source, "env")
        data, http = self.run_test()
        self.assertEqual((data["test"]["result"], data["source"], data["ready"]), ("OK", "panel", True))
        self.assertEqual(http.call_args.args[:3], ("GET", "https://api-sandbox.asaas.com/v3/payments?limit=1", key))

    def test_production_needs_confirmation_and_drops_sandbox_keys(self):
        self.as_role("ADMIN")
        self.save(accessToken=ASAAS_KEY, webhookSecret="t" * 40)
        self.assertEqual(self.save(environment="production").json()["error"]["code"], "PRODUCTION_CONFIRMATION_REQUIRED")
        res = self.save(environment="production", confirmProduction=True, accessToken="$aact_prod_chave-ficticia")
        self.assertEqual(res.status_code, 200, res.content)
        row = PaymentProviderSetting.objects.get(provider="asaas")
        self.assertEqual((row.environment, row.webhook_secret_enc, row.validated_at), ("production", None, None))
        data, http = self.run_test()
        self.assertTrue(http.call_args.args[1].startswith("https://api.asaas.com/v3/"))
        # Sem token do webhook, Produção não fica pronta (o token do Sandbox não é reaproveitado).
        self.assertFalse(data["ready"])
        self.assertIn("webhook", data["problem"])

    def test_enable_and_disable(self):
        self.as_role("ADMIN")
        self.assertFalse(self.save(enabled=False).json()["data"]["enabled"])
        self.assertTrue(self.save(enabled=True).json()["data"]["enabled"])
        self.assertEqual(self.save(enabled="sim").status_code, 400)

    def test_connection_results(self):
        for status, code, expected in ((401, "invalid_environment", "ENVIRONMENT_MISMATCH"), (401, "invalid_access_token", "INVALID_CREDENTIAL"),
                                       (429, "", "TEMPORARY_FAILURE")):
            with mock.patch("apps.payments.asaas.http", return_value=(status, {"errors": [{"code": code}]})):
                self.assertEqual(ps.test_asaas_connection(ASAAS_KEY, "sandbox"), expected)
        self.assertEqual(ps.test_asaas_connection(ASAAS_KEY, "production"), "ENVIRONMENT_MISMATCH")

    def total(self, query):
        return self.client.get(f"/api/v1/admin/payments?{query}").json()["data"]["pagination"]["total"]

    def test_payments_list_detail_and_sync(self):
        self.pay()
        pid = Payment.objects.get().id
        self.as_role("OPERATOR")
        self.assertEqual((self.total("provider=ASAAS"), self.total("provider=MERCADOPAGO"), self.total("attention=1")), (1, 0, 0))
        d = self.client.get(f"/api/v1/admin/payments/{pid}").json()["data"]["payment"]
        self.assertEqual((d["externalId"], d["providerName"], d["events"][0]["result"]), ("pay_1", "Asaas", "cobrança criada"))
        self.as_role("ADMIN")
        sync = f"/api/v1/admin/payments/{pid}/sync"
        self.assertEqual(self.client.post(sync).status_code, 403)  # origem não confiável
        self.asaas.fail["GET payments"] = (503, None)
        self.assertEqual(self.client.post(sync, **SAME).status_code, 502)
        self.asaas.fail.clear()
        self.asaas.payments["pay_1"].update(status="RECEIVED", value=1.0)
        self.assertEqual(self.client.post(sync, **SAME).json()["data"]["status"], "PAID")
        self.assertEqual(self.total("attention=1"), 1)


class AsaasHttpTests(TestCase):
    CONFIG = {"environment": "sandbox", "api_key": ASAAS_KEY}

    def test_request_headers_and_no_redirect(self):
        opener = mock.MagicMock()
        resp = opener.open.return_value.__enter__.return_value
        resp.status, resp.read.return_value = 200, b'{"data": []}'
        with mock.patch("urllib.request.build_opener", return_value=opener) as build:
            asaas.request("GET", "/payments", params={"limit": 1}, config=self.CONFIG)
        req = opener.open.call_args.args[0]
        self.assertEqual((req.get_header("Access_token"), req.get_header("User-agent")), (ASAAS_KEY, "MYLLER-Loja"))
        self.assertIs(build.call_args.args[0], asaas._NoRedirect)

    def test_key_never_goes_to_the_other_environment(self):
        with mock.patch("apps.payments.asaas.http") as http, self.assertRaises(asaas.AsaasConfigError):
            asaas.request("GET", "/payments", config={**self.CONFIG, "environment": "production"})
        http.assert_not_called()


class DocumentTests(SimpleTestCase):
    def test_types(self):
        cases = ((CPF, "CPF"), ("11.222.333/0001-81", "CNPJ"), ("12.ABC.345/01DE-35", "CNPJ"), ("11.222.333/0001-82", None),
                 ("0" * 11, None), ("", None), (None, None))
        for value, expected in cases:
            self.assertEqual(document_type(value), expected, value)


class SandboxCommandTests(TwoProvidersBase):
    def run_command(self, *args):
        from io import StringIO

        from django.core.management import call_command

        out = StringIO()
        call_command("pix_sandbox_check", *args, stdout=out, stderr=out)
        return out.getvalue()

    def test_creates_reads_and_cancels_without_touching_the_database(self):
        self.assertIn("funcionando", self.run_command("asaas"))
        self.assertTrue(self.asaas.payments["pay_1"]["deleted"])
        self.assertFalse(Payment.objects.exists())

    def test_refuses_production(self):
        from django.core.management.base import CommandError

        env = {"ASAAS_ENVIRONMENT": "production", "ASAAS_API_KEY": "$aact_prod_chave-ficticia"}
        with mock.patch.dict(os.environ, env), self.assertRaisesMessage(CommandError, "Sandbox"):
            self.run_command("asaas")
        self.assertEqual(self.asaas.calls, [])
