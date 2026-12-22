"""Histórico do pedido (linha do tempo da cliente e do painel).

Os eventos são gravados sozinhos: Order.save() e Order.objects...update() chamam
record_change sempre que status ou payment_status mudam. Falha ao gravar o
histórico nunca derruba a operação principal (savepoint próprio).
"""
import logging

from django.db import transaction
from django.utils import timezone

log = logging.getLogger("myller.orders")

STATUS_LABELS = {
    "DRAFT": "Pedido iniciado",
    "AWAITING_SHIPPING": "Pedido feito, aguardando o frete",
    "PENDING": "Frete calculado, aguardando o pagamento",
    "CONFIRMED": "Pedido confirmado",
    "PAID": "Pagamento aprovado",
    "PICKING": "Em separação",
    "SHIPPED": "Pedido enviado",
    "DELIVERED": "Pedido entregue",
    "CANCELED": "Pedido cancelado",
    "PAYMENT_REVIEW": "Pagamento em análise",
}
PAYMENT_LABELS = {
    "PAID": "Pagamento aprovado",
    "FAILED": "Pagamento não aprovado",
    "EXPIRED": "O PIX expirou sem pagamento",
    "REFUNDED": "Pagamento estornado",
    "CANCELED": "Pagamento cancelado",
}
TONES = {"CANCELED": "danger", "FAILED": "danger", "EXPIRED": "warn", "PAYMENT_REVIEW": "warn",
         "PAID": "ok", "SHIPPED": "ok", "DELIVERED": "ok"}

# Etapas mostradas no acompanhamento da cliente
STEPS = ["Pedido confirmado", "Preparando pedido", "Enviado", "Em trânsito", "Saiu para entrega", "Entregue"]
_STATUS_STEP = {"PAID": 0, "PICKING": 1, "SHIPPED": 2, "DELIVERED": 5}
_DELIVERY_STEP = {"PREPARING": 1, "SHIPPED": 2, "IN_TRANSIT": 3, "DELIVERY_FAILED": 3, "OUT_FOR_DELIVERY": 4,
                  "DELIVERED": 5}
# Retirada na loja: sem transportadora
PICKUP_STEPS = ["Pedido confirmado", "Em separação", "Pronto para retirada", "Retirado na loja"]
_PICKUP_STATUS_STEP = {"PAID": 0, "PICKING": 1, "DELIVERED": 3}
_PICKUP_DELIVERY_STEP = {"PREPARING": 1, "READY_FOR_PICKUP": 2, "PICKED_UP": 3}
_PICKUP_LABELS = {"Pedido entregue": "Pedido retirado na loja",
                  "Frete calculado, aguardando o pagamento": "Aguardando o pagamento"}


def record_change(order_id, previous, current):
    from .models import OrderEvent

    prev_status, prev_pay = previous if previous else (None, None)
    status, pay = current
    if previous and prev_status == status and prev_pay == pay:
        return
    try:
        with transaction.atomic():
            OrderEvent.objects.create(
                order_id=order_id, status=status, payment_status=pay,
                previous_status=prev_status, previous_payment_status=prev_pay,
                created_at=timezone.now(),
            )
    except Exception:  # histórico nunca bloqueia pedido ou pagamento
        log.warning("Falha ao gravar o histórico do pedido %s", order_id, exc_info=True)


def _label(event, first):
    if first:
        return "Pedido feito"
    if event.status != event.previous_status:
        if event.status in ("PAID", "PAYMENT_REVIEW") or event.payment_status == event.previous_payment_status:
            return STATUS_LABELS.get(event.status)
        return PAYMENT_LABELS.get(event.payment_status) or STATUS_LABELS.get(event.status)
    return PAYMENT_LABELS.get(event.payment_status)


def timeline(order):
    """Lista [{label, at, tone}] em ordem cronológica, sem repetições."""
    items = []
    events = list(order.events.all().order_by("created_at", "id"))
    # Pedido anterior ao histórico: o primeiro evento já é uma mudança, não a criação.
    legacy = bool(events) and events[0].previous_status is not None
    if legacy and order.created_at:
        items.append({"label": "Pedido feito", "at": order.created_at.isoformat(), "tone": ""})
    for idx, ev in enumerate(events):
        label = _label(ev, idx == 0 and not legacy)
        if order.carrier == "PICKUP":
            label = _PICKUP_LABELS.get(label, label)
        if not label or (items and items[-1]["label"] == label):
            continue
        tone = TONES.get(ev.status if ev.status != ev.previous_status else ev.payment_status, "")
        items.append({"label": label, "at": ev.created_at.isoformat(), "tone": "" if (idx == 0 and not legacy) else tone})
    if not items and order.created_at:
        # Pedidos anteriores ao histórico: mostra o início e a situação atual.
        items.append({"label": "Pedido feito", "at": order.created_at.isoformat(), "tone": ""})
        current = STATUS_LABELS.get(order.status)
        if order.status not in ("AWAITING_SHIPPING", "DRAFT") and current and order.updated_at:
            items.append({"label": current, "at": order.updated_at.isoformat(), "tone": TONES.get(order.status, "")})
    return items


def progress(order):
    """Etapa atual (índice em STEPS). -1 antes do pagamento ou quando cancelado."""
    pickup = order.carrier == "PICKUP"
    steps, by_status, by_delivery = ((PICKUP_STEPS, _PICKUP_STATUS_STEP, _PICKUP_DELIVERY_STEP) if pickup
                                     else (STEPS, _STATUS_STEP, _DELIVERY_STEP))
    base = {"steps": steps, "canceled": order.status == "CANCELED", "awaitingPayment": False}
    if order.status == "CANCELED":
        return {**base, "current": -1}
    if order.payment_status != "PAID" or order.status not in by_status:
        return {**base, "current": -1, "awaitingPayment": order.status != "PAYMENT_REVIEW"}
    current = max(by_status[order.status], by_delivery.get(order.delivery_status, 0))
    return {**base, "current": current, "returned": order.delivery_status == "RETURNED"}
