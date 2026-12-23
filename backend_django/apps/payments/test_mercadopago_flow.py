"""PIX pelo Mercado Pago: criação, confirmação, vencimento e permissões. Nenhuma chamada sai do computador."""
import hashlib
import hmac
import json
import os
import time
from datetime import timedelta
from unittest import mock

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
from apps.orders.models import Order
from apps.payments import flow
from apps.payments.documents import document_type
from apps.payments.mercadopago import MercadoPagoApiError, MercadoPagoConfigError, verify_webhook_signature
from apps.payments.models import Payment, PaymentEvent, PaymentProviderSetting
from apps.payments.tests import PaymentsBase

SAME = {"HTTP_SEC_FETCH_SITE": "same-origin"}
CPF = "529.982.247-25"  # CPF fictício, com dígitos verificadores válidos
MP_SECRET = "assinatura-ficticia"


class FakeMercadoPago:
    """Mercado Pago em memória. A mesma chave de idempotência devolve a mesma cobrança."""

    def __init__(self):
        self.payments, self.keys, self.calls, self.payloads, self.fail = {}, {}, [], [], {}

    def _call(self, name):
        self.calls.append(name)
        if name in self.fail:
            raise self.fail[name]

    def create(self, payload, key):
        self._call("create")
        self.payloads.append((payload, key))
        if key not in self.keys:
            pid = f"mp{len(self.payments) + 1}"
            self.keys[key] = pid
            self.payments[pid] = {
                "id": pid, "status": "pending", "currency_id": "BRL", "external_reference": payload["external_reference"],
                "transaction_amount": payload["transaction_amount"], "metadata": dict(payload["metadata"]),
                "point_of_interaction": {"transaction_data": {"qr_code": f"qr-{pid}", "qr_code_base64": "aW1n"}},
            }
        return dict(self.payments[self.keys[key]])

    def get(self, pid):
        self._call("get")
        if pid not in self.payments:
            raise MercadoPagoApiError(404, "not_found", definitive=True)
        return dict(self.payments[pid])

    def cancel(self, pid):
        self._call("cancel")
        self.payments[pid]["status"] = "cancelled"
        return dict(self.payments[pid])


DOWN = MercadoPagoApiError(503, "fora do ar")


@override_settings(SECURE_SSL_REDIRECT=False)
class MercadoPagoBase(PaymentsBase):
    def setUp(self):
        super().setUp()
        cache.clear()
        now = timezone.now()
        self.ana = Customer.objects.create(full_name="Ana Teste", email="ana@example.com", created_at=now, updated_at=now)
        self.order.customer = self.ana
        self.order.save()
        self.login(self.client, self.ana)
        self.mp = FakeMercadoPago()
        for p in (mock.patch.dict(os.environ, {"MERCADO_PAGO_WEBHOOK_SECRET": MP_SECRET}),
                  mock.patch("apps.payments.gateways.mp_create_payment", self.mp.create),
                  mock.patch("apps.payments.gateways.mp_get_payment", self.mp.get),
                  mock.patch("apps.payments.gateways.mp_cancel_payment", self.mp.cancel)):
            p.start()
            self.addCleanup(p.stop)

    def login(self, client, customer):
        _s, token = create_customer_session(customer)
        client.cookies[settings.CUSTOMER_SESSION_COOKIE] = token

    def pay(self, provider="MERCADOPAGO", key="chave-12345678", client=None, **extra):
        body = {"method": "PIX", "provider": provider, "idempotencyKey": key, "payerDocument": CPF, **extra}
        return (client or self.client).post(f"/api/v1/checkout/orders/{self.order.id}/payments", json.dumps(body),
                                            content_type="application/json", **SAME)

    def mp_hook(self, pid="mp1", secret=MP_SECRET, event_id=77):
        ts = str(int(time.time()))
        v1 = hmac.new(secret.encode(), f"id:{pid};request-id:r1;ts:{ts};".encode(), hashlib.sha256).hexdigest()
        return self.client.post(f"/api/v1/payments/webhooks/mercadopago?data.id={pid}&type=payment", json.dumps({"id": event_id, "action": "payment.updated"}),
                                content_type="application/json", HTTP_X_SIGNATURE=f"ts={ts},v1={v1}", HTTP_X_REQUEST_ID="r1")

    def old_asaas(self, **fields):
        """Pagamento de um provedor que a loja não usa mais, como pode existir no banco."""
        now = timezone.now()
        values = dict(order=self.order, provider="ASAAS", method="PIX", status="PENDING", amount_cents=1000, external_id="pay_antigo",
                      idempotency_key="pagamento-antigo", generated_at=now, expires_at=now + timedelta(minutes=30), created_at=now, updated_at=now,
                      metadata={"environment": "production", "asaas": {"status": "PENDING", "qrCode": "codigo-antigo"}})
        return Payment.objects.create(**{**values, **fields})

    def reload(self):
        self.order.refresh_from_db()
        self.inv.refresh_from_db()
        return self.order


