"""Rastreamento central: junta o que o Melhor Envio e os Correios informam nas movimentações do pedido.

Consultas controladas: no máximo uma a cada SYNC_INTERVAL por pedido (o webhook do Melhor Envio não conta).
"""
import logging
from datetime import datetime, timedelta

from django.db import transaction
from django.utils import timezone

from apps.shipping import deliveries as dlv
from apps.shipping.providers import correios, melhorenvio
from apps.shipping.providers.base import ProviderError

logger = logging.getLogger("myller.shipping")
SYNC_INTERVAL = timedelta(minutes=5)
AUTO_SYNC_INTERVAL = timedelta(hours=2)

# Situação da etiqueta no Melhor Envio -> etapa da entrega (eventos do webhook com o prefixo "order.").
ME_STATUS = {"posted": "SHIPPED", "delivered": "DELIVERED", "undelivered": "DELIVERY_FAILED"}
ME_LABEL_STATUS = {"released": "PURCHASED", "paid": "PURCHASED", "generated": "GENERATED", "canceled": "CANCELED", "cancelled": "CANCELED"}
ME_NOTES = {
    "received": "Recebido no ponto de distribuição da transportadora.",
    "paused": "Entrega interrompida: a transportadora aguarda uma ação da destinatária.",
    "suspended": "Envio suspenso pela transportadora.",
}
# Códigos de evento do manual da API Rastro dos Correios. Os demais viram "Atualização da transportadora".
CORREIOS_EVENTS = {("PO", "01"): "SHIPPED", ("RO", "01"): "IN_TRANSIT", ("OEC", "01"): "OUT_FOR_DELIVERY", ("BDE", "01"): "DELIVERED"}


class TrackingError(Exception):
    def __init__(self, code, message, status=409):
        super().__init__(message)
        self.code, self.message, self.status = code, message, status


def _me_dt(value):
    if not value:
        return None
    try:
        dt = datetime.fromisoformat(str(value))
    except ValueError:
        return None
    return timezone.make_aware(dt, timezone.get_current_timezone()) if timezone.is_naive(dt) else dt


def _set_tracking_code(order, code):
    code = str(code or "").strip().upper()
    if code and dlv.TRACKING_RE.match(code) and order.tracking_code != code:
        order.tracking_code = code
        type(order).objects.filter(id=order.id).update(tracking_code=code)


def _apply_me_status(shipment, status, info):
    """Aplica uma situação do Melhor Envio (consulta ou webhook). Devolve quantos eventos novos."""
    order = shipment.order
    status = str(status or "").lower()
    changed = 0
    label = ME_LABEL_STATUS.get(status)
    if label and shipment.label_status != label:
        order_rank = ["NONE", "IN_CART", "PURCHASED", "GENERATED"]
        if label == "CANCELED" or (shipment.label_status in order_rank and label in order_rank
                                   and order_rank.index(label) > order_rank.index(shipment.label_status)):
            shipment.label_status = label
    _set_tracking_code(order, info.get("tracking"))
    url = str(info.get("tracking_url") or "")
    if url.startswith("https://") and len(url) <= 300:
        shipment.tracking_url = url
    if status == "delivered" and order.delivery_status not in _ON_THE_WAY_OR_DONE:
        # entregue sem "postado" registrado: registra a postagem antes, com a data informada
        if dlv.record_provider_event(order, "SHIPPED", occurred_at=_me_dt(info.get("posted_at")),
                                     external_id=f"me:{shipment.provider_order_id}:posted"):
            changed += 1
            order.refresh_from_db()
    target = ME_STATUS.get(status)
    if target:
        when = _me_dt(info.get(f"{status}_at")) if status != "undelivered" else None
        if dlv.record_provider_event(order, target, occurred_at=when,
                                     external_id=f"me:{shipment.provider_order_id}:{status}"):
            changed += 1
    elif status in ME_NOTES:
        if dlv.record_provider_event(order, "CARRIER_UPDATE", description=ME_NOTES[status],
                                     external_id=f"me:{shipment.provider_order_id}:{status}:{info.get('updated_at') or ''}"):
            changed += 1
    shipment.updated_at = timezone.now()
    shipment.save()
    return changed


_ON_THE_WAY_OR_DONE = {"SHIPPED", "IN_TRANSIT", "OUT_FOR_DELIVERY", "DELIVERY_FAILED", "DELIVERED", "RETURNED"}


