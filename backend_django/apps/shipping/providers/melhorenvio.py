"""Integração Melhor Envio (API v2), conforme https://docs.melhorenvio.com.br/.

- Autenticação OAuth2: /oauth/authorize (navegador) e POST /oauth/token (authorization_code e
  refresh_token). Access token vale 30 dias e refresh token 45 dias.
- Cotação: POST /api/v2/me/shipment/calculate (por produtos; usa custom_price e custom_delivery_range).
- Etiqueta: POST /api/v2/me/cart -> POST /api/v2/me/shipment/checkout -> POST /api/v2/me/shipment/generate
  -> POST /api/v2/me/shipment/print. Remoção do carrinho: DELETE /api/v2/me/cart/{id}.
- Situação: POST /api/v2/me/shipment/tracking. Webhook com cabeçalho X-ME-Signature (HMAC-SHA256 do corpo
  com o secret do aplicativo).

Os tokens ficam só no servidor: variável MELHORENVIO_ACCESS_TOKEN ou tabela shipping_integration_tokens
(cifrados). Nada disso é registrado em log nem devolvido ao navegador.
"""
import base64
import hashlib
import hmac
import urllib.parse
from datetime import timedelta

from django.utils import timezone

from .base import NotConfigured, ProviderError, ShippingOption, Unauthorized, env, error_summary, http_json, money_to_cents

PROVIDER = "MELHOR_ENVIO"
LABEL = "Melhor Envio"
BASES = {"sandbox": "https://sandbox.melhorenvio.com.br", "production": "https://melhorenvio.com.br"}
# Só as permissões que a integração usa (a documentação pede o mínimo necessário).
SCOPES = "shipping-calculate cart-read cart-write shipping-checkout shipping-generate shipping-print shipping-tracking orders-read"
SENDER_FIELDS = {
    "name": "MELHORENVIO_SENDER_NAME",
    "phone": "MELHORENVIO_SENDER_PHONE",
    "email": "MELHORENVIO_SENDER_EMAIL",
    "document": "MELHORENVIO_SENDER_DOCUMENT",
    "company_document": "MELHORENVIO_SENDER_COMPANY_DOCUMENT",
    "state_register": "MELHORENVIO_SENDER_STATE_REGISTER",
    "address": "MELHORENVIO_SENDER_ADDRESS",
    "number": "MELHORENVIO_SENDER_NUMBER",
    "complement": "MELHORENVIO_SENDER_COMPLEMENT",
    "district": "MELHORENVIO_SENDER_DISTRICT",
    "city": "MELHORENVIO_SENDER_CITY",
    "state_abbr": "MELHORENVIO_SENDER_STATE",
}
SENDER_REQUIRED = ("name", "address", "number", "district", "city", "state_abbr")


def environment():
    value = env("MELHORENVIO_ENVIRONMENT", "sandbox").lower()
    return value if value in BASES else "sandbox"


def base_url():
    return BASES[environment()]


def origin_cep():
    from apps.shipping.cep import normalize_cep

    return normalize_cep(env("STORE_ORIGIN_CEP"))


def missing_settings(*, for_labels=False):
    missing = []
    if not origin_cep():
        missing.append("STORE_ORIGIN_CEP")
    if not env("MELHORENVIO_USER_AGENT"):
        missing.append("MELHORENVIO_USER_AGENT")
    if not env("MELHORENVIO_ACCESS_TOKEN"):
        for name in ("MELHORENVIO_CLIENT_ID", "MELHORENVIO_CLIENT_SECRET", "MELHORENVIO_REDIRECT_URI"):
            if not env(name):
                missing.append(name)
    if for_labels:
        missing += [SENDER_FIELDS[f] for f in SENDER_REQUIRED if not env(SENDER_FIELDS[f])]
        if not env(SENDER_FIELDS["document"]) and not env(SENDER_FIELDS["company_document"]):
            missing.append("MELHORENVIO_SENDER_DOCUMENT ou MELHORENVIO_SENDER_COMPANY_DOCUMENT")
    return missing


def _stored_token():
    from apps.shipping.models import IntegrationToken

    return IntegrationToken.objects.filter(provider=PROVIDER, environment=environment()).first()


def is_connected():
    return bool(env("MELHORENVIO_ACCESS_TOKEN")) or _stored_token() is not None


def is_configured():
    return not missing_settings() and is_connected()


def _headers(token=None):
    headers = {"User-Agent": env("MELHORENVIO_USER_AGENT"), "Accept": "application/json"}
    if token:
        headers["Authorization"] = f"Bearer {token}"
    return headers