class CreateChargeTests(MercadoPagoBase):
    def test_creates_charge_and_qr(self):
        res = self.pay()
        self.assertEqual(res.status_code, 201, res.content)
        p = res.json()["data"]["payment"]
        self.assertEqual((p["provider"], p["status"], p["qrCode"], p["qrCodeBase64"], p["amountCents"]), ("MERCADOPAGO", "PENDING", "qr-mp1", "aW1n", 1000))
        self.assertTrue(p["expiresAt"])
        self.reload()
        self.assertEqual(self.inv.quantity_reserved, 1)
        # O CPF só passa pelo provedor: não fica gravado aqui.
        row = Payment.objects.get()
        self.assertNotIn("52998224725", json.dumps(row.metadata) + "".join(PaymentEvent.objects.values_list("detail", flat=True)))

    def test_invalid_document_is_refused_before_any_call(self):
        for doc in ("111.111.111-11", "52998224724"):
            res = self.pay(payerDocument=doc)
            self.assertEqual((res.status_code, res.json()["error"]["code"]), (400, "INVALID_DOCUMENT"))
        self.assertEqual(self.mp.calls, [])
        self.assertFalse(Payment.objects.exists())

    def test_payload_has_expiration_payer_and_stable_key(self):
        self.pay()
        payload, key = self.mp.payloads[0]
        self.assertEqual(key, Payment.objects.get().idempotency_key)
        self.assertEqual((payload["payment_method_id"], payload["transaction_amount"]), ("pix", 10.0))
        self.assertEqual(payload["payer"]["email"], "ana@example.com")
        self.assertEqual(payload["payer"]["identification"], {"type": "CPF", "number": "52998224725"})
        margin = parse_datetime(payload["date_of_expiration"]) - timezone.now()
        self.assertGreater(margin, timedelta(minutes=30))
        self.assertLess(margin, timedelta(minutes=33))

    def test_browser_cannot_choose_the_amount(self):
        self.assertEqual(self.pay(amountCents=1, value=0.01, totalCents=1).status_code, 201)
        self.assertEqual(self.mp.payments["mp1"]["transaction_amount"], 10.0)

    def test_only_mercadopago_is_accepted(self):
        for other in ("ASAAS", "PAYPAL"):
            self.assertEqual(self.pay(other).json()["error"]["code"], "INVALID_PROVIDER")
        self.assertFalse(Payment.objects.exists())
        options = self.client.get(f"/api/v1/checkout/orders/{self.order.id}/payment-options").json()["data"]["providers"]
        self.assertEqual([o["id"] for o in options], ["MERCADOPAGO"])

    def test_disabled_in_the_panel(self):
        now = timezone.now()
        PaymentProviderSetting.objects.create(provider="mercadopago", enabled=False, created_at=now, updated_at=now)
        self.assertEqual(self.pay().json()["error"]["code"], "PAYMENT_PROVIDER_DISABLED")
        self.assertFalse(Payment.objects.exists())

    def test_unconfigured_provider_reserves_nothing(self):
        with mock.patch("apps.payments.gateways.get_mp_config", side_effect=MercadoPagoConfigError("sem credencial")):
            self.assertEqual(self.pay().status_code, 503)
        self.assertFalse(Payment.objects.exists())
        self.assertEqual(self.reload() and self.inv.quantity_reserved, 0)

    def test_definitive_refusal_releases_stock(self):
        self.mp.fail["create"] = MercadoPagoApiError(400, "Ana CPF 52998224725", definitive=True, code="invalid_value")
        res = self.pay()
        self.assertEqual((res.status_code, res.json()["error"]["code"]), (502, "PAYMENT_PROVIDER_REJECTED"))
        self.reload()
        self.assertEqual((Payment.objects.get().status, self.inv.quantity_reserved), ("FAILED", 0))
        self.assertEqual(PaymentEvent.objects.filter(result="falha", detail="HTTP 400 invalid_value").count(), 1)

    def test_real_charge_in_sandbox_is_cancelled(self):
        real = self.mp.create
        with mock.patch("apps.payments.gateways.mp_is_test_account", return_value=False), \
                mock.patch("apps.payments.gateways.mp_create_payment", lambda *a: {**real(*a), "live_mode": True}):
            res = self.pay()
        self.assertEqual(res.json()["error"]["code"], "PAYMENT_PROVIDER_REJECTED")
        self.assertEqual(self.mp.payments["mp1"]["status"], "cancelled")
        self.reload()
        self.assertEqual((Payment.objects.get().status, self.inv.quantity_reserved), ("FAILED", 0))


