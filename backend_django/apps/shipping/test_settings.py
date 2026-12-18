"""Entregas › Configurações: salvar, editar, validar e usar as configurações nas duas integrações."""
import json
import os
from unittest import mock

from cryptography.fernet import Fernet
from django.test import Client, override_settings

from apps.catalog.models import Product
from apps.orders.test_coupons import SAME
from apps.shipping import config
from apps.shipping.models import ShippingSetting
from apps.shipping.test_integrations import AdminFreightBase

KEY = Fernet.generate_key().decode()
BLANK_ME = {k: "" for k in ("MELHORENVIO_ACCESS_TOKEN", "MELHORENVIO_CLIENT_ID", "MELHORENVIO_CLIENT_SECRET", "MELHORENVIO_USER_AGENT")}
BLANK_CO = {k: "" for k in ("CORREIOS_USERNAME", "CORREIOS_ACCESS_CODE", "CORREIOS_POSTCARD", "CORREIOS_SERVICES")}
STORE = {
    "originCep": "04538-133", "senderName": "MYLLER Moda", "senderCompanyDocument": "00.000.000/0001-91",
    "senderPhone": "(11) 99999-0000", "senderEmail": "loja@example.com", "senderAddress": "Rua Teste", "senderNumber": "10",
    "senderDistrict": "Itaim", "senderCity": "São Paulo", "senderState": "sp",
}


@override_settings(SETTINGS_ENCRYPTION_KEY=KEY)
class SettingsBase(AdminFreightBase):
    def setUp(self):
        super().setUp()
        self.addCleanup(config.invalidate)

    def req(self, method, path, body=None, role="ADMIN", client=None, same=True):
        c = client or self.admins[role]
        extra = SAME if same else {}
        if method == "get":
            return c.get(f"/api/v1/admin/shipping/{path}", **extra)
        return getattr(c, method)(f"/api/v1/admin/shipping/{path}", data=json.dumps(body or {}), content_type="application/json", **extra)

    def calc_body(self):
        return next(b for m, u, h, b in reversed(self.me.calls) if "calculate" in u)


class PermissionTests(SettingsBase):
    def test_only_admin_and_no_secret_in_payload(self):
        res = self.req("get", "settings")
        self.assertEqual(res.status_code, 200)
        self.assertEqual(res["Cache-Control"], "no-store")
        text = res.content.decode()
        for secret in ("token-de-teste", "segredo-de-teste", "codigo-teste"):
            self.assertNotIn(secret, text)
        data = res.json()["data"]
        self.assertEqual(data["melhorEnvio"]["secrets"]["accessToken"], {"set": True, "source": "env", "hint": "••••"})
        self.assertTrue(data["correios"]["active"])
        for role in ("MANAGER", "OPERATOR"):
            self.assertEqual(self.req("get", "settings", role=role).status_code, 403)
            self.assertEqual(self.req("put", "settings/store", STORE, role=role).status_code, 403)
        self.assertEqual(self.req("put", "settings/store", STORE, client=self.client).status_code, 401)  # cliente da loja
        self.assertEqual(self.req("get", "settings", client=Client(HTTP_HOST="localhost")).status_code, 401)
        self.assertEqual(self.req("put", "settings/store", STORE, same=False).status_code, 403)  # outra origem
        self.assertFalse(ShippingSetting.objects.exists())


