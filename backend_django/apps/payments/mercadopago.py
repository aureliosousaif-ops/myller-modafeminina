import hashlib
import hmac
import os
from dataclasses import dataclass


class MercadoPagoConfigError(RuntimeError):
    pass


def _env(name: str, default: str = "") -> str:
    v = os.environ.get(name)
    return v if v is not None and v != "" else default


def get_mp_config():
    env = (_env("MP_ENVIRONMENT", "sandbox") or "sandbox").lower()
    if env not in ("sandbox", "production"):
        env = "sandbox"
    access_token = _env("MERCADO_PAGO_ACCESS_TOKEN") or _env("MP_ACCESS_TOKEN")
    public_key = _env("MERCADO_PAGO_PUBLIC_KEY") or _env("MP_PUBLIC_KEY")
    if env == "production":
        # Safety: this project stage must use sandbox only.
        raise MercadoPagoConfigError("MP_ENVIRONMENT=production is not allowed in this project stage.")
    if not access_token or not public_key:
        raise MercadoPagoConfigError("Mercado Pago sandbox credentials are not configured.")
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


def create_payment(payload: dict, idempotency_key: str) -> dict:
    sdk, _cfg = get_mp_client()
    # SDK python uses request_options dict in newer versions; fall back gracefully.
    request_options = {"idempotency_key": idempotency_key}
    try:
        result = sdk.payment().create(payload, request_options)
    except TypeError:
        result = sdk.payment().create(payload)
    # SDK may return {"status": ..., "response": {...}}
    if isinstance(result, dict) and "response" in result:
        return result["response"] or {}
    return result or {}


def get_payment(external_id: str) -> dict:
    sdk, _cfg = get_mp_client()
    result = sdk.payment().get(external_id)
    if isinstance(result, dict) and "response" in result:
        return result["response"] or {}
    return result or {}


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
    ts_ms = int(ts) * 1000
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
