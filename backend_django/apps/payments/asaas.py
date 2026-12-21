"""Cliente da API v3 do Asaas (somente PIX).

Documentação: https://docs.asaas.com/ (authentication-2, create-new-payment,
get-qr-code-for-pix-payments, delete-payment, list-customers).

- Sandbox e Produção têm endereços e chaves diferentes; a chave só é enviada ao endereço do
  próprio ambiente, sem seguir redirecionamentos.
- O Asaas não tem chave de idempotência: a cobrança leva o id do pagamento MYLLER em
  ``externalReference``, e uma nova tentativa procura por ele antes de criar.
- Nada aqui registra chave, CPF ou corpo de requisição.
"""
import json
import urllib.error
import urllib.parse
import urllib.request

from .errors import ProviderApiError, ProviderConfigError, is_definitive

BASE_URLS = {
    "sandbox": "https://api-sandbox.asaas.com/v3",
    "production": "https://api.asaas.com/v3",
}
KEY_PREFIXES = {"sandbox": "$aact_hmlg_", "production": "$aact_prod_"}
USER_AGENT = "MYLLER-Loja"
TIMEOUT_SECONDS = 10


class AsaasConfigError(ProviderConfigError):
    pass


class AsaasApiError(ProviderApiError):
    label = "Asaas"


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *a, **k):
        return None


def get_config() -> dict:
    from .provider_settings import get_effective_config

    eff = get_effective_config("asaas")
    if not eff.access_token:
        raise AsaasConfigError("O Asaas ainda não está configurado.")
    check_key(eff.access_token, eff.environment)
    if eff.environment == "production" and not eff.webhook_secret:
        raise AsaasConfigError("O Asaas em Produção exige o token do webhook.")
    return {"environment": eff.environment, "api_key": eff.access_token}


def check_key(api_key: str, environment: str):
    prefix = KEY_PREFIXES.get(environment)
    if not prefix or not api_key.startswith(prefix):
        raise AsaasConfigError("A chave do Asaas não é do ambiente selecionado.")


def http(method: str, url: str, api_key: str, body=None):
    """Uma requisição. Devolve (status, corpo). Falha de rede vira AsaasApiError não definitivo."""
    data = json.dumps(body).encode() if body is not None else None
    headers = {"access_token": api_key, "User-Agent": USER_AGENT, "Accept": "application/json"}
    if data is not None:
        headers["Content-Type"] = "application/json"
    req = urllib.request.Request(url, data=data, headers=headers, method=method)
    opener = urllib.request.build_opener(_NoRedirect)
    try:
        with opener.open(req, timeout=TIMEOUT_SECONDS) as resp:
            status, raw = resp.status, resp.read()
    except urllib.error.HTTPError as e:
        status, raw = e.code, e.read()
    except (urllib.error.URLError, TimeoutError, OSError):
        raise AsaasApiError(None, "sem resposta", code="network") from None
    try:
        return status, json.loads(raw.decode("utf-8")) if raw else None
    except ValueError:
        return status, None


def request(method: str, path: str, *, params=None, body=None, config=None) -> dict:
    cfg = config or get_config()
    check_key(cfg["api_key"], cfg["environment"])
    url = BASE_URLS[cfg["environment"]] + path
    if params:
        url += "?" + urllib.parse.urlencode(params)
    status, payload = http(method, url, cfg["api_key"], body)
    if not 200 <= status < 300:
        errors = payload.get("errors") if isinstance(payload, dict) else None
        first = errors[0] if isinstance(errors, list) and errors and isinstance(errors[0], dict) else {}
        # Só o código vai para a mensagem: a descrição pode repetir dados do cliente.
        code = str(first.get("code") or "")[:60]
        raise AsaasApiError(status, code, definitive=is_definitive(status), code=code)
    if not isinstance(payload, dict):
        raise AsaasApiError(status, "corpo vazio ou inválido")
    return payload


def _seg(value) -> str:
    return urllib.parse.quote(str(value), safe="")


def find_or_create_customer(*, name: str, document: str, email: str | None, phone: str | None) -> str:
    found = request("GET", "/customers", params={"cpfCnpj": document, "limit": 10}).get("data") or []
    for c in found:
        if isinstance(c, dict) and c.get("id") and not c.get("deleted"):
            return str(c["id"])
    # notificationDisabled: a comunicação com a cliente é da MYLLER (o Asaas cobraria por e-mail/SMS).
    body = {"name": name[:100], "cpfCnpj": document, "notificationDisabled": True}
    if email:
        body["email"] = email
    if phone:
        body["mobilePhone"] = phone
    created = request("POST", "/customers", body=body)
    if not created.get("id"):
        raise AsaasApiError(200, "resposta sem id de cliente")
    return str(created["id"])


def find_payment(reference: str) -> dict | None:
    rows = request("GET", "/payments", params={"externalReference": reference, "limit": 10}).get("data") or []
    rows = [r for r in rows if isinstance(r, dict) and r.get("id") and str(r.get("externalReference")) == reference]
    alive = [r for r in rows if not r.get("deleted")]
    return (alive or rows or [None])[0]


def create_payment(*, customer: str, value_cents: int, due_date: str, description: str, reference: str) -> dict:
    created = request("POST", "/payments", body={
        "customer": customer,
        "billingType": "PIX",
        "value": round(value_cents / 100, 2),
        "dueDate": due_date,
        "description": description[:500],
        "externalReference": reference,
    })
    if not created.get("id"):
        raise AsaasApiError(200, "resposta sem id de cobrança")
    return created


def get_payment(payment_id: str) -> dict:
    return request("GET", f"/payments/{_seg(payment_id)}")


def get_pix_qr_code(payment_id: str) -> dict:
    qr = request("GET", f"/payments/{_seg(payment_id)}/pixQrCode")
    if not qr.get("payload"):
        raise AsaasApiError(200, "QR Code sem código copia e cola")
    return qr


def delete_payment(payment_id: str) -> dict:
    return request("DELETE", f"/payments/{_seg(payment_id)}")


def confirm_sandbox_payment(payment_id: str) -> dict:
    """Simula o pagamento. Só existe no Sandbox."""
    cfg = get_config()
    if cfg["environment"] != "sandbox":
        raise AsaasConfigError("A simulação de pagamento só existe no Sandbox.")
    return request("POST", f"/sandbox/payment/{_seg(payment_id)}/confirm", body={}, config=cfg)
