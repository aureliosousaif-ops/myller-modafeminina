"""Central do Mercado Pago: permissões, cifra, validação, fallback e teste de conexão.

Todos os valores abaixo são fictícios de teste; nenhuma chamada de rede real é feita.
"""
import io
import os
import urllib.error
from unittest import mock

from cryptography.fernet import Fernet
from django.conf import settings
from django.test import TestCase, override_settings
from django.utils import timezone

from apps.accounts.models import AdminUser
from apps.accounts.security import create_admin_session_token
from apps.payments import provider_settings as ps
from apps.payments.models import PaymentProviderSetting, PaymentSettingAudit

KEY = Fernet.generate_key().decode()
URL = "/api/v1/admin/settings/mercadopago"
SAME = {"HTTP_SEC_FETCH_SITE": "same-origin"}
FAKE_TOKEN = "TEST-0000000000000000-000000-fakeaccesstokenvalue000000000000-000000000"
FAKE_PK = "TEST-00000000-0000-0000-0000-fakepublickey0"
FAKE_SECRET = "fakewebhooksecretvalue1234567890"
ENV_ONLY = {"MERCADO_PAGO_ACCESS_TOKEN": "TEST-env-token-aaaaaaaa", "MERCADO_PAGO_PUBLIC_KEY": "TEST-env-pk-bbbbbbbb",
            "MERCADO_PAGO_WEBHOOK_SECRET": "env-secret-cccccccc", "MP_ENVIRONMENT": "sandbox"}


def _admin(role):
    now = timezone.now()
    return AdminUser.objects.create(name=f"{role.title()} T", email=f"{role.lower()}@t.local", password_hash="x",
                                    role=role, is_active=True, created_at=now, updated_at=now)