# ---------------- OAuth ----------------
def authorize_url(state):
    if missing_settings():
        raise NotConfigured("Configure o Melhor Envio antes de conectar.")
    query = urllib.parse.urlencode({
        "client_id": env("MELHORENVIO_CLIENT_ID"),
        "redirect_uri": env("MELHORENVIO_REDIRECT_URI"),
        "response_type": "code",
        "state": state,
        "scope": SCOPES,
    }, quote_via=urllib.parse.quote)
    return f"{base_url()}/oauth/authorize?{query}"


def _token_request(body):
    status, data = http_json("POST", f"{base_url()}/oauth/token", headers=_headers(), body=body, provider=LABEL)
    if status != 200 or not isinstance(data, dict) or not data.get("access_token"):
        raise Unauthorized("O Melhor Envio recusou a autorização. Conecte a conta de novo.", status=status)
    return data


def _client_id():
    raw = env("MELHORENVIO_CLIENT_ID")
    return int(raw) if raw.isdigit() else raw  # a documentação descreve client_id como inteiro


def _save_tokens(data, actor_name=""):
    from apps.payments.provider_settings import encrypt
    from apps.shipping.models import IntegrationToken

    now = timezone.now()
    expires = now + timedelta(seconds=int(data.get("expires_in") or 0)) if data.get("expires_in") else None
    IntegrationToken.objects.update_or_create(
        provider=PROVIDER,
        defaults={
            "environment": environment(),
            "access_token_enc": encrypt(data["access_token"]),
            "refresh_token_enc": encrypt(data["refresh_token"]) if data.get("refresh_token") else None,
            "expires_at": expires,
            "connected_by_name": (actor_name or "")[:191],
            "connected_at": now,
            "updated_at": now,
        },
    )


def exchange_code(code, actor_name=""):
    data = _token_request({
        "grant_type": "authorization_code",
        "client_id": _client_id(),
        "client_secret": env("MELHORENVIO_CLIENT_SECRET"),
        "redirect_uri": env("MELHORENVIO_REDIRECT_URI"),
        "code": code,
    })
    _save_tokens(data, actor_name)


def _refresh(row):
    from apps.payments.provider_settings import decrypt

    if not row or not row.refresh_token_enc or not env("MELHORENVIO_CLIENT_SECRET"):
        raise Unauthorized("Autorização do Melhor Envio expirada. Conecte a conta de novo.")
    data = _token_request({
        "grant_type": "refresh_token",
        "client_id": _client_id(),
        "client_secret": env("MELHORENVIO_CLIENT_SECRET"),
        "refresh_token": decrypt(row.refresh_token_enc),
    })
    _save_tokens(data, row.connected_by_name)
    return data["access_token"]


def _access_token(force_refresh=False):
    fixed = env("MELHORENVIO_ACCESS_TOKEN")
    if fixed:
        return fixed
    from apps.payments.provider_settings import decrypt

    row = _stored_token()
    if not row:
        raise NotConfigured("Melhor Envio não conectado.")
    if force_refresh or (row.expires_at and row.expires_at - timezone.now() < timedelta(days=2)):
        return _refresh(row)
    return decrypt(row.access_token_enc)


def _api(method, path, body=None, timeout=None):
    """Chama a API com o token; em 401 renova uma vez e repete (orientação da documentação)."""
    token = _access_token()
    kwargs = {"headers": _headers(token), "body": body, "provider": LABEL}
    if timeout:
        kwargs["timeout"] = timeout
    status, data = http_json(method, f"{base_url()}{path}", **kwargs)
    if status == 401 and not env("MELHORENVIO_ACCESS_TOKEN"):
        kwargs["headers"] = _headers(_access_token(force_refresh=True))
        status, data = http_json(method, f"{base_url()}{path}", **kwargs)
    if status == 401:
        raise Unauthorized("O Melhor Envio não aceitou o token. Conecte a conta de novo.", status=401)
    return status, data


