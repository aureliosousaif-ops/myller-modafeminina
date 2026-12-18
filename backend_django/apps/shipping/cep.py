"""Consulta de CEP (ViaCEP, com BrasilAPI de reserva).

Só preenche o endereço: não calcula frete. Resultado em cache por 7 dias.
Se os dois serviços falharem, a cliente digita o endereço manualmente.
"""
import json
import logging
import re
import urllib.error
import urllib.request

from django.core.cache import cache

log = logging.getLogger("myller.shipping")

CEP_RE = re.compile(r"^\d{8}$")
UFS = {
    "AC", "AL", "AP", "AM", "BA", "CE", "DF", "ES", "GO", "MA", "MT", "MS", "MG", "PA", "PB", "PR",
    "PE", "PI", "RJ", "RN", "RS", "RO", "RR", "SC", "SP", "SE", "TO",
}
TIMEOUT_SECONDS = 4
CACHE_SECONDS = 7 * 24 * 60 * 60
USER_AGENT = "MYLLER-Loja/1.0"


class CepNotFound(Exception):
    pass


class CepUnavailable(Exception):
    pass


def normalize_cep(value):
    """'01001-000' -> '01001000'; None se não tiver 8 dígitos (ou for todo igual)."""
    digits = re.sub(r"\D", "", str(value or ""))
    if not CEP_RE.match(digits) or len(set(digits)) == 1:
        return None
    return digits


def format_cep(digits):
    return f"{digits[:5]}-{digits[5:]}" if digits and len(digits) == 8 else digits


def _get_json(url):
    req = urllib.request.Request(url, headers={"Accept": "application/json", "User-Agent": USER_AGENT})
    with urllib.request.urlopen(req, timeout=TIMEOUT_SECONDS) as resp:  # noqa: S310 (URL fixa, https)
        return json.loads(resp.read(65536).decode("utf-8"))


def _clean(value, limit=120):
    return str(value or "").strip()[:limit]


def _from_viacep(cep):
    data = _get_json(f"https://viacep.com.br/ws/{cep}/json/")
    if not isinstance(data, dict) or data.get("erro"):
        raise CepNotFound()
    return {"street": data.get("logradouro"), "district": data.get("bairro"),
            "city": data.get("localidade"), "state": data.get("uf")}


def _from_brasilapi(cep):
    try:
        data = _get_json(f"https://brasilapi.com.br/api/cep/v1/{cep}")
    except urllib.error.HTTPError as exc:
        if exc.code == 404:
            raise CepNotFound()
        raise
    return {"street": data.get("street"), "district": data.get("neighborhood"),
            "city": data.get("city"), "state": data.get("state")}


def lookup(cep):
    """Endereço do CEP (já normalizado). Levanta CepNotFound ou CepUnavailable."""
    key = f"cep:v1:{cep}"
    cached = cache.get(key)
    if cached == "NOT_FOUND":
        raise CepNotFound()
    if cached:
        return cached
    not_found = 0
    for source in (_from_viacep, _from_brasilapi):
        try:
            raw = source(cep)
        except CepNotFound:
            not_found += 1
            continue
        except Exception as exc:  # rede, tempo esgotado, resposta inválida
            log.warning("Consulta de CEP falhou em %s: %s", source.__name__, exc.__class__.__name__)
            continue
        state = _clean(raw.get("state"), 2).upper()
        result = {
            "cep": format_cep(cep),
            "street": _clean(raw.get("street")),
            "district": _clean(raw.get("district")),
            "city": _clean(raw.get("city")),
            "state": state if state in UFS else "",
        }
        if not result["city"] or not result["state"]:
            not_found += 1
            continue
        cache.set(key, result, CACHE_SECONDS)
        return result
    if not_found:
        cache.set(key, "NOT_FOUND", 60 * 60)
        raise CepNotFound()
    raise CepUnavailable()