def _sync_correios(order):
    events = correios.track(order.tracking_code)
    changed = 0
    for ev in sorted(events, key=lambda e: e["at"] or timezone.now()):
        target = CORREIOS_EVENTS.get((ev["code"], ev["type"]), "CARRIER_UPDATE")
        note = ev["description"] + (f" {ev['detail']}" if ev.get("detail") else "")
        ext = f"co:{order.tracking_code}:{ev['code']}:{ev['type']}:{ev['at'].isoformat() if ev['at'] else ''}"
        if dlv.record_provider_event(order, target, occurred_at=ev["at"], description=note[:200],
                                     location=ev.get("location"), external_id=ext[:80]):
            changed += 1
            order.refresh_from_db()
    return changed


def _correios_trackable(order, shipment):
    """Rastro dos Correios só vale para objetos do contrato da própria loja (não para etiquetas do Melhor Envio)."""
    from_me = shipment is not None and shipment.provider == melhorenvio.PROVIDER
    return not from_me and order.carrier == "CORREIOS" and bool(order.tracking_code) and correios.is_configured()


def sync_order(order_id, *, interval=SYNC_INTERVAL):
    """Consulta o fornecedor do envio do pedido. Levanta TrackingError se não houver o que consultar."""
    from apps.orders.models import Order
    from apps.shipping.models import Shipment

    with transaction.atomic():
        order = Order.objects.select_for_update().filter(id=order_id).first()
        if not order:
            raise TrackingError("NOT_FOUND", "Pedido não encontrado.", 404)
        shipment = Shipment.objects.select_for_update().filter(order=order).first()
        now = timezone.now()
        if shipment and shipment.tracking_synced_at and now - shipment.tracking_synced_at < interval:
            raise TrackingError("TOO_SOON", "O rastreio foi consultado há pouco. Tente de novo em alguns minutos.", 429)
        changed = 0
        try:
            if shipment and shipment.provider == melhorenvio.PROVIDER and shipment.provider_order_id:
                data = melhorenvio.tracking([shipment.provider_order_id])
                info = data.get(shipment.provider_order_id) or {}
                changed += _apply_me_status(shipment, info.get("status"), info)
                order.refresh_from_db()
            if _correios_trackable(order, shipment):
                changed += _sync_correios(order)
            elif not (shipment and shipment.provider == melhorenvio.PROVIDER and shipment.provider_order_id):
                raise TrackingError("NOTHING_TO_TRACK", "Sem rastreio automático para este envio: informe as movimentações manualmente.")
        except ProviderError as e:
            raise TrackingError("PROVIDER_ERROR", e.message, 502)
        if shipment:
            shipment.tracking_synced_at = now
            shipment.save(update_fields=["tracking_synced_at", "updated_at"])
        return changed


def handle_me_webhook(payload):
    """Evento do webhook do Melhor Envio (assinatura já conferida). Devolve True se o envio é nosso."""
    from apps.shipping.models import Shipment

    if not isinstance(payload, dict) or not isinstance(payload.get("data"), dict):
        return False
    event = str(payload.get("event") or "")
    data = payload["data"]
    order_id = str(data.get("id") or "")
    if not event.startswith("order.") or not order_id:
        return False
    with transaction.atomic():
        shipment = Shipment.objects.select_for_update().select_related("order").filter(provider_order_id=order_id).first()
        if not shipment:
            return False
        status = event.split(".", 1)[1]
        info = {**data, "updated_at": data.get(f"{status}_at") or ""}
        _apply_me_status(shipment, status, info)
    return True


def due_for_auto_sync(limit=50):
    """Pedidos a caminho que podem ser consultados pelo comando periódico."""
    from apps.orders.models import Order

    cutoff = timezone.now() - AUTO_SYNC_INTERVAL
    qs = Order.objects.filter(status="SHIPPED").select_related("shipment").order_by("updated_at")
    out = []
    for order in qs[: limit * 3]:
        shipment = getattr(order, "shipment", None)
        if shipment and shipment.tracking_synced_at and shipment.tracking_synced_at > cutoff:
            continue
        has_me = shipment and shipment.provider == melhorenvio.PROVIDER and shipment.provider_order_id
        has_correios = _correios_trackable(order, shipment)
        if has_me or has_correios:
            out.append(order.id)
        if len(out) >= limit:
            break
    return out