# ---------------- Cotação ----------------
def quote(to_cep, items):
    """items: [{id, weight_grams, length_cm, width_cm, height_cm, unit_cents, quantity}]."""
    if not is_configured():
        raise NotConfigured("Melhor Envio não configurado.")
    from apps.shipping import config

    mode, fixed = config.declared_value()
    units = sum(int(it["quantity"]) for it in items) or 1

    def insured(it):
        if mode == "NONE":
            return 0
        if mode == "FIXED":
            return round(fixed / units / 100, 2)
        return round(it["unit_cents"] / 100, 2)

    body = {
        "from": {"postal_code": origin_cep()},
        "to": {"postal_code": to_cep},
        "products": [
            {
                "id": it["id"],
                "width": int(it["width_cm"]),
                "height": int(it["height_cm"]),
                "length": int(it["length_cm"]),
                "weight": round(it["weight_grams"] / 1000, 3),
                "insurance_value": insured(it),
                "quantity": int(it["quantity"]),
            }
            for it in items
        ],
        "options": {"receipt": False, "own_hand": False},
    }
    status, data = _api("POST", "/api/v2/me/shipment/calculate", body)
    if status != 200 or not isinstance(data, list):
        raise ProviderError("Melhor Envio não devolveu a cotação.", status=status, detail=error_summary(data))
    return [opt for opt in (_option(s) for s in data) if opt]


def _option(service):
    """Converte um serviço da cotação. Ignora serviços com erro ou sem preço (indisponíveis no trecho)."""
    if not isinstance(service, dict) or service.get("error") or service.get("id") is None:
        return None
    price = money_to_cents(service.get("custom_price") if service.get("custom_price") is not None else service.get("price"))
    if price is None:
        return None
    rng = service.get("custom_delivery_range") or service.get("delivery_range") or {}
    days = service.get("custom_delivery_time") or service.get("delivery_time")
    company = service.get("company") or {}
    packages = [
        {
            "weightKg": p.get("weight"),
            "dimensions": p.get("dimensions"),
            "format": p.get("format"),
            "insuranceValue": p.get("insurance_value"),
        }
        for p in (service.get("packages") or [])
        if isinstance(p, dict)
    ]
    return ShippingOption(
        provider=PROVIDER,
        service_id=str(service["id"]),
        carrier=str(company.get("name") or "")[:60] or "Transportadora",
        service=str(service.get("name") or "")[:60] or "Serviço",
        price_cents=price,
        days_min=rng.get("min") or days,
        days_max=rng.get("max") or days,
        package={"packages": packages},
    )


# ---------------- Etiquetas ----------------
def sender():
    data = {key: env(name) for key, name in SENDER_FIELDS.items()}
    data["postal_code"] = origin_cep()
    data["country_id"] = "BR"
    return {k: v for k, v in data.items() if v}


def cart_add(payload):
    status, data = _api("POST", "/api/v2/me/cart", payload, timeout=20)
    if status not in (200, 201) or not isinstance(data, dict) or not data.get("id"):
        raise ProviderError("O Melhor Envio não aceitou a etiqueta.", status=status, detail=error_summary(data))
    return data


def cart_remove(order_id):
    status, data = _api("DELETE", f"/api/v2/me/cart/{urllib.parse.quote(order_id, safe='')}")
    if status not in (200, 204):
        raise ProviderError("Não foi possível remover a etiqueta do carrinho.", status=status, detail=error_summary(data))


def checkout(order_ids):
    status, data = _api("POST", "/api/v2/me/shipment/checkout", {"orders": list(order_ids)}, timeout=30)
    if status != 200 or not isinstance(data, dict) or not data.get("purchase"):
        raise ProviderError("A compra da etiqueta não foi concluída.", status=status, detail=error_summary(data))
    return data


def generate(order_ids):
    status, data = _api("POST", "/api/v2/me/shipment/generate", {"orders": list(order_ids)}, timeout=30)
    if status != 200 or not isinstance(data, dict):
        raise ProviderError("A etiqueta não foi gerada.", status=status, detail=error_summary(data))
    return data


def print_url(order_ids):
    status, data = _api("POST", "/api/v2/me/shipment/print", {"mode": "private", "orders": list(order_ids)})
    url = data.get("url") if isinstance(data, dict) else None
    if status != 200 or not url or not str(url).startswith(base_url() + "/"):
        raise ProviderError("Não foi possível abrir a etiqueta.", status=status, detail=error_summary(data))
    return url


def tracking(order_ids):
    status, data = _api("POST", "/api/v2/me/shipment/tracking", {"orders": list(order_ids)})
    if status != 200 or not isinstance(data, dict):
        raise ProviderError("Não foi possível consultar a etiqueta.", status=status, detail=error_summary(data))
    return data


def verify_webhook(raw_body, signature):
    """X-ME-Signature: HMAC-SHA256 do corpo com o secret do aplicativo. Aceita base64 ou hex."""
    secret = env("MELHORENVIO_CLIENT_SECRET")
    if not secret or not signature:
        return False
    digest = hmac.new(secret.encode(), raw_body, hashlib.sha256).digest()
    candidates = (base64.b64encode(digest).decode(), digest.hex())
    return any(hmac.compare_digest(signature.strip(), c) for c in candidates)
