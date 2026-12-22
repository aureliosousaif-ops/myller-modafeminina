"""Integração SuperFrete (API v0), conforme https://developers.superfrete.com/.

- Autenticação: cabeçalho "Authorization: Bearer {token}" e User-Agent "Aplicação (email)".
  O token é por ambiente e não expira: SUPERFRETE_TOKEN (produção) e SUPERFRETE_SANDBOX_TOKEN (sandbox),
  salvos pelo painel cifrados (Fernet, MYLLER_SETTINGS_ENCRYPTION_KEY) ou nas variáveis de ambiente.
  Nunca vai ao log nem volta ao navegador.
- Cotação: POST /api/v0/calculator (produtos em kg/cm; serviços "1,2,17,3,31").
- Etiqueta: POST /api/v0/cart -> POST /api/v0/checkout (saldo da carteira) -> POST /api/v0/tag/print.
- Consulta: GET /api/v0/order/info/{id}; cancelamento: POST /api/v0/order/cancel; conta: GET /api/v0/user.
- Webhook: cabeçalho X-ME-Signature = HMAC-SHA256 hexadecimal do corpo exatamente como recebido,
  com o secret_token do Webhook App (SUPERFRETE_WEBHOOK_SECRET / SUPERFRETE_SANDBOX_WEBHOOK_SECRET).
"""
import hashlib
import hmac
import urllib.parse

from .base import NotConfigured, ProviderError, ShippingOption, Unauthorized, env, error_summary, http_json, money_to_cents

PROVIDER = "SUPERFRETE"
LABEL = "SuperFrete"
BASES = {"sandbox": "https://sandbox.superfrete.com", "production": "https://api.superfrete.com"}
TOKEN_ENV = {"sandbox": "SUPERFRETE_SANDBOX_TOKEN", "production": "SUPERFRETE_TOKEN"}
WEBHOOK_SECRET_ENV = {"sandbox": "SUPERFRETE_SANDBOX_WEBHOOK_SECRET", "production": "SUPERFRETE_WEBHOOK_SECRET"}
# Códigos oficiais: 1 PAC, 2 SEDEX, 17 Mini Envios (Correios), 3 Jadlog, 31 Loggi. (33 J&T só em contas liberadas.)
DEFAULT_SERVICES = "1,2,17,3,31"
SENDER_FIELDS = {
    "name": "MELHORENVIO_SENDER_NAME",
    "phone": "MELHORENVIO_SENDER_PHONE",
    "email": "MELHORENVIO_SENDER_EMAIL",
    "address": "MELHORENVIO_SENDER_ADDRESS",
    "number": "MELHORENVIO_SENDER_NUMBER",
    "complement": "MELHORENVIO_SENDER_COMPLEMENT",
    "district": "MELHORENVIO_SENDER_DISTRICT",
    "city": "MELHORENVIO_SENDER_CITY",
    "state_abbr": "MELHORENVIO_SENDER_STATE",
}
SENDER_REQUIRED = ("name", "address", "district", "city", "state_abbr")
INSUFFICIENT_BALANCE = "INSUFFICIENT_BALANCE"


class InsufficientBalance(ProviderError):
    pass


def environment():
    value = env("SUPERFRETE_ENVIRONMENT", "sandbox").lower()
    return value if value in BASES else "sandbox"


def base_url():
    return BASES[environment()]


def _token():
    """Token do ambiente escolhido: painel (cifrado), senão variável de ambiente."""
    return env(TOKEN_ENV[environment()])


def webhook_secret():
    return env(WEBHOOK_SECRET_ENV[environment()])


def token_hint():
    token = _token()
    return f"••••{token[-4:]}" if len(token) >= 16 else ("••••" if token else None)


def origin_cep():
    from apps.shipping.cep import normalize_cep

    return normalize_cep(env("STORE_ORIGIN_CEP"))


def user_agent():
    return env("SUPERFRETE_USER_AGENT")


def services():
    raw = env("SUPERFRETE_SERVICES", DEFAULT_SERVICES)
    codes = [c.strip() for c in raw.split(",") if c.strip().isdigit()]
    return ",".join(codes) or DEFAULT_SERVICES


def missing_settings(*, for_labels=False):
    missing = []
    if not origin_cep():
        missing.append("STORE_ORIGIN_CEP")
    if not user_agent():
        missing.append("SUPERFRETE_USER_AGENT")
    if not _token():
        missing.append(TOKEN_ENV[environment()])
    if for_labels:
        missing += [SENDER_FIELDS[f] for f in SENDER_REQUIRED if not env(SENDER_FIELDS[f])]
    return missing


def is_configured():
    return not missing_settings()


def _headers():
    token = _token()
    if not token:
        raise NotConfigured("SuperFrete sem token neste ambiente.")
    return {"Authorization": f"Bearer {token}", "User-Agent": user_agent(), "Accept": "application/json"}


def _api(method, path, body=None, timeout=None):
    kwargs = {"headers": _headers(), "body": body, "provider": LABEL}
    if timeout:
        kwargs["timeout"] = timeout
    status, data = http_json(method, f"{base_url()}{path}", **kwargs)
    if status == 401:
        raise Unauthorized("A SuperFrete recusou o token deste ambiente.", status=401)
    return status, data


def _summary(data):
    """Mensagem de erro da SuperFrete ({message, errors{campo:[...]}} ou {message, error})."""
    if isinstance(data, dict) and isinstance(data.get("errors"), dict):
        parts = []
        for field, msgs in list(data["errors"].items())[:3]:
            msg = msgs[0] if isinstance(msgs, list) and msgs else msgs
            parts.append(f"{field}: {msg}")
        return "; ".join(parts)[:200]
    if isinstance(data, dict) and (data.get("message") or data.get("error")):
        return str(data.get("message") or data.get("error"))[:200]
    return error_summary(data)


