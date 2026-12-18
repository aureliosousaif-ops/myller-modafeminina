"""Integração direta com a API dos Correios (exige contrato com os Correios).

Conferido no "Manual de Integração Correios API" (v2.4, 04/2025) e nos manuais das APIs Token, Preço e Prazo
em https://www.correios.com.br/atendimento/developers:
- Token: POST {base}/token/v1/autentica/cartaopostagem, autenticação Basic (usuário do Meu Correios +
  código de acesso gerado no CWS), corpo {"numero": cartão de postagem, "contrato"?, "dr"?}.
  Resposta com "token" e "expiraEm" (validade de 24 h).
- Preço: GET {base}/preco/v1/nacional/{coProduto}?cepOrigem&cepDestino&psObjeto(g)&tpObjeto&comprimento&largura&altura
  -> "pcFinal" (valor com vírgula) ou "txErro".
- Prazo: GET {base}/prazo/v1/nacional/{coProduto}?cepOrigem&cepDestino -> "prazoEntrega" (dias) ou "txErro".
- Rastro: GET {base}/srorastro/v1/objetos/{codigo}?resultado=T -> objetos[].eventos[].
Pré-postagem (etiqueta) não é feita por aqui: os campos dela não estão descritos em texto no manual.
Os serviços (coProduto) vêm do contrato da loja, na variável CORREIOS_SERVICES ("03298:PAC,03220:SEDEX").
"""
import base64
import urllib.parse
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime

from django.core.cache import cache
from django.utils import timezone

from .base import NotConfigured, ProviderError, ShippingOption, Unauthorized, env, error_summary, http_json, money_to_cents

PROVIDER = "CORREIOS"
LABEL = "Correios"
BASES = {"homologacao": "https://apihom.correios.com.br", "producao": "https://api.correios.com.br"}
TOKEN_CACHE_KEY = "correios:token:v1:{env}"


def environment():
    value = env("CORREIOS_ENVIRONMENT", "homologacao").lower()
    return value if value in BASES else "homologacao"


def base_url():
    return BASES[environment()]


def services():
    """[(codigo, nome)] a partir de CORREIOS_SERVICES. Códigos com 5 dígitos, nome opcional."""
    out = []
    for part in env("CORREIOS_SERVICES").split(","):
        code, _, name = part.strip().partition(":")
        code = code.strip()
        if code.isdigit() and len(code) == 5:
            out.append((code, (name.strip() or f"Serviço {code}")[:60]))
    return out[:6]


def missing_settings():
    from apps.shipping.cep import normalize_cep

    missing = [n for n in ("CORREIOS_USERNAME", "CORREIOS_ACCESS_CODE", "CORREIOS_POSTCARD") if not env(n)]
    if not services():
        missing.append("CORREIOS_SERVICES")
    if not normalize_cep(env("STORE_ORIGIN_CEP")):
        missing.append("STORE_ORIGIN_CEP")
    return missing


def is_configured():
    return not missing_settings()


def _token(force=False):
    key = TOKEN_CACHE_KEY.format(env=environment())
    if not force:
        cached = cache.get(key)
        if cached:
            return cached
    basic = base64.b64encode(f"{env('CORREIOS_USERNAME')}:{env('CORREIOS_ACCESS_CODE')}".encode()).decode()
    body = {"numero": env("CORREIOS_POSTCARD")}
    if env("CORREIOS_CONTRACT"):
        body["contrato"] = env("CORREIOS_CONTRACT")
    if env("CORREIOS_DR").isdigit():
        body["dr"] = int(env("CORREIOS_DR"))
    status, data = http_json("POST", f"{base_url()}/token/v1/autentica/cartaopostagem",
                             headers={"Authorization": f"Basic {basic}"}, body=body, provider=LABEL)
    token = data.get("token") if isinstance(data, dict) else None
    if status not in (200, 201) or not token:
        raise Unauthorized("Os Correios recusaram as credenciais.", status=status, detail=error_summary(data))
    ttl = 3600
    expires = _parse_dt(data.get("expiraEm"))
    if expires:
        ttl = max(60, int((expires - timezone.now()).total_seconds()) - 300)
    cache.set(key, token, timeout=min(ttl, 23 * 3600))
    return token


