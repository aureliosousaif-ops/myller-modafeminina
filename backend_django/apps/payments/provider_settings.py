"""Central de credenciais do Mercado Pago.

- Cifra com Fernet (AES-128-CBC + HMAC-SHA256). A chave vem só da variável
  de ambiente ``MYLLER_SETTINGS_ENCRYPTION_KEY``: nunca do código nem do banco.
- Credenciais do painel só valem depois de um teste de conexão bem-sucedido;
  até lá (e em qualquer falha) valem as variáveis de ambiente de sempre.
- Nada aqui registra, devolve ou loga valores de credenciais.
"""
import hashlib
import logging
import os
from urllib.parse import urlparse
from dataclasses import dataclass

from django.conf import settings

logger = logging.getLogger("myller.payments.settings")

PROVIDER = "mercadopago"
FIELDS = ("access_token", "public_key", "webhook_secret")
FIELD_LABELS = {"access_token": "Access Token", "public_key": "Public Key", "webhook_secret": "Webhook Secret"}
ALLOWED_ENVIRONMENTS = ("sandbox",)  # produção bloqueada nesta fase do projeto (ver mercadopago.get_mp_config)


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


def get_setting_row():
    from .models import PaymentProviderSetting

    return PaymentProviderSetting.objects.filter(provider=PROVIDER).first()


@dataclass
class EffectiveConfig:
    environment: str
    access_token: str
    public_key: str
    webhook_secret: str
    source: str  # "panel" | "env" | "none"


def env_config() -> EffectiveConfig:
    env = (_env("MP_ENVIRONMENT") or "sandbox").lower()
    if env not in ("sandbox", "production"):
        env = "sandbox"
    token = _env("MERCADO_PAGO_ACCESS_TOKEN") or _env("MP_ACCESS_TOKEN")
    pk = _env("MERCADO_PAGO_PUBLIC_KEY") or _env("MP_PUBLIC_KEY")
    secret = _env("MERCADO_PAGO_WEBHOOK_SECRET") or _env("MP_WEBHOOK_SECRET")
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


def get_effective_config() -> EffectiveConfig:
    """Credenciais que os pagamentos usam agora."""
    try:
        row = get_setting_row()
    except Exception:
        row = None  # tabela ainda não migrada: segue com as variáveis
    if row and row.validated_at and row.access_token_enc and row.public_key_enc:
        try:
            vals = panel_values(row)
            fallback = env_config()
            return EffectiveConfig(
                row.environment or "sandbox",
                vals["access_token"],
                vals["public_key"],
                vals["webhook_secret"] or fallback.webhook_secret,
                "panel",
            )
        except SettingsEncryptionUnavailable:
            logger.error("Credenciais validadas do painel não puderam ser decifradas (MYLLER_SETTINGS_ENCRYPTION_KEY ausente ou trocada); usando variáveis de ambiente.")
    return env_config()


# ------------------------------------------------------------------ teste

TEST_RESULTS = {
    "OK": "Conexão validada",
    "INVALID_CREDENTIAL": "Credencial inválida",
    "INCOMPLETE": "Configuração incompleta",
    "TEMPORARY_FAILURE": "Falha temporária",
    "COMMUNICATION_ERROR": "Erro de comunicação",
}


def test_connection(access_token: str, public_key: str) -> str:
    """Consulta a conta (GET /users/me). Não cria pagamento. Devolve só um código de TEST_RESULTS."""
    import urllib.error
    import urllib.request

    if not access_token or not public_key:
        return "INCOMPLETE"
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
            return "OK" if 200 <= resp.status < 300 else "TEMPORARY_FAILURE"
    except urllib.error.HTTPError as e:
        if e.code in (401, 403):
            return "INVALID_CREDENTIAL"
        if e.code == 429 or e.code >= 500:
            return "TEMPORARY_FAILURE"
        return "INVALID_CREDENTIAL" if e.code == 400 else "TEMPORARY_FAILURE"
    except Exception:
        return "COMMUNICATION_ERROR"