class StoreSettingsTests(SettingsBase):
    def test_validation(self):
        cases = [
            {"originCep": "123"}, {"senderState": "XX"}, {"senderCompanyDocument": "123"}, {"senderEmail": "x@"},
            {"packageWeightGrams": 300}, {"packageWeightGrams": 0, "packageLengthCm": 1, "packageWidthCm": 1, "packageHeightCm": 1},
            {"declaredValueMode": "FIXED"}, {"declaredValueMode": "OUTRO"},
        ]
        for body in cases:
            self.assertEqual(self.req("put", "settings/store", body).status_code, 400, body)
        self.assertFalse(ShippingSetting.objects.exists())

    def test_save_edit_and_use_origin(self):
        res = self.req("put", "settings/store", STORE)
        self.assertEqual(res.status_code, 200, res.content)
        values = res.json()["data"]["store"]["values"]
        self.assertEqual((values["originCep"], values["senderState"], values["senderCompanyDocument"]), ("04538133", "SP", "00000000000191"))
        self.assertEqual(res.json()["data"]["store"]["updatedBy"], "Pessoa ADMIN")
        self.assertEqual(self._quote().status_code, 200)
        self.assertEqual(self.calc_body()["from"]["postal_code"], "04538133")  # painel vale mais que a variável
        self.assertTrue(any("cepOrigem=04538133" in u for m, u, h, b in self.co.calls))
        # edição: limpar o CEP no painel volta a usar a variável do servidor
        self.req("put", "settings/store", {**STORE, "originCep": ""})
        self._quote()
        self.assertEqual(self.calc_body()["from"]["postal_code"], "01310100")
        self.assertEqual(ShippingSetting.objects.count(), 1)

    def test_default_package_and_declared_value(self):
        Product.objects.filter(id=self.product.id).update(weight_grams=None)
        self.assertEqual(self._quote().status_code, 409)  # sem medidas e sem embalagem padrão
        pkg = {"packageWeightGrams": 650, "packageLengthCm": 32, "packageWidthCm": 24, "packageHeightCm": 6}
        self.req("put", "settings/store", {**pkg, "declaredValueMode": "NONE"})
        self.assertEqual(self._quote().status_code, 200)
        sent = self.calc_body()["products"][0]
        self.assertEqual((sent["weight"], sent["length"], sent["height"], sent["insurance_value"]), (0.65, 32, 6, 0))
        self.req("put", "settings/store", {**pkg, "declaredValueMode": "FIXED", "declaredValueCents": 5000})
        self._quote(qty=2)
        self.assertEqual(self.calc_body()["products"][0]["insurance_value"], 25.0)  # R$ 50 dividido por 2 peças


