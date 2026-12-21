import hashlib
import hmac
import os

from .errors import ProviderApiError, ProviderConfigError, is_definitive


class MercadoPagoConfigError(ProviderConfigError):
    pass


class MercadoPagoApiError(ProviderApiError):
    """Resposta HTTP de erro do Mercado Pago (o SDK 2.x não lança exceção sozinho)."""

    label = "Mercado Pago"


def _timeout_seconds() -> float:
    try:
        return max(1.0, int(_env("MERCADO_PAGO_TIMEOUT_MS", "10000")) / 1000)
    except ValueError:
        return 10.0


def _unwrap(result, *, require_id: bool) -> dict:
    """Valida o envelope {"status": <http>, "response": {...}} do SDK 2.x."""
    if not isinstance(result, dict) or not isinstance(result.get("status"), int):
        raise MercadoPagoApiError(None, "resposta inesperada do SDK")
    http_status = result["status"]
    body = result.get("response")
    if not 200 <= http_status < 300:
        message = ""
        if isinstance(body, dict):
            message = str(body.get("message") or body.get("error") or "")[:200]
        raise MercadoPagoApiError(http_status, message, definitive=is_definitive(http_status))
    if not isinstance(body, dict):
        raise MercadoPagoApiError(http_status, "corpo vazio ou inválido")
    if require_id and not body.get("id"):
        raise MercadoPagoApiError(http_status, "resposta sem id de pagamento")
    return body


def _env(name: str, default: str = "") -> str:
    v = os.environ.get(name)
    return v if v is not None and v != "" else default


def get_mp_config():
    # Painel (cifrado e validado) quando houver; senão as variáveis de ambiente de sempre.
    from .provider_settings import get_effective_config

    eff = get_effective_config()
    env = eff.environment if eff.environment in ("sandbox", "production") else "sandbox"
    access_token = eff.access_token
    public_key = eff.public_key
    if not access_token or not public_key:
        raise MercadoPagoConfigError("O Mercado Pago ainda não está configurado.")
    if env == "production":
        # Credencial de teste em Produção geraria PIX que ninguém consegue pagar de verdade.
        if access_token.startswith("TEST-") or public_key.startswith("TEST-"):
            raise MercadoPagoConfigError("As credenciais do Mercado Pago são de teste, mas o ambiente é Produção.")
        if not eff.webhook_secret:
            raise MercadoPagoConfigError("O Mercado Pago em Produção exige a assinatura secreta do webhook.")
    return {"environment": env, "access_token": access_token, "public_key": public_key}


def assert_sandbox_ready():
    return get_mp_config()


def get_mp_client():
    cfg = assert_sandbox_ready()
    try:
        from mercadopago import SDK
    except Exception as e:
        raise MercadoPagoConfigError("mercadopago SDK is not installed.") from e
    sdk = SDK(cfg["access_token"])
    return sdk, cfg


def _request_options(idempotency_key: str | None = None):
    from mercadopago.config import RequestOptions

    headers = {"x-idempotency-key": idempotency_key} if idempotency_key else None
    # O SDK 2.x exige RequestOptions (um dict comum gera ValueError).
    # A chave de idempotência precisa ser estável entre tentativas: sem o
    # header, o SDK gera um UUID novo a cada chamada.
    return RequestOptions(custom_headers=headers, connection_timeout=_timeout_seconds())


def create_payment(payload: dict, idempotency_key: str) -> dict:
    sdk, _cfg = get_mp_client()
    result = sdk.payment().create(payload, _request_options(idempotency_key))
    return _unwrap(result, require_id=True)


def get_payment(external_id: str) -> dict:
    sdk, _cfg = get_mp_client()
    result = sdk.payment().get(external_id, _request_options())
    return _unwrap(result, require_id=True)


def cancel_payment(external_id: str) -> dict:
    """Só é aceito para pending, in_process e authorized (senão o Mercado Pago devolve erro 2018)."""
    sdk, _cfg = get_mp_client()
    result = sdk.payment().update(external_id, {"status": "cancelled"}, _request_options(f"cancel-{external_id}"))
    return _unwrap(result, require_id=True)


def is_test_account() -> bool:
    """A credencial em uso é de um usuário de teste? Na dúvida, False."""
    sdk, _cfg = get_mp_client()
    body = _unwrap(sdk.user().get(_request_options()), require_id=True)
    return looks_like_test_user(body)


def looks_like_test_user(account) -> bool:
    if not isinstance(account, dict):
        return False
    tags = account.get("tags")
    return bool((isinstance(tags, list) and "test_user" in tags) or str(account.get("email") or "").endswith("@testuser.com"))


def map_mp_status(status: str) -> dict:
    s = (status or "").lower()
    if s == "approved":
        return {"payment_status": "PAID", "order_status": "PAID"}
    if s in ("pending", "in_process", "authorized"):
        return {"payment_status": "PENDING"}
    if s == "rejected":
        return {"payment_status": "FAILED"}
    if s == "cancelled":
        return {"payment_status": "CANCELED"}
    if s in ("refunded", "charged_back"):
        return {"payment_status": "REFUNDED"}
    return {"payment_status": "PENDING"}


def is_final_failure(status: str) -> bool:
    return status in ("FAILED", "CANCELED")


def verify_webhook_signature(*, x_signature: str | None, x_request_id: str | None, data_id: str | None, secret: str | None, now_ms: int | None = None, tolerance_seconds: int = 300) -> bool:
    if not x_signature or not x_request_id or not data_id or not secret:
        return False
    parts = {}
    for p in x_signature.split(","):
        if "=" not in p:
            continue
        k, v = p.split("=", 1)
        parts[k.strip()] = v.strip()
    ts = parts.get("ts")
    v1 = parts.get("v1")
    if not ts or not v1 or not ts.isdigit() or not all(c in "0123456789abcdefABCDEF" for c in v1):
        return False
    # O validador oficial documenta ts em milissegundos e o calcula em segundos: aceita os dois.
    ts_ms = int(ts) if len(ts) >= 13 else int(ts) * 1000
    import time as _time
    now = now_ms if now_ms is not None else int(_time.time() * 1000)
    if abs(now - ts_ms) > tolerance_seconds * 1000:
        return False
    manifest = f"id:{data_id};request-id:{x_request_id};ts:{ts};"
    expected = hmac.new(secret.encode(), manifest.encode(), hashlib.sha256).hexdigest()
    try:
        a = bytes.fromhex(expected)
        b = bytes.fromhex(v1)
    except Exception:
        return False
    if len(a) != len(b):
        return False
    return hmac.compare_digest(a, b)