# ---------------- Cotação ----------------
def quote(to_cep, items):
    """items: [{id, weight_grams, length_cm, width_cm, height_cm, unit_cents, quantity}]."""
    if not is_configured():
        raise NotConfigured("SuperFrete não configurada.")
    from apps.shipping import config

    units = sum(int(it["quantity"]) for it in items) or 1
    items_cents = sum(int(it["unit_cents"]) * int(it["quantity"]) for it in items)
    insurance = config.insurance_cents(items_cents, units)
    body = {
        "from": {"postal_code": origin_cep()},
        "to": {"postal_code": to_cep},
        "services": services(),
        "options": {
            "own_hand": False,
            "receipt": False,
            "insurance_value": round(insurance / 100, 2),
            "use_insurance_value": insurance > 0,
        },
        "products": [
            {
                "quantity": int(it["quantity"]),
                "height": int(it["height_cm"]),
                "width": int(it["width_cm"]),
                "length": int(it["length_cm"]),
                "weight": round(it["weight_grams"] / 1000, 3),
            }
            for it in items
        ],
    }
    status, data = _api("POST", "/api/v0/calculator", body)
    if status == 400:
        # "Nenhum frete válido encontrado" ou caixa acima dos limites: sem opção, não é falha da integração.
        text = str(data)
        if "freight.calculator.no_result" in text or "package_dimensions" in text or "Nenhum frete" in text:
            return []
    if status != 200 or not isinstance(data, list):
        raise ProviderError("SuperFrete não devolveu a cotação.", status=status, detail=_summary(data))
    return [opt for opt in (_option(s) for s in data) if opt]


def _option(service):
    """Converte um serviço cotado. Serviço com "error" ou sem preço está indisponível no trecho."""
    if not isinstance(service, dict) or service.get("error") or service.get("has_error") or service.get("id") is None:
        return None
    price = money_to_cents(service.get("price"))
    if not price:
        return None
    rng = service.get("delivery_range") or {}
    days = service.get("delivery_time")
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
    data["state_abbr"] = (data.get("state_abbr") or "").upper()
    return {k: v for k, v in data.items() if v}


def cart_add(payload):
    status, data = _api("POST", "/api/v0/cart", payload, timeout=20)
    if status not in (200, 201) or not isinstance(data, dict) or not data.get("id"):
        raise ProviderError("A SuperFrete não aceitou a etiqueta.", status=status, detail=_summary(data))
    return data


def checkout(order_id):
    """Paga UMA etiqueta com o saldo da carteira. 409 "Sem saldo na carteira!" vira InsufficientBalance."""
    status, data = _api("POST", "/api/v0/checkout", {"orders": [order_id]}, timeout=30)
    if status == 409:
        detail = _summary(data) or ""
        if "saldo" in detail.lower():
            raise InsufficientBalance("Sem saldo na carteira SuperFrete. Recarregue a carteira no painel da SuperFrete e tente de novo.",
                                      status=409, detail=detail)
        raise ProviderError("A SuperFrete não aceitou o pagamento da etiqueta.", status=409, detail=detail)
    if status != 200 or not isinstance(data, dict) or not data.get("success"):
        raise ProviderError("O pagamento da etiqueta não foi concluído.", status=status, detail=_summary(data))
    return data


def print_url(order_id):
    status, data = _api("POST", "/api/v0/tag/print", {"orders": [order_id]})
    url = data.get("url") if isinstance(data, dict) else None
    if status != 200 or not url or not str(url).startswith(base_url() + "/"):
        raise ProviderError("Não foi possível abrir a etiqueta.", status=status, detail=_summary(data))
    return url


def order_info(order_id):
    status, data = _api("GET", f"/api/v0/order/info/{urllib.parse.quote(order_id, safe='')}")
    if status != 200 or not isinstance(data, dict):
        raise ProviderError("Não foi possível consultar a etiqueta na SuperFrete.", status=status, detail=_summary(data))
    return data


def cancel(order_id, reason):
    status, data = _api("POST", "/api/v0/order/cancel", {"order": {"id": order_id, "description": reason[:200]}})
    if status != 200 or not isinstance(data, dict):
        raise ProviderError("A SuperFrete não cancelou a etiqueta.", status=status, detail=_summary(data))
    return data


def account():
    """Conta SuperFrete (nome, saldo e limites). Devolve só o que o painel precisa, sem documento."""
    status, data = _api("GET", "/api/v0/user")
    if status != 200 or not isinstance(data, dict):
        raise ProviderError("Não foi possível consultar a conta SuperFrete.", status=status, detail=_summary(data))
    limits = data.get("limits") if isinstance(data.get("limits"), dict) else {}
    balance = money_to_cents(data.get("balance")) if data.get("balance") is not None else None
    return {
        "name": " ".join(str(data.get(k) or "") for k in ("firstname", "lastname")).strip()[:80] or None,
        "balanceCents": balance,
        "shipmentsAvailable": limits.get("shipments_available"),
    }


def verify_webhook(raw_body, signature):
    """X-ME-Signature: HMAC-SHA256 em hexadecimal do corpo recebido, com o secret_token do Webhook App."""
    secret = webhook_secret()
    if not secret or not signature:
        return False
    expected = hmac.new(secret.encode(), raw_body, hashlib.sha256).hexdigest()
    return hmac.compare_digest(signature.strip().lower(), expected)