class DuplicateAttemptTests(MercadoPagoBase):
    def test_second_click_returns_the_same_charge(self):
        a = self.pay(key="clique-000001").json()["data"]["payment"]
        b = self.pay(key="clique-000002").json()["data"]
        c = self.pay(key="clique-000001").json()["data"]
        self.assertEqual((a["id"], a["id"]), (b["payment"]["id"], c["payment"]["id"]))
        self.assertTrue(b["reused"])
        self.assertEqual(self.mp.calls.count("create"), 1)
        self.reload()
        self.assertEqual(self.inv.quantity_reserved, 1)

    def test_timeout_then_retry_recovers_the_existing_charge(self):
        real, lost = self.mp.create, []

        def lose_first_reply(payload, key):
            result = real(payload, key)
            if not lost:
                lost.append(1)
                raise MercadoPagoApiError(None, "sem resposta", code="network")
            return result

        with mock.patch("apps.payments.gateways.mp_create_payment", lose_first_reply):
            first = self.pay()
            self.assertEqual((first.status_code, first.json()["error"]["code"]), (502, "PAYMENT_PROVIDER_ERROR"))
            again = self.pay(key="outra-chave-123")
        self.assertEqual(again.status_code, 201)
        self.assertEqual(len(self.mp.payments), 1)
        self.assertEqual(again.json()["data"]["payment"]["qrCode"], "qr-mp1")
        self.reload()
        self.assertEqual(self.inv.quantity_reserved, 1)

    def test_request_while_first_is_still_creating(self):
        now = timezone.now()
        Payment.objects.create(order=self.order, provider="MERCADOPAGO", method="PIX", status="PENDING", amount_cents=1000, idempotency_key="em-andamento",
                               generated_at=now, expires_at=now + timedelta(minutes=30), created_at=now, updated_at=now,
                               metadata={"environment": "sandbox", "providerCreateState": "creating", "creatingAt": now.timestamp()})
        self.assertEqual(self.pay().json()["error"]["code"], "PAYMENT_IN_PROGRESS")
        self.assertEqual(self.mp.calls, [])

    def test_key_of_another_order_is_refused(self):
        self.pay()
        self.order.pk = "11111111-1111-4111-8111-111111111111"
        self.order.code, self.order.idempotency_key = "MYL-9", "outro-pedido"
        self.order.save(force_insert=True)
        res = self.pay()
        self.assertEqual((res.status_code, res.json()["error"]["code"]), (409, "IDEMPOTENCY_CONFLICT"))
        self.assertNotIn("qrCode", res.content.decode())


