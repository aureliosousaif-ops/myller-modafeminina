"""Lançamento financeiro das baixas manuais de estoque (vendas fora do site).

Regra: baixa manual (movimentação OUT sem pedido) feita pelo perfil da loja é venda paga.
Cada baixa gera no máximo um ManualSale (OneToOne com a movimentação), com o preço e o custo
cadastrados no momento do lançamento. Pedidos, clientes, estoque e movimentações nunca são
alterados aqui.
"""
from django.db import transaction
from django.utils import timezone

from apps.accounts.models import AdminUser

from .models import InventoryMovement, ManualSale, WriteOffDismissal

STORE_PROFILE_NAME = "MYLLER"
SALE_REASON = "Venda pelo WhatsApp"  # mesmo texto que o painel grava na baixa

PENDING, RECORDED, REVIEW, DISMISSED = "PENDING", "RECORDED", "REVIEW", "DISMISSED"


class SalesSelectionError(ValueError):
    pass


def is_store_profile(admin):
    return bool(admin) and (getattr(admin, "name", "") or "").strip().upper() == STORE_PROFILE_NAME


def store_profile_ids():
    return [a.id for a in AdminUser.objects.only("id", "name") if is_store_profile(a)]


def _manual_outs():
    """Baixas feitas à mão no painel. As do site têm pedido/pagamento e já contam como pedido pago."""
    return InventoryMovement.objects.filter(
        type="OUT", order__isnull=True, payment__isnull=True, created_by_admin_user__isnull=False)


def _paid_orders_without_stock_out(movements):
    """{movimentação: código} quando um pedido PAGO da mesma peça ficou sem baixa automática.

    Nesse caso a baixa manual pode ser a saída daquele pedido: lançar contaria a venda duas vezes.
    """
    from apps.orders.models import OrderItem

    variants = {m.variant_id for m in movements}
    if not variants:
        return {}
    automatic = set(InventoryMovement.objects.filter(type="OUT", order__isnull=False, variant_id__in=variants)
                    .values_list("order_id", "variant_id"))
    by_variant = {}
    rows = (OrderItem.objects.filter(variant_id__in=variants, order__payment_status="PAID")
            .values_list("variant_id", "order_id", "order__code", "order__created_at"))
    for variant_id, order_id, code, created_at in rows:
        if (order_id, variant_id) not in automatic:
            by_variant.setdefault(variant_id, []).append((created_at, code))
    found = {}
    for m in movements:
        code = next((c for at, c in by_variant.get(m.variant_id, []) if at <= m.created_at), None)
        if code:
            found[m.id] = code
    return found


def _create_sale(movement, origin):
    product = movement.variant.product
    sale, _ = ManualSale.objects.get_or_create(movement=movement, defaults={
        "quantity": movement.quantity,
        "unit_price_cents": product.price_pix_cents,
        "revenue_cents": product.price_pix_cents * movement.quantity,
        "unit_cost_cents": product.cost_cents,
        "sold_at": movement.created_at,
        "origin": origin,
        "created_at": timezone.now(),
    })
    return sale


def record_sale_for(movement, admin):
    """Chamar dentro da transação da baixa. Devolve o lançamento ou None quando não se aplica."""
    if movement.type != "OUT" or movement.order_id or movement.payment_id or not is_store_profile(admin):
        return None
    if movement.variant.product.price_pix_cents <= 0 or _paid_orders_without_stock_out([movement]):
        return None  # Fica em "conferir" na auditoria.
    return _create_sale(movement, ManualSale.AUTO)


def _sale_name(sale):
    variant = sale.movement.variant
    return f"{variant.product.name} ({variant.size.label})"


def _sale_note(sale):
    """O que foi anotado na baixa além do motivo padrão (em geral, o nome da cliente)."""
    note = (sale.movement.reason or "").strip()
    if note.startswith(SALE_REASON):
        note = note[len(SALE_REASON):].lstrip(" :")
    return note or None


def sale_as_order(sale):
    """A baixa paga no formato da lista de pedidos: já nasce paga e entregue."""
    return {
        "id": str(sale.id), "kind": "WRITE_OFF", "code": _sale_name(sale),
        "deliveryMethod": "PICKUP", "status": "DELIVERED", "paymentStatus": "PAID", "channel": "STORE", "currency": "BRL",
        "totalCents": sale.revenue_cents, "subtotalCents": sale.revenue_cents, "shippingCents": None,
        "createdAt": _iso(sale.sold_at), "recipientName": _sale_note(sale), "shippingCity": None, "shippingState": None,
        "customer": None, "itemsCount": sale.quantity, "_count": {"items": sale.quantity, "payments": 0},
    }


