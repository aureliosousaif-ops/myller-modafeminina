"""Central de credenciais dos provedores de PIX (Mercado Pago e Asaas).

- Cifra com Fernet (AES-128-CBC + HMAC-SHA256). A chave vem só da variável
  de ambiente ``MYLLER_SETTINGS_ENCRYPTION_KEY``: nunca do código nem do banco.
- Credenciais do painel só valem depois de um teste de conexão bem-sucedido;
  até lá (e em qualquer falha) valem as variáveis de ambiente de sempre.
- Nada aqui registra, devolve ou loga valores de credenciais.
"""
import hashlib
import json
import logging
import os
from urllib.parse import urlparse
from dataclasses import dataclass

from django.conf import settings

logger = logging.getLogger("myller.payments.settings")

PROVIDER = "mercadopago"
ASAAS = "asaas"
PROVIDERS = (PROVIDER, ASAAS)
PROVIDER_NAMES = {PROVIDER: "Mercado Pago", ASAAS: "Asaas"}
FIELDS = ("access_token", "public_key", "webhook_secret")
FIELD_LABELS = {"access_token": "Access Token", "public_key": "Public Key", "webhook_secret": "Webhook Secret"}
ASAAS_FIELD_LABELS = {"access_token": "API Key", "webhook_secret": "Token do webhook"}
REQUIRED_FIELDS = {PROVIDER: ("access_token", "public_key"), ASAAS: ("access_token",)}
ALLOWED_ENVIRONMENTS = ("sandbox", "production")


class SettingsEncryptionUnavailable(RuntimeError):
    """A chave de criptografia não está configurada ou é inválida."""


def _env(name: str) -> str:
    v = os.environ.get(name)
    return v if v else ""


def _fernet():
    key = getattr(settings, "SETTINGS_ENCRYPTION_KEY", "") or ""
    if not key:
        raise SettingsEncryptionUnavailable("Chave de criptografia não configurada.")
    try:
        from cryptography.fernet import Fernet

        return Fernet(key.encode() if isinstance(key, str) else key)
    except Exception:
        raise SettingsEncryptionUnavailable("Chave de criptografia inválida.") from None


def encryption_ready() -> bool:
    try:
        _fernet()
        return True
    except SettingsEncryptionUnavailable:
        return False


def encrypt(value: str) -> str:
    return _fernet().encrypt(value.encode()).decode()


def decrypt(token: str) -> str:
    from cryptography.fernet import InvalidToken

    try:
        return _fernet().decrypt(token.encode()).decode()
    except InvalidToken:
        raise SettingsEncryptionUnavailable("Não foi possível decifrar a credencial (chave trocada?).") from None


def hint_for(field: str, value: str) -> str:
    """Identificação mascarada: prefixo curto + 4 últimos caracteres."""
    value = value or ""
    if field == "webhook_secret":
        return "••••"  # segredo de baixa entropia: não mostra nenhum caractere
    prefix = value.split("-", 1)[0] + "-" if "-" in value[:10] else ""
    return f"{prefix}••••{value[-4:]}" if len(value) >= 8 else "••••"


def fields_for(provider: str) -> dict:
    return ASAAS_FIELD_LABELS if provider == ASAAS else FIELD_LABELS


def get_setting_row(provider: str = PROVIDER):
    from .models import PaymentProviderSetting

    return PaymentProviderSetting.objects.filter(provider=provider).first()


def is_enabled(provider: str) -> bool:
    """O Mercado Pago já estava em uso: vale ligado sem registro. O Asaas precisa ser ligado no painel."""
    try:
        row = get_setting_row(provider)
    except Exception:
        row = None
    return row.enabled if row else provider == PROVIDER


@dataclass
class EffectiveConfig:
    environment: str
    access_token: str
    public_key: str
    webhook_secret: str
    source: str  # "panel" | "env" | "none"


def _first_env(*names: str) -> str:
    return next((v for v in map(_env, names) if v), "")


def _env_environment(*names: str) -> str:
    env = _first_env(*names).lower()
    return env if env in ALLOWED_ENVIRONMENTS else "sandbox"


def env_config(provider: str = PROVIDER) -> EffectiveConfig:
    if provider == ASAAS:
        key = _env("ASAAS_API_KEY")
        return EffectiveConfig(_env_environment("ASAAS_ENVIRONMENT"), key, "", _env("ASAAS_WEBHOOK_TOKEN"), "env" if key else "none")
    env = _env_environment("MP_ENVIRONMENT", "MERCADOPAGO_ENVIRONMENT")
    token = _first_env("MERCADO_PAGO_ACCESS_TOKEN", "MP_ACCESS_TOKEN", "MERCADOPAGO_ACCESS_TOKEN")
    pk = _first_env("MERCADO_PAGO_PUBLIC_KEY", "MP_PUBLIC_KEY", "MERCADOPAGO_PUBLIC_KEY")
    secret = _first_env("MERCADO_PAGO_WEBHOOK_SECRET", "MP_WEBHOOK_SECRET", "MERCADOPAGO_WEBHOOK_SECRET")
    return EffectiveConfig(env, token, pk, secret, "env" if token and pk else "none")