class ChangedCheckoutTests(MercadoPagoBase):
    """Cliente gerou o Pix da entrega, voltou e escolheu retirar na loja."""

    def setUp(self):
        super().setUp()
        info = {"enabled": True, "address": "Rua A, 1", "hours": "", "notes": ""}
        p = mock.patch("apps.shipping.config.pickup", return_value=info)
        p.start()
        self.addCleanup(p.stop)

    def to_pickup(self):
        body = {"customer": {"phone": "11999999999"}, "deliveryMethod": "PICKUP", "idempotencyKey": "order-idem-1",
                "items": [{"externalKey": "p1", "size": "M", "quantity": 1}]}
        return self.client.post("/api/v1/checkout/orders", json.dumps(body), content_type="application/json", **SAME)

    def test_open_pix_is_closed_before_the_change(self):
        self.assertEqual(self.pay().status_code, 201)
        res = self.to_pickup()
        self.assertEqual(res.status_code, 201, res.content)
        self.assertEqual(res.json()["data"]["order"]["shippingCents"], 0)
        self.assertEqual(self.reload().status, "CANCELED")
        self.assertEqual(self.order.payments.get().status, "CANCELED")
        self.assertEqual(self.inv.quantity_reserved, 0)
        self.assertEqual(self.mp.get("mp1")["status"], "cancelled")

    def test_change_is_refused_when_the_pix_cannot_be_closed(self):
        self.assertEqual(self.pay().status_code, 201)
        with mock.patch("apps.payments.flow.shut_at_provider", return_value="uncertain"):
            res = self.to_pickup()
        self.assertEqual((res.status_code, res.json()["error"]["code"]), (409, "PREVIOUS_ORDER_OPEN"))
        self.assertEqual((self.reload().status, self.order.payments.get().status), ("PENDING", "PENDING"))
        self.assertEqual(Order.objects.count(), 1)