def sale_as_payment(sale):
    """A baixa paga no formato da lista de pagamentos. A forma de pagamento não é registrada na baixa."""
    sold_at, note = _iso(sale.sold_at), _sale_note(sale)
    return {
        "id": str(sale.id), "kind": "WRITE_OFF", "orderId": None, "provider": "STORE", "method": "STORE", "status": "PAID",
        "amountCents": sale.revenue_cents, "externalIdMasked": None, "generatedAt": sold_at, "expiresAt": None,
        "paidAt": sold_at, "createdAt": sold_at, "updatedAt": sold_at,
        "order": {"code": _sale_name(sale), "paymentStatus": "PAID", "status": "DELIVERED", "totalCents": sale.revenue_cents,
                  "customer": {"fullName": note, "email": None} if note else None},
    }


def page_with_sales(others, sales, page, page_size):
    """Uma página de pedidos (ou pagamentos) e baixas pagas, do mais novo ao mais antigo, e o total dos dois."""
    top = page * page_size
    sales = sales.select_related("movement__variant__product", "movement__variant__size")
    rows = [(o.created_at, str(o.id), o) for o in others.order_by("-created_at", "-id")[:top]]
    rows += [(s.sold_at, str(s.id), s) for s in sales.order_by("-sold_at", "-id")[:top]]
    rows.sort(key=lambda row: row[:2], reverse=True)
    return [row[2] for row in rows[top - page_size:top]], others.count() + sales.count()


def fill_missing_costs(product_id, cost_cents):
    """Custo cadastrado depois da venda: completa só os lançamentos que estavam sem custo."""
    if cost_cents is None:
        return 0
    return (ManualSale.objects.filter(movement__variant__product_id=product_id, unit_cost_cents__isnull=True)
            .update(unit_cost_cents=cost_cents))


def _iso(value):
    return value.isoformat() if value else None


def audit():
    """Fotografia somente leitura de todas as baixas e do que já está no financeiro."""
    profile = set(store_profile_ids())
    movements = list(_manual_outs().select_related("variant__product", "variant__size", "created_by_admin_user", "sale", "dismissal")
                     .order_by("-created_at", "id"))
    mine = [m for m in movements if m.created_by_admin_user_id in profile]
    suspects = _paid_orders_without_stock_out([m for m in mine if not hasattr(m, "sale")])

    items = []
    totals = {"movements": len(mine), "pieces": 0, "recordedPieces": 0, "pendingPieces": 0, "reviewPieces": 0, "dismissedPieces": 0,
              "revenueCents": 0, "costCents": 0, "profitCents": 0, "piecesWithoutCost": 0, "pendingRevenueCents": 0}
    for m in mine:
        product, sale = m.variant.product, getattr(m, "sale", None)
        note = None
        if sale:
            status = RECORDED
            price, revenue, cost = sale.unit_price_cents, sale.revenue_cents, sale.cost_cents
        else:
            status = PENDING
            price, revenue = product.price_pix_cents, product.price_pix_cents * m.quantity
            cost = product.cost_cents * m.quantity if product.cost_cents is not None else None
            if hasattr(m, "dismissal"):
                status = DISMISSED
            elif m.id in suspects:
                status, note = REVIEW, f"Pode ser a saída do pedido pago {suspects[m.id]}, que já conta no financeiro."
            elif product.price_pix_cents <= 0:
                status, note = REVIEW, "Peça sem preço cadastrado."
        totals["pieces"] += m.quantity
        if status == RECORDED:
            totals["recordedPieces"] += m.quantity
            totals["revenueCents"] += revenue
            if cost is None:
                totals["piecesWithoutCost"] += m.quantity
            else:
                totals["costCents"] += cost
                totals["profitCents"] += revenue - cost
        elif status == PENDING:
            totals["pendingPieces"] += m.quantity
            totals["pendingRevenueCents"] += revenue
        elif status == DISMISSED:
            totals["dismissedPieces"] += m.quantity
        else:
            totals["reviewPieces"] += m.quantity
        items.append({
            "movementId": str(m.id), "soldAt": _iso(m.created_at), "productName": product.name,
            "sizeLabel": m.variant.size.label, "quantity": m.quantity, "reason": m.reason,
            "adminName": m.created_by_admin_user.name, "unitPriceCents": price, "revenueCents": revenue,
            "costCents": cost, "profitCents": None if cost is None else revenue - cost,
            "status": status, "origin": sale.origin if sale else None, "note": note,
        })

    others = {}
    for m in movements:
        if m.created_by_admin_user_id not in profile:
            row = others.setdefault(m.created_by_admin_user_id, {"name": m.created_by_admin_user.name, "movements": 0, "pieces": 0})
            row["movements"] += 1
            row["pieces"] += m.quantity
    adjustments = InventoryMovement.objects.filter(type="ADJUSTMENT_OUT", created_by_admin_user_id__in=profile)
    automatic = InventoryMovement.objects.filter(type="OUT").exclude(id__in=[m.id for m in movements])
    return {
        "profileName": STORE_PROFILE_NAME,
        "profileFound": bool(profile),
        "totals": totals,
        "ignored": {
            "movements": sum(r["movements"] for r in others.values()),
            "pieces": sum(r["pieces"] for r in others.values()),
            "byAdmin": sorted(others.values(), key=lambda r: -r["pieces"]),
            "siteMovements": automatic.count(),
            "storeAdjustments": adjustments.count(),
        },
        "items": items,
    }