class IntegrationSettingsTests(SettingsBase):
    def test_melhorenvio_panel_credentials_are_encrypted_and_used(self):
        with mock.patch.dict(os.environ, BLANK_ME):
            self.assertEqual(self._quote().json()["data"]["providers"]["MELHOR_ENVIO"], "not_configured")
            bad = [{"userAgent": "sem email"}, {"redirectUri": "http://x/api/v1/shipping/melhorenvio/callback"}, {"environment": "teste"},
                   {"clientId": "abc"}, {"accessToken": "tem espaço"}]
            for body in bad:
                self.assertEqual(self.req("put", "settings/integrations/melhorenvio", body).status_code, 400, body)
            res = self.req("put", "settings/integrations/melhorenvio", {
                "environment": "sandbox", "userAgent": "MYLLER (tec@example.com)", "accessToken": "painel-token-0000000001234",
                "redirectUri": "https://loja.example.com/api/v1/shipping/melhorenvio/callback", "clientId": "123",
            })
            self.assertEqual(res.status_code, 200, res.content)
            self.assertNotIn("painel-token-0000000001234", res.content.decode())
            self.assertEqual(res.json()["data"]["melhorEnvio"]["secrets"]["accessToken"]["hint"], "••••1234")
            row = ShippingSetting.objects.get(scope="MELHOR_ENVIO")
            self.assertNotIn("painel-token", json.dumps(row.secrets_enc))
            self.assertNotIn("accessToken", row.values)
            self.assertEqual(self._quote().json()["data"]["providers"]["MELHOR_ENVIO"], "ok")
            headers = next(h for m, u, h, b in reversed(self.me.calls) if "calculate" in u)
            self.assertEqual(headers["Authorization"], "Bearer painel-token-0000000001234")
            self.assertEqual(headers["User-Agent"], "MYLLER (tec@example.com)")
            # salvar sem reenviar o segredo mantém o que estava salvo
            self.req("put", "settings/integrations/melhorenvio", {"environment": "sandbox", "userAgent": "MYLLER (tec@example.com)"})
            self.assertEqual(config.get("MELHORENVIO_ACCESS_TOKEN"), "painel-token-0000000001234")
            # remover o segredo
            self.req("put", "settings/integrations/melhorenvio", {"userAgent": "MYLLER (tec@example.com)", "clearSecrets": ["accessToken"]})
            self.assertEqual(config.get("MELHORENVIO_ACCESS_TOKEN"), "")

    def test_correios_panel_settings_used(self):
        with mock.patch.dict(os.environ, BLANK_CO):
            self.assertEqual(self.req("put", "settings/integrations/correios", {"services": [{"code": "123", "name": "X"}]}).status_code, 400)
            self.assertEqual(self.req("put", "settings/integrations/correios", {"postcard": "abc"}).status_code, 400)
            res = self.req("put", "settings/integrations/correios", {
                "environment": "homologacao", "username": "loja-myller", "accessCode": "codigo-do-painel-9876", "postcard": "0067599079",
                "services": [{"code": "03298", "name": "PAC"}, {"code": "", "name": ""}],
            })
            self.assertEqual(res.status_code, 200, res.content)
            co = res.json()["data"]["correios"]
            self.assertTrue(co["active"])
            self.assertEqual(co["values"]["services"], [{"code": "03298", "name": "PAC"}])
            options = self._quote().json()["data"]["options"]
        self.assertEqual({o["key"] for o in options if o["provider"] == "CORREIOS"}, {"CORREIOS:03298"})
        token_call = next(c for c in self.co.calls if "autentica" in c[1])
        import base64

        self.assertEqual(token_call[2]["Authorization"], "Basic " + base64.b64encode(b"loja-myller:codigo-do-painel-9876").decode())
        self.assertEqual(token_call[3]["numero"], "0067599079")

    def test_disable_integration(self):
        res = self.req("put", "settings/integrations/melhorenvio", {"enabled": False, "environment": "sandbox"})
        self.assertFalse(res.json()["data"]["melhorEnvio"]["active"])
        data = self._quote().json()["data"]
        self.assertEqual(data["providers"]["MELHOR_ENVIO"], "disabled")
        self.assertEqual(self.me.count("calculate"), 0)
        self.assertEqual({o["provider"] for o in data["options"]}, {"CORREIOS"})

    def test_secret_requires_encryption_key(self):
        with override_settings(SETTINGS_ENCRYPTION_KEY=""):
            res = self.req("put", "settings/integrations/correios", {"accessCode": "novo-codigo-1234"})
        self.assertEqual(res.status_code, 400)
        self.assertIn("MYLLER_SETTINGS_ENCRYPTION_KEY", res.json()["error"]["message"])
        self.assertFalse(ShippingSetting.objects.exists())

    def test_unknown_provider(self):
        self.assertEqual(self.req("put", "settings/integrations/outra", {}).status_code, 404)


class ConnectionTestTests(SettingsBase):
    def test_success_failure_and_throttle(self):
        res = self.req("post", "settings/integrations/melhorenvio/test")
        self.assertEqual(res.status_code, 200)
        self.assertTrue(res.json()["data"]["ok"])
        me = res.json()["data"]["settings"]["melhorEnvio"]
        self.assertTrue(me["lastCheckOk"])
        self.assertIsNotNone(me["lastCheckAt"])
        self.assertEqual(self.req("post", "settings/integrations/melhorenvio/test").status_code, 429)
        self.co.routes["/token/v1/autentica/cartaopostagem"] = (401, {"msgs": ["Usuário codigo-teste inválido"]})
        res = self.req("post", "settings/integrations/correios/test")
        data = res.json()["data"]
        self.assertFalse(data["ok"])
        self.assertIn("Credencial recusada", data["message"])
        self.assertNotIn("codigo-teste", res.content.decode())
        self.assertFalse(ShippingSetting.objects.get(scope="CORREIOS").last_check_ok)
        self.assertEqual(self.req("post", "settings/integrations/correios/test", role="MANAGER").status_code, 403)

    def test_incomplete_and_reset_after_change(self):
        with mock.patch.dict(os.environ, BLANK_CO):
            data = self.req("post", "settings/integrations/correios/test").json()["data"]
        self.assertFalse(data["ok"])
        self.assertIn("Usuário do Meu Correios", data["message"])
        self.req("put", "settings/integrations/correios", {"environment": "producao", "username": "u"})
        row = ShippingSetting.objects.get(scope="CORREIOS")
        self.assertIsNone(row.last_check_ok)  # mudou credencial/ambiente: teste anterior não vale
