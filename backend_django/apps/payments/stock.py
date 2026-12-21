"""Reserva, baixa e devolução de estoque ligadas a um pagamento (tudo idempotente)."""
from django.db import transaction
from django.utils import timezone

from apps.inventory.models import Inventory, InventoryMovement
from apps.orders.models import Order

from .models import Payment


def release_reservation(order_id, payment_id, movement_key_prefix):
    """Idempotent reservation release. Mirrors Express intent (simplified but safe)."""
    items = list(Order.objects.get(id=order_id).items.all().values('variant_id', 'quantity'))
    normalized = sorted([
        {"variant_id": str(i['variant_id']), "quantity": int(i['quantity'])}
        for i in items if i.get('variant_id')
    ], key=lambda x: x['variant_id'])

    with transaction.atomic():
        Payment.objects.select_for_update().filter(id=payment_id).first()
        for item in normalized:
            Inventory.objects.select_for_update().filter(variant_id=item['variant_id']).first()

        already = 0
        for item in normalized:
            idem_key = f"{movement_key_prefix}:{item['variant_id']}"
            existing = InventoryMovement.objects.filter(payment_id=payment_id, variant_id=item['variant_id'], type='RELEASE').first()
            if existing:
                same = (
                    existing.idempotency_key == idem_key and
                    int(existing.quantity) == item['quantity'] and
                    str(existing.order_id) == str(order_id)
                )
                if not same:
                    raise RuntimeError('RELEASE_ALREADY_EXISTS')
                already += 1
                continue
            inv = Inventory.objects.select_for_update().filter(variant_id=item['variant_id']).first()
            if not inv or inv.quantity_reserved < item['quantity']:
                raise RuntimeError('RESERVATION_RELEASE_INCONSISTENCY')
            InventoryMovement.objects.create(
                variant_id=item['variant_id'], order_id=order_id, payment_id=payment_id,
                type='RELEASE', quantity=item['quantity'], reason='Reservation released',
                created_by_admin_user=None, idempotency_key=idem_key, created_at=timezone.now(),
            )
            inv.quantity_reserved = inv.quantity_reserved - item['quantity']
            inv.updated_at = timezone.now()
            inv.save(update_fields=['quantity_reserved', 'updated_at'])
        return {"released": not (len(normalized) > 0 and already == len(normalized)), "alreadyReleased": (len(normalized) > 0 and already == len(normalized))}


class StockConsumptionError(RuntimeError):
    pass


def _order_quantities_by_variant(order_id):
    totals = {}
    for item in Order.objects.get(id=order_id).items.all().values('variant_id', 'quantity'):
        if item.get('variant_id'):
            key = str(item['variant_id'])
            totals[key] = totals.get(key, 0) + int(item['quantity'])
    return dict(sorted(totals.items()))


def consume_reservation(order_id, payment_id, reason='Venda confirmada: PIX aprovado'):
    """Baixa definitiva do estoque de um pagamento aprovado (idempotente).

    A reserva feita na criação do PIX vira saída: quantity_on_hand e quantity_reserved
    diminuem juntos e fica registrada uma movimentação OUT por tamanho, com chave
    "sale:<pagamento>:<variação>". Chamar de novo para o mesmo pagamento não baixa duas
    vezes. Se a reserva já tinha sido liberada (ex.: PIX expirado), nada é baixado:
    o pedido vai para revisão manual por outro caminho.
    """
    quantities = _order_quantities_by_variant(order_id)
    consumed, skipped = 0, 0
    with transaction.atomic():
        Payment.objects.select_for_update().filter(id=payment_id).first()
        for variant_id, qty in quantities.items():
            key = f"sale:{payment_id}:{variant_id}"
            if InventoryMovement.objects.filter(idempotency_key=key).exists():
                skipped += 1
                continue
            if InventoryMovement.objects.filter(payment_id=payment_id, variant_id=variant_id, type='RELEASE').exists():
                raise StockConsumptionError('RESERVATION_ALREADY_RELEASED')
            inv = Inventory.objects.select_for_update().filter(variant_id=variant_id).first()
            if not inv or inv.quantity_reserved < qty or inv.quantity_on_hand < qty:
                raise StockConsumptionError('RESERVATION_CONSUME_INCONSISTENCY')
            now = timezone.now()
            InventoryMovement.objects.create(
                variant_id=variant_id, order_id=order_id, payment_id=payment_id, type='OUT', quantity=qty,
                reason=reason, created_by_admin_user=None, idempotency_key=key, created_at=now,
            )
            inv.quantity_on_hand -= qty
            inv.quantity_reserved -= qty
            inv.updated_at = now
            inv.save(update_fields=['quantity_on_hand', 'quantity_reserved', 'updated_at'])
            consumed += 1
    return {"consumed": consumed, "alreadyConsumed": skipped}


def stock_was_consumed(payment_id):
    return InventoryMovement.objects.filter(payment_id=payment_id, type='OUT', idempotency_key__startswith=f"sale:{payment_id}:").exists()


def consume_or_flag(order_id, payment_id):
    """Baixa o estoque; se não for possível, marca o pedido para revisão sem perder o pagamento."""
    try:
        consume_reservation(order_id, payment_id)
        return True
    except StockConsumptionError as exc:
        Order.objects.filter(id=order_id).update(
            status='PAYMENT_REVIEW',
            admin_note=f'Pagamento aprovado, mas a baixa automática do estoque falhou ({exc}). Conferir o estoque.',
            updated_at=timezone.now(),
        )
        return False