class WebhookTests(MercadoPagoBase):
    def check_status(self, provider_status, local):
        self.pay()
        self.mp.payments["mp1"]["status"] = provider_status
        self.assertEqual(self.mp_hook().status_code, 200)
        self.assertEqual(Payment.objects.get().status, local)
        self.assertEqual(self.reload().payment_status, local)

    def test_pending(self):
        self.check_status("pending", "PENDING")

    def test_rejected(self):
        self.check_status("rejected", "FAILED")

    def test_cancelled_or_expired_at_provider(self):
        self.check_status("cancelled", "CANCELED")

    def test_approved_and_repeated_event_does_nothing(self):
        self.check_status("approved", "PAID")
        self.assertEqual((self.order.status, self.inv.quantity_on_hand, self.inv.quantity_reserved), ("PAID", 9, 0))
        self.assertTrue(self.mp_hook().json()["data"]["idempotent"])
        self.assertTrue(self.mp_hook(event_id=78).json()["data"]["idempotent"])
        self.reload()
        self.assertEqual(self.inv.quantity_on_hand, 9)
        self.assertEqual(InventoryMovement.objects.filter(type="OUT").count(), 1)
        event = PaymentEvent.objects.get(event_id="77:mp1")
        self.assertEqual((event.attempts, event.payment.external_id), (2, "mp1"))

    def test_wrong_signature_and_unknown_order(self):
        self.pay()
        self.mp.payments["mp1"]["status"] = "approved"
        self.assertEqual(self.mp_hook(secret="outra").status_code, 401)
        self.assertFalse(PaymentEvent.objects.filter(source="webhook").exists())
        self.mp.payments["zzz"] = {"id": "zzz", "status": "approved", "external_reference": "nao-existe", "transaction_amount": 5, "currency_id": "BRL"}
        self.assertTrue(self.mp_hook("zzz").json()["data"]["ignored"])
        self.assertEqual(self.reload().payment_status, "PENDING")

    def test_amount_mismatch_goes_to_review(self):
        self.pay()
        self.mp.payments["mp1"].update(status="approved", transaction_amount=1.0)
        self.assertTrue(self.mp_hook().json()["data"]["review"])
        self.assertEqual(self.reload().status, "PAYMENT_REVIEW")
        self.assertEqual(self.inv.quantity_on_hand, 10)

    def test_reference_of_another_order_is_not_approved(self):
        self.pay()
        self.mp.payments["mp1"].update(status="approved", external_reference="00000000-0000-0000-0000-000000000000")
        self.assertTrue(self.mp_hook().json()["data"]["review"])
        self.reload()
        self.assertEqual((self.order.status, Payment.objects.get().status), ("PAYMENT_REVIEW", "FAILED"))

    def test_provider_down_answers_500_and_recovers(self):
        self.pay()
        self.mp.payments["mp1"]["status"] = "approved"
        self.mp.fail["get"] = DOWN
        self.assertEqual(self.mp_hook().status_code, 500)
        self.assertEqual(PaymentEvent.objects.get(event_id="77:mp1").result, "falha")
        self.mp.fail.clear()
        self.assertEqual(self.mp_hook().status_code, 200)
        self.assertEqual(self.reload().payment_status, "PAID")

    def test_webhook_before_external_id_is_saved(self):
        self.pay()
        Payment.objects.update(external_id=None)
        self.mp.payments["mp1"]["status"] = "approved"
        self.mp_hook()
        self.assertEqual((self.reload().payment_status, Payment.objects.get().external_id), ("PAID", "mp1"))

    def test_late_event_never_unpays_and_refund_goes_to_review(self):
        self.pay()
        self.mp.payments["mp1"]["status"] = "approved"
        self.mp_hook()
        self.mp.payments["mp1"]["status"] = "pending"  # resposta atrasada
        self.mp_hook()
        self.assertEqual(self.reload().payment_status, "PAID")
        self.mp.payments["mp1"]["status"] = "refunded"
        self.mp_hook()
        self.assertEqual((self.reload().payment_status, self.order.status), ("REFUNDED", "PAYMENT_REVIEW"))

    def test_canceled_locally_but_paid_later_is_recorded(self):
        self.pay()
        p = Payment.objects.get()
        flow.close_locally(p.id, "CANCELED", "admin_cancel")
        self.mp.payments["mp1"]["status"] = "approved"
        self.assertTrue(self.mp_hook().json()["data"]["lateApproval"])
        p.refresh_from_db()
        self.assertEqual((p.status, self.reload().status), ("PAID", "PAYMENT_REVIEW"))

    def test_two_paid_charges_are_flagged_and_refund_keeps_the_sale(self):
        self.pay()
        self.old_asaas(status="PAID", paid_at=timezone.now())
        self.order.status = self.order.payment_status = "PAID"
        self.order.save()
        self.mp.payments["mp1"]["status"] = "approved"
        self.assertTrue(self.mp_hook().json()["data"]["duplicatePayment"])
        self.reload()
        self.assertEqual((self.order.status, self.order.payment_status, self.inv.quantity_reserved, self.inv.quantity_on_hand), ("PAYMENT_REVIEW", "PAID", 0, 10))
        self.assertIn("duas vezes", self.order.admin_note)
        # Devolver o PIX em dobro não desfaz a venda.
        self.mp.payments["mp1"]["status"] = "refunded"
        self.mp_hook()
        self.assertEqual(self.reload().payment_status, "PAID")

    def test_test_payment_never_approves_a_production_order(self):
        self.pay()
        p = Payment.objects.get()
        p.metadata["environment"] = "production"
        p.save()
        self.mp.payments["mp1"].update(status="approved", live_mode=False)
        self.mp_hook()
        self.assertEqual(self.reload().payment_status, "PENDING")

    def test_signature_accepts_seconds_and_milliseconds(self):
        now = 1_700_000_000_000
        for ts in ("1700000000", "1700000000000"):
            v1 = hmac.new(b"s", f"id:1;request-id:r;ts:{ts};".encode(), hashlib.sha256).hexdigest()
            args = dict(x_signature=f"ts={ts},v1={v1}", x_request_id="r", data_id="1", secret="s")
            self.assertTrue(verify_webhook_signature(**args, now_ms=now))
            self.assertFalse(verify_webhook_signature(**args, now_ms=now + 3_600_000))