def _history(ids):
    return list(InventoryMovement.objects.filter(id__in=ids).order_by("id").values_list(
        "id", "variant_id", "type", "quantity", "reason", "created_by_admin_user_id", "order_id", "payment_id", "created_at"))


def _lock_store_write_offs(ids):
    locked = list(_manual_outs().select_for_update()
                  .filter(id__in=ids, created_by_admin_user_id__in=store_profile_ids()).order_by("id"))
    if len(locked) != len(ids):
        raise SalesSelectionError("Há baixa selecionada que não é do perfil MYLLER. Atualize a lista e tente de novo.")


def dismiss(movement_ids, admin):
    """Marca como "não é venda" e tira do financeiro, se já estava. A baixa e o estoque não mudam."""
    ids = {str(i) for i in movement_ids}
    with transaction.atomic():
        _lock_store_write_offs(ids)
        ManualSale.objects.filter(movement_id__in=ids).delete()
        for movement_id in sorted(ids):
            WriteOffDismissal.objects.get_or_create(movement_id=movement_id, defaults={
                "dismissed_by_id": getattr(admin, "id", None), "created_at": timezone.now()})


def restore(movement_ids):
    """Desfaz o "não é venda": a baixa volta para "falta lançar"."""
    ids = {str(i) for i in movement_ids}
    with transaction.atomic():
        _lock_store_write_offs(ids)
        WriteOffDismissal.objects.filter(movement_id__in=ids).delete()


def regularize(movement_ids):
    """Lança as baixas escolhidas. Repetir a chamada não cria segundo lançamento."""
    ids = {str(i) for i in movement_ids}
    with transaction.atomic():
        _lock_store_write_offs(ids)
        if WriteOffDismissal.objects.filter(movement_id__in=ids).exists():
            raise SalesSelectionError("Há baixa marcada como “não é venda”. Atualize a lista e tente de novo.")
        before = _history(ids)
        existing = set(ManualSale.objects.filter(movement_id__in=ids).values_list("movement_id", flat=True))
        created = []
        rows = InventoryMovement.objects.filter(id__in=ids).select_related("variant__product").order_by("id")
        for m in rows:
            if m.id in existing:
                continue
            if m.variant.product.price_pix_cents <= 0:
                raise SalesSelectionError(f"“{m.variant.product.name}” está sem preço cadastrado.")
            created.append(_create_sale(m, ManualSale.RETROACTIVE))
        if _history(ids) != before:
            raise RuntimeError("HISTORY_CHANGED")
    known = [s for s in created if s.unit_cost_cents is not None]
    return {
        "createdPieces": sum(s.quantity for s in created),
        "createdMovements": len(created),
        "alreadyRecordedMovements": len(existing),
        "revenueCents": sum(s.revenue_cents for s in created),
        "costCents": sum(s.cost_cents for s in known),
        "profitCents": sum(s.revenue_cents - s.cost_cents for s in known),
        "piecesWithoutCost": sum(s.quantity for s in created if s.unit_cost_cents is None),
        "historyPreserved": True,
    }