def _get(path, params):
    url = f"{base_url()}{path}?{urllib.parse.urlencode(params)}"
    status, data = http_json("GET", url, headers={"Authorization": f"Bearer {_token()}"}, provider=LABEL)
    if status == 401:
        status, data = http_json("GET", url, headers={"Authorization": f"Bearer {_token(force=True)}"}, provider=LABEL)
    if status == 401:
        raise Unauthorized("Os Correios não aceitaram o token.", status=401)
    return status, data


def package_for(items):
    """Um volume: soma dos pesos, maior comprimento e largura, alturas empilhadas."""
    return {
        "weightGrams": sum(it["weight_grams"] * it["quantity"] for it in items),
        "lengthCm": max(it["length_cm"] for it in items),
        "widthCm": max(it["width_cm"] for it in items),
        "heightCm": sum(it["height_cm"] * it["quantity"] for it in items),
    }


def _quote_service(code, name, to_cep, pkg):
    from apps.shipping.cep import normalize_cep

    origin = normalize_cep(env("STORE_ORIGIN_CEP"))
    price_params = {
        "cepOrigem": origin, "cepDestino": to_cep, "psObjeto": pkg["weightGrams"], "tpObjeto": 2,
        "comprimento": pkg["lengthCm"], "largura": pkg["widthCm"], "altura": pkg["heightCm"],
    }
    if env("CORREIOS_CONTRACT") and env("CORREIOS_DR").isdigit():
        price_params.update({"nuContrato": env("CORREIOS_CONTRACT"), "nuDR": env("CORREIOS_DR")})
    status, price = _get(f"/preco/v1/nacional/{code}", price_params)
    if status != 200 or not isinstance(price, dict) or price.get("txErro"):
        return None
    cents = money_to_cents(price.get("pcFinal"))
    if cents is None:
        return None
    status, deadline = _get(f"/prazo/v1/nacional/{code}", {"cepOrigem": origin, "cepDestino": to_cep})
    days = None
    if status == 200 and isinstance(deadline, dict) and not deadline.get("txErro"):
        try:
            days = int(deadline.get("prazoEntrega"))
        except (TypeError, ValueError):
            days = None
    if days is None:
        return None  # sem prazo confirmado não mostramos a opção
    return ShippingOption(provider=PROVIDER, service_id=code, carrier="Correios", service=name, price_cents=cents,
                          days_min=days, days_max=days, package=pkg)


def quote(to_cep, items):
    if not is_configured():
        raise NotConfigured("Correios não configurado.")
    pkg = package_for(items)
    _token()  # falha de credencial interrompe aqui, uma vez só
    with ThreadPoolExecutor(max_workers=3) as pool:
        results = list(pool.map(lambda s: _safe(_quote_service, s[0], s[1], to_cep, pkg), services()))
    errors = [r for r in results if isinstance(r, ProviderError)]
    options = [r for r in results if isinstance(r, ShippingOption)]
    if errors and not options and len(errors) == len(results):
        raise errors[0]
    return options


def _safe(fn, *args):
    try:
        return fn(*args)
    except ProviderError as e:
        return e


def track(code):
    """Eventos do objeto, do mais recente para o mais antigo."""
    status, data = _get(f"/srorastro/v1/objetos/{urllib.parse.quote(code, safe='')}", {"resultado": "T"})
    if status != 200 or not isinstance(data, dict):
        raise ProviderError("Não foi possível consultar o rastreio nos Correios.", status=status, detail=error_summary(data))
    objetos = data.get("objetos") or []
    eventos = (objetos[0].get("eventos") if objetos and isinstance(objetos[0], dict) else None) or []
    out = []
    for ev in eventos:
        if not isinstance(ev, dict):
            continue
        endereco = ((ev.get("unidade") or {}).get("endereco") or {})
        cidade, uf = endereco.get("cidade"), endereco.get("uf")
        out.append({
            "code": str(ev.get("codigo") or ""),
            "type": str(ev.get("tipo") or ""),
            "at": _parse_dt(ev.get("dtHrCriado")),
            "description": str(ev.get("descricao") or "")[:200],
            "detail": str(ev.get("detalhe") or "")[:200] or None,
            "location": f"{cidade}/{uf}" if cidade and uf else (cidade or None),
        })
    return out


def _parse_dt(value):
    if not value:
        return None
    try:
        dt = datetime.fromisoformat(str(value).replace(" ", ""))
    except ValueError:
        return None
    return timezone.make_aware(dt, timezone.get_current_timezone()) if timezone.is_naive(dt) else dt