@override_settings(SETTINGS_ENCRYPTION_KEY=KEY)
class ProviderSettingsApiTests(TestCase):
    def setUp(self):
        self.admin = _admin("ADMIN")
        self.manager = _admin("MANAGER")
        self.operator = _admin("OPERATOR")
        p = mock.patch.dict(os.environ, ENV_ONLY, clear=False)
        p.start()
        self.addCleanup(p.stop)

    def login(self, user):
        self.client.cookies[settings.ADMIN_SESSION_COOKIE] = create_admin_session_token(user)

    def save(self, **body):
        return self.client.put(URL, body, content_type="application/json", **SAME)

    def run_test(self, result="OK"):
        with mock.patch.object(ps, "test_connection", return_value=result) as m:
            r = self.client.post(f"{URL}/test", **SAME)
        return r, m

    # --- permissões ------------------------------------------------------
    def test_only_admin(self):
        self.assertIn(self.client.get(URL).status_code, (401, 403))
        for user in (self.manager, self.operator):
            self.login(user)
            self.assertEqual(self.client.get(URL).status_code, 403)
            self.assertEqual(self.save(accessToken=FAKE_TOKEN).status_code, 403)
            self.assertEqual(self.client.post(f"{URL}/test", **SAME).status_code, 403)
            self.assertEqual(self.client.delete(f"{URL}/credentials/access-token", **SAME).status_code, 403)

    def test_cross_site_rejected(self):
        self.login(self.admin)
        r = self.client.put(URL, {"accessToken": FAKE_TOKEN}, content_type="application/json", HTTP_SEC_FETCH_SITE="cross-site")
        self.assertEqual(r.status_code, 403)

    # --- gravação cifrada, sem vazamento ------------------------------
    def test_save_encrypts_masks_and_never_returns_secret(self):
        self.login(self.admin)
        r = self.save(accessToken=FAKE_TOKEN, publicKey=FAKE_PK, webhookSecret=FAKE_SECRET)
        self.assertEqual(r.status_code, 200)
        self.assertEqual(r["Cache-Control"], "no-store")
        for value in (FAKE_TOKEN, FAKE_PK, FAKE_SECRET):
            self.assertNotIn(value, r.content.decode())
            self.assertNotIn(value, self.client.get(URL).content.decode())
        row = PaymentProviderSetting.objects.get()
        self.assertNotIn(FAKE_TOKEN, row.access_token_enc)
        self.assertEqual(ps.decrypt(row.access_token_enc), FAKE_TOKEN)
        self.assertTrue(row.access_token_hint.startswith("TEST-••••") and row.access_token_hint.endswith(FAKE_TOKEN[-4:]))
        panel = r.json()["data"]["panel"]
        self.assertTrue(panel["accessToken"]["configured"])
        self.assertIsNone(panel["validatedAt"])
        audit = PaymentSettingAudit.objects.get()
        self.assertNotIn(FAKE_TOKEN, audit.detail)
        self.assertIn("Access Token", audit.detail)

    def test_empty_field_keeps_existing(self):
        self.login(self.admin)
        self.save(accessToken=FAKE_TOKEN, publicKey=FAKE_PK)
        self.save(accessToken="", publicKey="TEST-11111111-2222-3333-4444-otherpublickey")
        row = PaymentProviderSetting.objects.get()
        self.assertEqual(ps.decrypt(row.access_token_enc), FAKE_TOKEN)

    def test_validation(self):
        self.login(self.admin)
        self.assertEqual(self.save(accessToken="abc").status_code, 400)
        self.assertEqual(self.save(accessToken="Bearer TEST-xxxxxxxxxxxx").status_code, 400)
        self.assertEqual(self.save(accessToken="PROD-xxxxxxxxxxxxxxxx").status_code, 400)
        # As credenciais de teste atuais do Mercado Pago também começam com APP_USR-.
        self.assertEqual(self.save(accessToken="APP_USR-1234567890123456-000000-abcdef").status_code, 200)
        # Produção exige confirmação explícita e nunca aceita credencial TEST-.
        r = self.save(environment="production")
        self.assertEqual((r.status_code, r.json()["error"]["code"]), (409, "PRODUCTION_CONFIRMATION_REQUIRED"))
        self.assertEqual(self.save(environment="production", confirmProduction=True, accessToken=FAKE_TOKEN).status_code, 400)
        self.assertEqual(PaymentProviderSetting.objects.get().environment, "sandbox")
        self.assertEqual(self.save().status_code, 400)

    def test_without_encryption_key_is_read_only(self):
        self.login(self.admin)
        with override_settings(SETTINGS_ENCRYPTION_KEY=""):
            self.assertFalse(self.client.get(URL).json()["data"]["encryptionReady"])
            self.assertEqual(self.save(accessToken=FAKE_TOKEN).status_code, 409)

    # --- só vale depois do teste ---------------------------------------
    def test_panel_used_only_after_successful_test(self):
        from apps.payments.mercadopago import get_mp_config

        self.login(self.admin)
        self.save(accessToken=FAKE_TOKEN, publicKey=FAKE_PK, webhookSecret=FAKE_SECRET)
        self.assertEqual(ps.get_effective_config().source, "env")
        self.assertEqual(get_mp_config()["access_token"], ENV_ONLY["MERCADO_PAGO_ACCESS_TOKEN"])

        r, m = self.run_test("INVALID_CREDENTIAL")
        self.assertEqual(r.json()["data"]["test"]["message"], "Credencial inválida")
        self.assertEqual(ps.get_effective_config().source, "env")

        r, m = self.run_test("OK")
        m.assert_called_once_with(FAKE_TOKEN, FAKE_PK, "sandbox")
        self.assertEqual(r.json()["data"]["source"], "panel")
        eff = ps.get_effective_config()
        self.assertEqual((eff.access_token, eff.public_key, eff.webhook_secret), (FAKE_TOKEN, FAKE_PK, FAKE_SECRET))
        self.assertEqual(get_mp_config()["access_token"], FAKE_TOKEN)
        pub = self.client.get("/api/v1/checkout/config").json()["data"]
        self.assertEqual(pub["publicKey"], FAKE_PK)
        self.assertNotIn(FAKE_TOKEN, str(pub))

        # Trocar uma credencial zera a validação: volta às variáveis até novo teste.
        self.save(publicKey="TEST-99999999-8888-7777-6666-newpublickey00")
        self.assertEqual(ps.get_effective_config().source, "env")

    def test_remove_credential_falls_back(self):
        self.login(self.admin)
        self.save(accessToken=FAKE_TOKEN, publicKey=FAKE_PK)
        self.run_test("OK")
        r = self.client.delete(f"{URL}/credentials/access-token", **SAME)
        self.assertEqual(r.status_code, 200)
        self.assertFalse(r.json()["data"]["panel"]["accessToken"]["configured"])
        self.assertEqual(ps.get_effective_config().source, "env")
        self.assertEqual(self.client.delete(f"{URL}/credentials/nada", **SAME).status_code, 404)

    def test_wrong_encryption_key_falls_back_without_crash(self):
        self.login(self.admin)
        self.save(accessToken=FAKE_TOKEN, publicKey=FAKE_PK)
        self.run_test("OK")
        with override_settings(SETTINGS_ENCRYPTION_KEY=Fernet.generate_key().decode()):
            eff = ps.get_effective_config()
            self.assertEqual(eff.source, "env")
            self.assertEqual(eff.access_token, ENV_ONLY["MERCADO_PAGO_ACCESS_TOKEN"])

    def test_credential_changed_during_test_is_not_validated(self):
        self.login(self.admin)
        self.save(accessToken=FAKE_TOKEN, publicKey=FAKE_PK)

        def swap(token, pk, environment):
            row = PaymentProviderSetting.objects.get()
            row.access_token_enc = ps.encrypt("TEST-swapped-token-never-tested-000")
            row.save()
            return "OK"
        with mock.patch.object(ps, "test_connection", side_effect=swap):
            r = self.client.post(f"{URL}/test", **SAME)
        self.assertNotEqual(r.json()["data"]["test"]["result"], "OK")
        self.assertIsNone(PaymentProviderSetting.objects.get().validated_at)
        self.assertEqual(ps.get_effective_config().source, "env")

    def test_undecryptable_panel_is_flagged(self):
        self.login(self.admin)
        self.save(accessToken=FAKE_TOKEN, publicKey=FAKE_PK)
        self.run_test("OK")
        self.assertFalse(self.client.get(URL).json()["data"]["panelUndecryptable"])
        with override_settings(SETTINGS_ENCRYPTION_KEY=Fernet.generate_key().decode()):
            self.assertTrue(self.client.get(URL).json()["data"]["panelUndecryptable"])

    def test_test_without_panel_uses_env(self):
        self.login(self.admin)
        r, m = self.run_test("OK")
        m.assert_called_once_with(ENV_ONLY["MERCADO_PAGO_ACCESS_TOKEN"], ENV_ONLY["MERCADO_PAGO_PUBLIC_KEY"], "sandbox")
        self.assertEqual(r.json()["data"]["test"]["source"], "env")
        self.assertFalse(PaymentProviderSetting.objects.exists())