def panel_values(row) -> dict:
    """Decifra as credenciais do painel. Pode lançar SettingsEncryptionUnavailable."""
    out = {}
    for f in FIELDS:
        enc = getattr(row, f"{f}_enc")
        out[f] = decrypt(enc) if enc else ""
    return out


def fingerprint(*values: str) -> str:
    """Resumo das credenciais testadas: confere que o teste valida exatamente o que está salvo."""
    return hashlib.sha256("\x00".join(values).encode()).hexdigest()


def panel_undecryptable(row) -> bool:
    """Há credenciais validadas no painel que não podem ser lidas (chave ausente ou trocada)."""
    if not (row and row.validated_at and row.access_token_enc):
        return False
    try:
        panel_values(row)
        return False
    except SettingsEncryptionUnavailable:
        return True


def get_effective_config(provider: str = PROVIDER) -> EffectiveConfig:
    """Credenciais que os pagamentos usam agora."""
    try:
        row = get_setting_row(provider)
    except Exception:
        row = None  # tabela ainda não migrada: segue com as variáveis
    if row and row.validated_at and all(getattr(row, f"{f}_enc") for f in REQUIRED_FIELDS[provider]):
        try:
            vals = panel_values(row)
            fallback = env_config(provider)
            environment = row.environment or "sandbox"
            # O segredo das variáveis só completa o painel se for do mesmo ambiente.
            env_secret = fallback.webhook_secret if fallback.environment == environment else ""
            return EffectiveConfig(
                environment,
                vals["access_token"],
                vals["public_key"],
                vals["webhook_secret"] or env_secret,
                "panel",
            )
        except SettingsEncryptionUnavailable:
            logger.error("Credenciais validadas do painel não puderam ser decifradas (MYLLER_SETTINGS_ENCRYPTION_KEY ausente ou trocada); usando variáveis de ambiente.")
    return env_config(provider)


# ------------------------------------------------------------------ teste

TEST_RESULTS = {
    "OK": "Conexão validada",
    "INVALID_CREDENTIAL": "Credencial inválida",
    "INCOMPLETE": "Configuração incompleta",
    "ENVIRONMENT_MISMATCH": "Credencial de outro ambiente",
    "TEMPORARY_FAILURE": "Falha temporária",
    "COMMUNICATION_ERROR": "Erro de comunicação",
}


def test_asaas_connection(api_key: str, environment: str) -> str:
    """Lista uma cobrança (GET /payments?limit=1). Não cria nada e ignora o conteúdo da resposta."""
    from . import asaas

    if not api_key:
        return "INCOMPLETE"
    try:
        asaas.request("GET", "/payments", params={"limit": 1}, config={"environment": environment, "api_key": api_key})
        return "OK"
    except asaas.AsaasConfigError:
        return "ENVIRONMENT_MISMATCH"
    except asaas.AsaasApiError as e:
        if e.code == "invalid_environment":
            return "ENVIRONMENT_MISMATCH"
        if e.http_status in (400, 401, 403):
            return "INVALID_CREDENTIAL"
        return "TEMPORARY_FAILURE" if e.http_status else "COMMUNICATION_ERROR"


def test_connection(access_token: str, public_key: str, environment: str = "sandbox") -> str:
    """Consulta a conta (GET /users/me). Não cria pagamento. Devolve só um código de TEST_RESULTS."""
    import urllib.error
    import urllib.request

    if not access_token or not public_key:
        return "INCOMPLETE"
    if environment == "production" and (access_token.startswith("TEST-") or public_key.startswith("TEST-")):
        return "ENVIRONMENT_MISMATCH"
    base = (getattr(settings, "MERCADO_PAGO_API_BASE_URL", "") or "https://api.mercadopago.com").rstrip("/")
    parsed = urlparse(base)
    if parsed.scheme != "https" or not ((parsed.hostname or "") == "api.mercadopago.com" or (parsed.hostname or "").endswith(".mercadopago.com")):
        return "COMMUNICATION_ERROR"  # nunca envia o token para fora do Mercado Pago
    timeout = max(1.0, int(getattr(settings, "MERCADO_PAGO_TIMEOUT_MS", 10000) or 10000) / 1000)
    req = urllib.request.Request(f"{base}/users/me", method="GET",
                                 headers={"Authorization": f"Bearer {access_token}", "Accept": "application/json"})

    class _NoRedirect(urllib.request.HTTPRedirectHandler):
        def redirect_request(self, *a, **k):
            return None  # não segue redirecionamento levando o Authorization

    opener = urllib.request.build_opener(_NoRedirect)
    try:
        with opener.open(req, timeout=timeout) as resp:
            if not 200 <= resp.status < 300:
                return "TEMPORARY_FAILURE"
            if environment == "production":
                from .mercadopago import looks_like_test_user

                if looks_like_test_user(json.loads(resp.read().decode("utf-8"))):
                    return "ENVIRONMENT_MISMATCH"
            return "OK"
    except urllib.error.HTTPError as e:
        if e.code in (401, 403):
            return "INVALID_CREDENTIAL"
        if e.code == 429 or e.code >= 500:
            return "TEMPORARY_FAILURE"
        return "INVALID_CREDENTIAL" if e.code == 400 else "TEMPORARY_FAILURE"
    except Exception:
        return "COMMUNICATION_ERROR"
