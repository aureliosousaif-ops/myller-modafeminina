"""Regras de cupom de desconto.

O desconto vale só sobre o subtotal das peças (o frete é cobrado inteiro) e
sempre deixa pelo menos R$ 1,00 a pagar nas peças. O limite de usos conta os
pedidos que não foram cancelados.
"""
import re

from django.utils import timezone

from .models import Coupon, CouponKind, CouponRedemption

CODE_RE = re.compile(r"^[A-Z0-9][A-Z0-9_-]{2,31}$")
MAX_PERCENT = 90
MIN_PAYABLE_CENTS = 100


class CouponError(Exception):
    def __init__(self, code, message, status=400):
        super().__init__(message)
        self.code = code
        self.message = message
        self.status = status


def normalize_code(value):
    return str(value or "").strip().upper()


def compute_discount(coupon, subtotal_cents):
    if coupon.kind == CouponKind.PERCENT:
        raw = subtotal_cents * coupon.value // 100
    else:
        raw = coupon.value
    cap = max(0, subtotal_cents - MIN_PAYABLE_CENTS)
    return max(0, min(raw, cap))


def active_uses(coupon, customer_id=None):
    qs = CouponRedemption.objects.filter(coupon=coupon).exclude(order__status="CANCELED")
    if customer_id is not None:
        qs = qs.filter(customer_id=customer_id)
    return qs.count()


def evaluate(code, subtotal_cents, customer, *, lock=False, now=None):
    """Valida o cupom para a cliente e o subtotal. Devolve (coupon, discount_cents).

    Com lock=True a linha do cupom fica travada (use dentro de transaction.atomic),
    para dois pedidos simultâneos não passarem do limite de usos.
    """
    code = normalize_code(code)
    if not CODE_RE.match(code):
        raise CouponError("COUPON_INVALID", "Cupom inválido.")
    qs = Coupon.objects.select_for_update() if lock else Coupon.objects
    coupon = qs.filter(code=code).first()
    now = now or timezone.now()
    if not coupon or not coupon.is_active:
        raise CouponError("COUPON_INVALID", "Cupom inválido.")
    if coupon.starts_at and now < coupon.starts_at:
        raise CouponError("COUPON_NOT_STARTED", "Este cupom ainda não está valendo.")
    if coupon.ends_at and now >= coupon.ends_at:
        raise CouponError("COUPON_EXPIRED", "Este cupom expirou.")
    if subtotal_cents < coupon.min_subtotal_cents:
        valor = f"{coupon.min_subtotal_cents / 100:.2f}".replace(".", ",")
        raise CouponError("COUPON_MIN_SUBTOTAL", f"Este cupom vale para compras a partir de R$ {valor}.")
    if coupon.max_uses is not None and active_uses(coupon) >= coupon.max_uses:
        raise CouponError("COUPON_EXHAUSTED", "Este cupom esgotou.")
    if customer is not None and coupon.max_uses_per_customer and active_uses(coupon, customer.id) >= coupon.max_uses_per_customer:
        raise CouponError("COUPON_ALREADY_USED", "Você já usou este cupom.")
    discount = compute_discount(coupon, subtotal_cents)
    if discount <= 0:
        raise CouponError("COUPON_NO_DISCOUNT", "Este cupom não dá desconto nesta compra.")
    return coupon, discount


def coupon_payload(c, uses=None):
    return {
        "id": str(c.id),
        "code": c.code,
        "kind": c.kind,
        "value": c.value,
        "minSubtotalCents": c.min_subtotal_cents,
        "startsAt": c.starts_at.isoformat() if c.starts_at else None,
        "endsAt": c.ends_at.isoformat() if c.ends_at else None,
        "maxUses": c.max_uses,
        "maxUsesPerCustomer": c.max_uses_per_customer,
        "isActive": c.is_active,
        "description": c.description,
        "uses": uses if uses is not None else active_uses(c),
        "createdAt": c.created_at.isoformat() if c.created_at else None,
    }


def clean_coupon_input(data, *, partial=False):
    """Valida o corpo vindo do painel. Devolve dict de campos do modelo."""
    from django.utils.dateparse import parse_datetime

    out = {}

    def has(k):
        return k in data

    if not partial or has("code"):
        code = normalize_code(data.get("code"))
        if not CODE_RE.match(code):
            raise CouponError("INVALID_INPUT", "Código: 3 a 32 letras, números, - ou _.")
        out["code"] = code
    if not partial or has("kind"):
        kind = str(data.get("kind") or "").upper()
        if kind not in (CouponKind.PERCENT, CouponKind.FIXED):
            raise CouponError("INVALID_INPUT", "Tipo deve ser PERCENT ou FIXED.")
        out["kind"] = kind
    if not partial or has("value"):
        try:
            value = int(data.get("value"))
        except (TypeError, ValueError):
            raise CouponError("INVALID_INPUT", "Valor do desconto inválido.")
        out["value"] = value
    for key, field in (("minSubtotalCents", "min_subtotal_cents"),):
        if has(key) or not partial:
            try:
                v = int(data.get(key) or 0)
            except (TypeError, ValueError):
                raise CouponError("INVALID_INPUT", "Compra mínima inválida.")
            if v < 0 or v > 100_000_000:
                raise CouponError("INVALID_INPUT", "Compra mínima inválida.")
            out[field] = v
    for key, field in (("maxUses", "max_uses"),):
        if has(key) or not partial:
            raw = data.get(key)
            if raw in (None, "", 0, "0"):
                out[field] = None
            else:
                try:
                    v = int(raw)
                except (TypeError, ValueError):
                    raise CouponError("INVALID_INPUT", "Limite de usos inválido.")
                if v < 1 or v > 1_000_000:
                    raise CouponError("INVALID_INPUT", "Limite de usos inválido.")
                out[field] = v
    if has("maxUsesPerCustomer") or not partial:
        raw = data.get("maxUsesPerCustomer")
        try:
            v = 1 if raw in (None, "") else int(raw)
        except (TypeError, ValueError):
            raise CouponError("INVALID_INPUT", "Limite por cliente inválido.")
        if v < 0 or v > 1000:
            raise CouponError("INVALID_INPUT", "Limite por cliente inválido.")
        out["max_uses_per_customer"] = v
    for key, field in (("startsAt", "starts_at"), ("endsAt", "ends_at")):
        if has(key) or not partial:
            raw = data.get(key)
            if raw in (None, ""):
                out[field] = None
            else:
                dt = parse_datetime(str(raw))
                if dt is None:
                    raise CouponError("INVALID_INPUT", "Data inválida.")
                if timezone.is_naive(dt):
                    dt = timezone.make_aware(dt, timezone.get_current_timezone())
                out[field] = dt
    if has("isActive"):
        out["is_active"] = bool(data.get("isActive"))
    if has("description") or not partial:
        desc = str(data.get("description") or "").strip()
        if len(desc) > 140:
            raise CouponError("INVALID_INPUT", "Descrição com no máximo 140 caracteres.")
        out["description"] = desc
    return out


def check_consistency(kind, value, starts_at, ends_at):
    if kind == CouponKind.PERCENT and not (1 <= value <= MAX_PERCENT):
        raise CouponError("INVALID_INPUT", f"Porcentagem deve ser de 1 a {MAX_PERCENT}.")
    if kind == CouponKind.FIXED and not (1 <= value <= 10_000_000):
        raise CouponError("INVALID_INPUT", "Valor do desconto inválido.")
    if starts_at and ends_at and ends_at <= starts_at:
        raise CouponError("INVALID_INPUT", "O fim deve ser depois do início.")