class ExpirationAndSyncTests(MercadoPagoBase):
    def expire(self):
        Payment.objects.update(expires_at=timezone.now() - timedelta(seconds=1))

    def status(self):
        return self.client.get(f"/api/v1/checkout/payments/{Payment.objects.get().id}/status")

    def run_routine(self):
        with mock.patch.dict(os.environ, {"CRON_SECRET": "segredo-cron"}):
            return self.client.post("/api/v1/internal/payments/expire", HTTP_X_CRON_SECRET="segredo-cron").json()["data"]

    def cancel_order(self):
        now = timezone.now()
        admin = AdminUser.objects.create(name="A", email="a@t.local", password_hash="x", role="ADMIN", is_active=True, created_at=now, updated_at=now)
        self.client.cookies[settings.ADMIN_SESSION_COOKIE] = create_admin_session_token(admin)
        return self.client.patch(f"/api/v1/admin/orders/{self.order.id}/status", {"status": "CANCELED"}, content_type="application/json", **SAME)

    def test_expired_charge_is_cancelled_at_provider(self):
        self.pay()
        self.expire()
        p = self.status().json()["data"]["payment"]
        self.assertEqual((p["status"], p["qrCode"]), ("EXPIRED", None))
        self.assertEqual(self.mp.payments["mp1"]["status"], "cancelled")
        self.reload()
        self.assertEqual((self.inv.quantity_reserved, self.order.payment_status), (0, "EXPIRED"))
        self.assertEqual(self.pay(key="nova-tentativa").status_code, 201)

    def test_paid_just_before_expiring_is_approved(self):
        self.pay()
        self.expire()
        self.mp.payments["mp1"]["status"] = "approved"
        self.assertEqual(self.status().json()["data"]["payment"]["status"], "PAID")
        self.assertEqual(self.reload().status, "PAID")

    def test_paid_between_check_and_cancel(self):
        self.pay()
        self.expire()

        def paid_meanwhile(pid):
            self.mp.payments[pid]["status"] = "approved"
            raise MercadoPagoApiError(400, "2018", definitive=True)

        with mock.patch("apps.payments.gateways.mp_cancel_payment", paid_meanwhile):
            self.assertEqual(self.status().json()["data"]["payment"]["status"], "PAID")

    def test_provider_down_on_expiry_is_retried_by_the_routine(self):
        self.pay()
        self.expire()
        self.mp.fail["get"] = DOWN
        self.assertEqual(self.run_routine()["processed"], 1)
        self.assertEqual(Payment.objects.get().metadata["closeState"], "uncertain")
        self.assertEqual(self.mp.payments["mp1"]["status"], "pending")
        self.mp.fail.clear()
        self.assertEqual(self.run_routine(), {"processed": 0, "closed": 1})
        self.assertEqual(self.mp.payments["mp1"]["status"], "cancelled")
        self.assertNotIn("closeState", Payment.objects.get().metadata)

    def test_paid_after_expiring_goes_to_review(self):
        self.pay()
        self.expire()
        self.mp.fail["get"] = DOWN
        self.status()
        self.mp.fail.clear()
        self.mp.payments["mp1"]["status"] = "approved"
        self.assertTrue(self.mp_hook().json()["data"]["lateApproval"])
        self.assertEqual((self.reload().status, self.order.payment_status, self.inv.quantity_on_hand), ("PAYMENT_REVIEW", "PAID", 10))

    def test_status_page_confirms_without_webhook_and_is_throttled(self):
        self.pay()
        self.status()
        before = len(self.mp.calls)
        self.status()
        self.assertEqual(len(self.mp.calls), before)
        self.mp.payments["mp1"]["status"] = "approved"
        cache.clear()
        self.assertEqual(self.status().json()["data"]["payment"]["status"], "PAID")

    def test_admin_cancel_closes_the_charge(self):
        self.pay()
        r = self.cancel_order()
        self.assertEqual(r.status_code, 200, r.content)
        self.assertEqual(self.mp.payments["mp1"]["status"], "cancelled")
        self.reload()
        self.assertEqual((self.order.status, Payment.objects.get().status, self.inv.quantity_reserved), ("CANCELED", "CANCELED", 0))
        self.assertEqual(self.pay(key="depois-cancelar").json()["error"]["code"], "ORDER_NOT_PAYABLE")

    def test_old_provider_open_charge_blocks_a_second_one_until_it_expires(self):
        self.old_asaas()
        p = self.status().json()["data"]["payment"]
        self.assertEqual((p["status"], p["qrCode"]), ("PENDING", None))
        res = self.pay()
        self.assertEqual((res.status_code, res.json()["error"]["code"]), (409, "ACTIVE_PAYMENT"))
        self.assertEqual(self.mp.calls, [])
        self.expire()
        self.assertEqual(self.pay().status_code, 201)
        self.assertEqual(sorted(Payment.objects.values_list("provider", "status")), [("ASAAS", "EXPIRED"), ("MERCADOPAGO", "PENDING")])
        self.assertEqual(self.run_routine()["closed"], 0)

    def test_order_with_old_provider_can_be_cancelled(self):
        self.old_asaas()
        self.assertEqual(self.cancel_order().status_code, 200)
        self.assertEqual((self.reload().status, Payment.objects.get().status), ("CANCELED", "CANCELED"))


