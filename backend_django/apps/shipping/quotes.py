"""Cotação central: consulta a SuperFrete (integrador único), tira duplicadas e classifica.

Melhor Envio e Correios diretos saíram do fluxo ativo; os nomes continuam em PROVIDER_LABELS só para
mostrar pedidos antigos.

Peso, medidas e valores vêm sempre do banco. Uma integração que falhar não derruba a outra.
"""
import hashlib
import json
import logging
import re
import unicodedata
from concurrent.futures import ThreadPoolExecutor
from datetime import timedelta

from django.db import connections
from django.utils import timezone

from .providers import correios, melhorenvio, superfrete
from .providers.base import NotConfigured, ProviderError

logger = logging.getLogger("myller.shipping")
PROVIDERS = {superfrete.PROVIDER: superfrete}
PROVIDER_LABELS = {superfrete.PROVIDER: superfrete.LABEL, melhorenvio.PROVIDER: melhorenvio.LABEL,
                   correios.PROVIDER: correios.LABEL, "MANUAL": "Cotação da loja"}
QUOTE_TTL = timedelta(minutes=30)
# Mesmo serviço nas duas integrações: só mostra os dois se a diferença for relevante.
DUPLICATE_PRICE_CENTS = 100
DUPLICATE_PRICE_RATIO = 0.05


class QuoteError(Exception):
    def __init__(self, code, message, status=400, manual_fallback=True):
        super().__init__(message)
        self.code, self.message, self.status, self.manual_fallback = code, message, status, manual_fallback


def items_hash(order_items):
    """Assinatura dos itens (produto, tamanho, quantidade e preço) para conferir a cotação no pedido."""
    rows = sorted((str(p.id), size, qty, unit) for p, _v, unit, qty, size in order_items)
    return hashlib.sha256(json.dumps(rows).encode()).hexdigest()


def package_items(order_items):
    """Itens com medidas do banco. Levanta QuoteError se alguma peça não tiver peso e medidas."""
    from . import config

    rows, missing = [], []
    fallback = config.default_package()
    for product, _variant, unit, qty, size in order_items:
        dims = (product.weight_grams, product.length_cm, product.width_cm, product.height_cm)
        if all(dims):
            measures = dict(zip(("weight_grams", "length_cm", "width_cm", "height_cm"), dims))
        elif fallback:  # embalagem padrão configurada no painel
            measures = dict(fallback)
        else:
            missing.append(product.name)
            continue
        rows.append({
            "id": f"{product.external_key}:{size}"[:60], "name": product.name[:120], "size": size,
            **measures, "unit_cents": unit, "quantity": qty,
        })
    if missing:
        raise QuoteError("MISSING_MEASURES", "Algumas peças ainda não têm peso e medidas cadastrados. A loja calcula o frete para você.", 409)
    return rows


def _norm(text):
    text = unicodedata.normalize("NFKD", str(text or "")).encode("ascii", "ignore").decode().lower()
    return re.sub(r"[^a-z0-9]+", "", text)


def dedupe(options):
    """Junta o mesmo serviço (transportadora + nome) vindo das duas integrações."""
    kept = []
    for opt in sorted(options, key=lambda o: (o.price_cents, o.days_max or 99)):
        twin = next((k for k in kept if k.provider != opt.provider and _norm(k.carrier) == _norm(opt.carrier)
                     and _norm(k.service) == _norm(opt.service)), None)
        if twin is not None:
            diff = opt.price_cents - twin.price_cents
            same_deadline = (twin.days_max or 0) == (opt.days_max or 0)
            if same_deadline and diff <= max(DUPLICATE_PRICE_CENTS, twin.price_cents * DUPLICATE_PRICE_RATIO):
                twin.notes.append(f"Também cotado via {PROVIDER_LABELS[opt.provider]}.")
                continue
        kept.append(opt)
    return kept


def rank(options):
    """Marca o mais barato, o mais rápido e o melhor equilíbrio. Nada vem selecionado."""
    if not options:
        return []
    prices = [o.price_cents for o in options]
    days = [(o.days_max or 99) for o in options]

    def spread(value, values):
        low, high = min(values), max(values)
        return 0 if high == low else (value - low) / (high - low)

    # Equilíbrio: preço e prazo normalizados entre o melhor e o pior desta cotação, com o mesmo peso.
    best = min(options, key=lambda o: (spread(o.price_cents, prices) + spread(o.days_max or 99, days), o.price_cents))
    cheapest = min(options, key=lambda o: (o.price_cents, o.days_max or 99))
    fastest = min(options, key=lambda o: (o.days_max or 99, o.price_cents))
    out = []
    for o in sorted(options, key=lambda o: (o.price_cents, o.days_max or 99)):
        data = o.to_dict()
        data["providerLabel"] = PROVIDER_LABELS[o.provider]
        data["tags"] = [t for t, hit in (("cheapest", o is cheapest), ("fastest", o is fastest), ("best_value", o is best and len(options) > 2)) if hit]
        out.append(data)
    return out


