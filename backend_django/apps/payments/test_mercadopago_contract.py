"""Contrato com o SDK oficial mercadopago 2.x (HTTP simulado; nada sai para a rede).

Cobre os achados da auditoria do commit f01913d:
- C1: request_options precisa ser RequestOptions (dict gerava ValueError);
- A2: respostas HTTP de erro do SDK não podem ser tratadas como pagamento criado.
"""
import json
import os
from unittest.mock import patch

from django.test import SimpleTestCase, override_settings

from apps.payments.mercadopago import MercadoPagoApiError, create_payment, get_payment
from apps.payments.models import Payment
from apps.payments.tests import PaymentsBase

MP_ENV = {"MP_ENVIRONMENT": "sandbox", "MERCADO_PAGO_ACCESS_TOKEN": "TEST-token-fake", "MP_PUBLIC_KEY": "TEST-pk-fake"}


class FakeHttpResponse:
    def __init__(self, status_code, body):
        self.status_code = status_code
        self._body = body
        self.content = json.dumps(body).encode() if body is not None else b""

    def json(self):
        return self._body


@patch.dict(os.environ, MP_ENV)
class MercadoPagoSdkContractTests(SimpleTestCase):
    def test_create_payment_sends_stable_idempotency_header_and_returns_body(self):
        body = {"id": 123456, "status": "pending", "point_of_interaction": {"transaction_data": {"qr_code": "000201"}}}
        with patch("requests.Session.request", return_value=FakeHttpResponse(201, body)) as req:
            result = create_payment({"transaction_amount": 10.0, "payment_method_id": "pix"}, "idem-estavel-123")
        self.assertEqual(result["id"], 123456)
        method, url = req.call_args.args[:2]
        self.assertEqual(method, "POST")
        self.assertTrue(url.endswith("/v1/payments"))
        headers = req.call_args.kwargs["headers"]
        self.assertEqual(headers["x-idempotency-key"], "idem-estavel-123")
        self.assertLessEqual(req.call_args.kwargs["timeout"], 10.0)

    def test_client_error_is_definitive(self):
        err = {"message": "invalid payer email", "error": "bad_request", "status": 400}
        with patch("requests.Session.request", return_value=FakeHttpResponse(400, err)):
            with self.assertRaises(MercadoPagoApiError) as ctx:
                create_payment({"transaction_amount": 10.0}, "idem-400-123")
        self.assertEqual(ctx.exception.http_status, 400)
        self.assertTrue(ctx.exception.definitive)

    def test_server_error_and_rate_limit_are_not_definitive(self):
        for status in (500, 429, 408):
            with self.subTest(status=status):
                with patch("requests.Session.request", return_value=FakeHttpResponse(status, {"message": "x"})):
                    with self.assertRaises(MercadoPagoApiError) as ctx:
                        create_payment({"transaction_amount": 10.0}, "idem-5xx-123")
                self.assertFalse(ctx.exception.definitive)

    def test_success_without_id_is_rejected(self):
        with patch("requests.Session.request", return_value=FakeHttpResponse(201, {"status": "pending"})):
            with self.assertRaises(MercadoPagoApiError):
                create_payment({"transaction_amount": 10.0}, "idem-noid-123")

    def test_get_payment_returns_body_and_checks_status(self):
        with patch("requests.Session.request", return_value=FakeHttpResponse(200, {"id": 7, "status": "approved"})) as req:
            self.assertEqual(get_payment("7")["status"], "approved")
        self.assertTrue(req.call_args.args[1].endswith("/v1/payments/7"))
        with patch("requests.Session.request", return_value=FakeHttpResponse(404, {"message": "not found"})):
            with self.assertRaises(MercadoPagoApiError):
                get_payment("7")


@override_settings(SECURE_SSL_REDIRECT=False)
class ProviderRejectionViewTests(PaymentsBase):
    def _pay(self, key):
        return self.client.post(
            f"/api/v1/checkout/orders/{self.order.id}/payments",
            data=json.dumps({"method": "PIX", "idempotencyKey": key, "payerEmail": "a@b.com"}),
            content_type="application/json", HTTP_SEC_FETCH_SITE="same-origin",
        )

    def test_definitive_rejection_fails_payment_and_releases_stock(self):
        with patch("apps.payments.gateways.mp_create_payment", side_effect=MercadoPagoApiError(400, "bad", definitive=True)):
            res = self._pay("idem-rejeitado-1")
        self.assertEqual(res.status_code, 502)
        self.assertEqual(res.json()["error"]["code"], "PAYMENT_PROVIDER_REJECTED")
        p = Payment.objects.get(idempotency_key="idem-rejeitado-1")
        self.assertEqual(p.status, "FAILED")
        self.assertEqual(p.metadata["providerCreateState"], "rejected")
        self.inv.refresh_from_db()
        self.assertEqual(self.inv.quantity_reserved, 0)
        self.order.refresh_from_db()
        self.assertEqual(self.order.payment_status, "FAILED")

        # Uma nova tentativa (nova chave) consegue gerar o PIX.
        ok = {"id": 999, "status": "pending", "point_of_interaction": {"transaction_data": {"qr_code": "000201"}}}
        with patch("apps.payments.gateways.mp_create_payment", return_value=ok):
            res2 = self._pay("idem-rejeitado-2")
        self.assertEqual(res2.status_code, 201)

    def test_uncertain_failure_keeps_reservation_for_same_key_retry(self):
        with patch("apps.payments.gateways.mp_create_payment", side_effect=MercadoPagoApiError(503, "down")):
            res = self._pay("idem-incerto-1")
        self.assertEqual(res.status_code, 502)
        self.assertEqual(res.json()["error"]["code"], "PAYMENT_PROVIDER_ERROR")
        p = Payment.objects.get(idempotency_key="idem-incerto-1")
        self.assertEqual((p.status, p.metadata["providerCreateState"]), ("PENDING", "uncertain"))
        self.inv.refresh_from_db()
        self.assertEqual(self.inv.quantity_reserved, 1)

        ok = {"id": 1001, "status": "pending", "point_of_interaction": {"transaction_data": {"qr_code": "000201"}}}
        with patch("apps.payments.gateways.mp_create_payment", return_value=ok):
            res2 = self._pay("idem-incerto-1")
        self.assertEqual(res2.status_code, 201)
        self.inv.refresh_from_db()
        self.assertEqual(self.inv.quantity_reserved, 1)  # não reservou de novo