class IsolationTests(MercadoPagoBase):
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


class AdminTests(MercadoPagoBase):
    def as_role(self, role):
        now = timezone.now()
        defaults = dict(name=role, password_hash="x", role=role, is_active=True, created_at=now, updated_at=now)
        user, _ = AdminUser.objects.get_or_create(email=f"{role.lower()}@t.local", defaults=defaults)
        self.client.cookies[settings.ADMIN_SESSION_COOKIE] = create_admin_session_token(user)

    def total(self, query):
        return self.client.get(f"/api/v1/admin/payments?{query}").json()["data"]["pagination"]["total"]

    def test_payments_list_detail_and_sync(self):
        self.pay()
        pid = Payment.objects.get().id
        self.as_role("OPERATOR")
        self.assertEqual((self.total("provider=MERCADOPAGO"), self.total("attention=1")), (1, 0))
        d = self.client.get(f"/api/v1/admin/payments/{pid}").json()["data"]["payment"]
        self.assertEqual((d["externalId"], d["providerName"], d["events"][0]["result"]), ("mp1", "Mercado Pago", "cobrança criada"))
        self.as_role("ADMIN")
        sync = f"/api/v1/admin/payments/{pid}/sync"
        self.assertEqual(self.client.post(sync).status_code, 403)  # origem não confiável
        self.mp.fail["get"] = DOWN
        self.assertEqual(self.client.post(sync, **SAME).status_code, 502)
        self.mp.fail.clear()
        self.mp.payments["mp1"].update(status="approved", transaction_amount=1.0)
        self.assertEqual(self.client.post(sync, **SAME).json()["data"]["status"], "PAID")
        self.assertEqual(self.total("attention=1"), 1)

    def test_old_provider_history_stays_readable(self):
        p = self.old_asaas(status="PAID", paid_at=timezone.now())
        self.as_role("ADMIN")
        self.assertEqual(self.total("status=PAID"), 1)
        r = self.client.get(f"/api/v1/admin/payments/{p.id}")
        self.assertEqual((r.status_code, r.json()["data"]["payment"]["externalId"]), (200, "pay_antigo"))
        self.assertLess(self.client.post(f"/api/v1/admin/payments/{p.id}/sync", **SAME).status_code, 500)

    def test_removed_provider_has_no_routes(self):
        self.as_role("ADMIN")
        self.assertEqual(self.client.get("/api/v1/admin/settings/asaas").status_code, 404)
        self.assertEqual(self.client.post("/api/v1/payments/webhooks/asaas", {}, content_type="application/json").status_code, 404)


class DocumentTests(SimpleTestCase):
    def test_types(self):
        cases = ((CPF, "CPF"), ("11.222.333/0001-81", "CNPJ"), ("12.ABC.345/01DE-35", "CNPJ"), ("11.222.333/0001-82", None),
                 ("0" * 11, None), ("", None), (None, None))
        for value, expected in cases:
            self.assertEqual(document_type(value), expected, value)


class SandboxCommandTests(MercadoPagoBase):
    def run_command(self):
        from io import StringIO

        from django.core.management import call_command

        out = StringIO()
        call_command("pix_sandbox_check", stdout=out, stderr=out)
        return out.getvalue()

    def test_creates_reads_and_cancels_without_touching_the_database(self):
        self.assertIn("funcionando", self.run_command())
        self.assertEqual(self.mp.payments["mp1"]["status"], "cancelled")
        self.assertFalse(Payment.objects.exists())

    def test_refuses_production(self):
        from django.core.management.base import CommandError

        with mock.patch("apps.payments.gateways.get_mp_config", return_value={"environment": "production"}), \
                self.assertRaisesMessage(CommandError, "Sandbox"):
            self.run_command()
        self.assertEqual(self.mp.calls, [])