class _Resp:
    status = 200

    def __enter__(self):
        return self

    def __exit__(self, *a):
        return False


class ConnectionTestTests(TestCase):
    def _http_error(self, code):
        return urllib.error.HTTPError("https://x", code, "err", {}, io.BytesIO(b"{}"))

    def _opener(self, side_effect):
        opener = mock.Mock()
        opener.open.side_effect = side_effect
        return mock.patch("urllib.request.build_opener", return_value=opener)

    def test_results_and_safe_request(self):
        calls = []

        def ok(req, timeout=None):
            calls.append(req)
            return _Resp()
        with self._opener(ok):
            self.assertEqual(ps.test_connection(FAKE_TOKEN, FAKE_PK), "OK")
        req = calls[0]
        self.assertEqual(req.get_method(), "GET")
        self.assertTrue(req.full_url.endswith("/users/me"))  # consulta a conta; não cria pagamento
        self.assertIsNone(req.data)
        cases = [(self._http_error(401), "INVALID_CREDENTIAL"), (self._http_error(403), "INVALID_CREDENTIAL"),
                 (self._http_error(429), "TEMPORARY_FAILURE"), (self._http_error(503), "TEMPORARY_FAILURE"),
                 (urllib.error.URLError("down"), "COMMUNICATION_ERROR"), (TimeoutError(), "COMMUNICATION_ERROR")]
        for exc, expected in cases:
            with self._opener(exc):
                self.assertEqual(ps.test_connection(FAKE_TOKEN, FAKE_PK), expected)
        with mock.patch("urllib.request.build_opener") as m:
            self.assertEqual(ps.test_connection("", FAKE_PK), "INCOMPLETE")
            m.assert_not_called()

    def test_token_never_sent_outside_mercadopago(self):
        for base in ("http://api.mercadopago.com", "https://evil.example.com", "https://mercadopago.com.evil.io", "https://evilmercadopago.com"):
            with override_settings(MERCADO_PAGO_API_BASE_URL=base), mock.patch("urllib.request.build_opener") as m:
                self.assertEqual(ps.test_connection(FAKE_TOKEN, FAKE_PK), "COMMUNICATION_ERROR")
                m.assert_not_called()
