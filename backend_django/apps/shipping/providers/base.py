"""Peças comuns das integrações de frete: erros, opção de frete e cliente HTTP.

O cliente HTTP nunca registra cabeçalhos nem corpo: tokens e documentos não vão para os logs.
"""
import json
import logging
import os
import urllib.error
import urllib.request
from dataclasses import asdict, dataclass, field
from decimal import ROUND_HALF_UP, Decimal, InvalidOperation

logger = logging.getLogger("myller.shipping")
TIMEOUT_SECONDS = 8


class ProviderError(Exception):
    """Falha do fornecedor (resposta de erro, dado inesperado ou indisponibilidade)."""

    def __init__(self, message, *, status=None, detail=None):
        super().__init__(message)
        self.message = message
        self.status = status
        self.detail = detail  # resumo seguro da resposta do fornecedor (sem credenciais)


class NotConfigured(ProviderError):
    pass


class Unauthorized(ProviderError):
    pass


@dataclass
class ShippingOption:
    provider: str  # MELHOR_ENVIO | CORREIOS
    service_id: str
    carrier: str
    service: str
    price_cents: int
    days_min: int | None = None
    days_max: int | None = None
    package: dict = field(default_factory=dict)
    notes: list = field(default_factory=list)

    @property
    def key(self):
        return f"{self.provider}:{self.service_id}"

    def to_dict(self):
        data = asdict(self)
        data["key"] = self.key
        return data


def env(name, default=""):
    """Configuração do frete: valor salvo no painel, senão a variável de ambiente."""
    from apps.shipping import config

    return config.get(name, default)


def money_to_cents(value):
    """'37.79' (ponto) ou '17,93' (vírgula) -> 3779. Devolve None se não for um valor."""
    if value is None:
        return None
    text = str(value).strip().replace(" ", "")
    if "," in text:
        text = text.replace(".", "").replace(",", ".")
    try:
        cents = (Decimal(text) * 100).quantize(Decimal("1"), rounding=ROUND_HALF_UP)
    except (InvalidOperation, ValueError):
        return None
    return int(cents) if cents >= 0 else None


def http_json(method, url, *, headers=None, body=None, timeout=TIMEOUT_SECONDS, provider="frete"):
    """Faz a requisição e devolve (status, json|None). Erros de rede viram ProviderError."""
    data = None
    hdrs = {"Accept": "application/json", **(headers or {})}
    if body is not None:
        data = json.dumps(body).encode("utf-8")
        hdrs.setdefault("Content-Type", "application/json")
    req = urllib.request.Request(url, data=data, headers=hdrs, method=method)
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:  # noqa: S310 (URL fixa por configuração)
            status, raw = resp.status, resp.read()
    except urllib.error.HTTPError as e:
        status, raw = e.code, e.read() if hasattr(e, "read") else b""
    except (urllib.error.URLError, TimeoutError, OSError) as e:
        logger.warning("Falha de rede em %s: %s", provider, type(e).__name__)
        raise ProviderError(f"{provider} indisponível no momento.") from None
    if not raw:
        return status, None
    try:
        return status, json.loads(raw.decode("utf-8"))
    except (ValueError, UnicodeDecodeError):
        return status, None


def error_summary(payload, limit=200):
    """Mensagem de erro do fornecedor, curta e sem dados sensíveis."""
    if isinstance(payload, dict):
        for key in ("errors", "error", "msgs", "txErro", "message"):
            if payload.get(key):
                value = payload[key]
                if isinstance(value, dict):
                    value = "; ".join(f"{k}: {v[0] if isinstance(v, list) and v else v}" for k, v in list(value.items())[:3])
                elif isinstance(value, list):
                    value = "; ".join(str(v) for v in value[:3])
                return str(value)[:limit]
    return None