def _run(provider, to_cep, items, worker=False):
    module = PROVIDERS[provider]
    try:
        return provider, "ok", module.quote(to_cep, items)
    except NotConfigured:
        return provider, "not_configured", []
    except ProviderError as e:
        logger.warning("Cotação %s falhou: %s", provider, e.message)
        return provider, "unavailable", []
    except Exception:  # noqa: BLE001 - uma integração com defeito não derruba a outra
        logger.exception("Erro inesperado na cotação %s", provider)
        return provider, "unavailable", []
    finally:
        if worker:
            connections.close_all()  # só as conexões desta thread de trabalho


def quote_for(customer, to_cep, order_items):
    from . import config

    config.snapshot()  # carrega as configurações antes das consultas em paralelo
    items = package_items(order_items)
    active = [p for p, m in PROVIDERS.items() if config.enabled(p) and m.is_configured()]
    providers = {p: ("not_configured" if config.enabled(p) else "disabled") for p in PROVIDERS}
    options = []
    if len(active) == 1:
        results = [_run(active[0], to_cep, items)]
    elif active:
        with ThreadPoolExecutor(max_workers=len(active)) as pool:
            results = list(pool.map(lambda p: _run(p, to_cep, items, worker=True), active))
    else:
        results = []
    for provider, status, opts in results:
        providers[provider] = status
        options += [o for o in opts if o.price_cents > 0]
    ranked = rank(dedupe(options))
    from .models import ShippingQuote

    now = timezone.now()
    quote = ShippingQuote.objects.create(
        customer=customer, destination_cep=to_cep, items_hash=items_hash(order_items), items=items,
        options=ranked, providers=providers, created_at=now, expires_at=now + QUOTE_TTL,
    )
    return quote


def public_payload(quote):
    options = [
        {
            "key": o["key"], "provider": o["provider"], "providerLabel": o["providerLabel"],
            "carrier": o["carrier"], "service": o["service"], "priceCents": o["price_cents"],
            "deliveryDays": {"min": o.get("days_min"), "max": o.get("days_max")},
            "tags": o.get("tags", []), "notes": o.get("notes", []),
        }
        for o in quote.options
    ]
    statuses = list(quote.providers.values())
    return {
        "quoteId": str(quote.id), "expiresAt": quote.expires_at.isoformat(), "options": options,
        "providers": quote.providers,
        "partial": bool(options) and "unavailable" in statuses,
        "manualFallback": not options,
    }


def saved_option(customer_id, quote_id, option_key):
    """Opção guardada na cotação, mesmo já vencida: serve só para comparar com um pedido existente."""
    from .models import ShippingQuote

    try:
        quote = ShippingQuote.objects.filter(id=quote_id, customer_id=customer_id).first()
    except Exception:  # id malformado
        quote = None
    return next((o for o in quote.options if o.get("key") == option_key), None) if quote else None


def resolve_choice(customer, quote_id, option_key, to_cep, order_items):
    """Confere a escolha da cliente com a cotação guardada. Devolve (quote, option)."""
    from .models import ShippingQuote

    try:
        quote = ShippingQuote.objects.filter(id=quote_id, customer=customer).first()
    except Exception:  # id malformado
        quote = None
    if not quote:
        raise QuoteError("QUOTE_NOT_FOUND", "Cotação de frete não encontrada. Calcule o frete de novo.", 409, False)
    if quote.expires_at < timezone.now():
        raise QuoteError("QUOTE_EXPIRED", "A cotação de frete expirou. Calcule o frete de novo.", 409, False)
    if quote.destination_cep != to_cep or quote.items_hash != items_hash(order_items):
        raise QuoteError("QUOTE_MISMATCH", "O carrinho ou o CEP mudou depois da cotação. Calcule o frete de novo.", 409, False)
    option = next((o for o in quote.options if o.get("key") == option_key), None)
    if not option:
        raise QuoteError("OPTION_NOT_FOUND", "Opção de frete inválida. Escolha uma das opções calculadas.", 409, False)
    return quote, option
