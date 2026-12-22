"""Entregas: transportadora, rastreio e movimentações (Etapa 1: atualização manual pelo painel).

Nenhum status é inventado: cada movimentação é informada por uma pessoa do painel
(source=MANUAL). A integração com transportadora usará o mesmo modelo (source=PROVIDER).
"""
import re
from datetime import date, datetime, timedelta

from django.db import transaction
from django.utils import timezone

TRACKING_RE = re.compile(r"^[A-Z0-9-]{4,40}$")

CARRIERS = {
    "CORREIOS": "Correios",
    "JADLOG": "Jadlog",
    "LOGGI": "Loggi",
    "JT": "J&T Express",
    "AZUL": "Azul Cargo Express",
    "LOCAL": "Entrega local (motoboy)",
    "PICKUP": "Retirada na loja",
    "OTHER": "Outra transportadora",
}
# Só links de páginas públicas de rastreio conhecidas; sem montar URL com parâmetros.
CARRIER_TRACKING_PAGES = {
    "CORREIOS": "https://rastreamento.correios.com.br/app/index.php",
}

DELIVERY_STATUS = {
    "PREPARING": "Preparando pedido",
    "SHIPPED": "Enviado",
    "IN_TRANSIT": "Em trânsito",
    "OUT_FOR_DELIVERY": "Saiu para entrega",
    "DELIVERY_FAILED": "Tentativa de entrega sem sucesso",
    "DELIVERED": "Entregue",
    "RETURNED": "Devolvido ao remetente",
    "READY_FOR_PICKUP": "Pronto para retirada",
    "PICKED_UP": "Retirado na loja",
    "CARRIER_UPDATE": "Atualização da transportadora",  # evento do fornecedor que não muda a etapa
}
_ON_THE_WAY = {"SHIPPED", "IN_TRANSIT", "OUT_FOR_DELIVERY", "DELIVERY_FAILED"}
_FINAL = {"DELIVERED", "RETURNED", "PICKED_UP"}
# Estado atual da entrega -> movimentações aceitas
_ALLOWED = {
    None: {"PREPARING", "SHIPPED"},
    "PREPARING": {"PREPARING", "SHIPPED"},
    **{s: {"IN_TRANSIT", "OUT_FOR_DELIVERY", "DELIVERY_FAILED", "DELIVERED", "RETURNED"} for s in _ON_THE_WAY},
    "DELIVERED": set(),
    "RETURNED": set(),
}
# Retirada na loja: separar, avisar a cliente e registrar a retirada.
_ALLOWED_PICKUP = {
    None: {"PREPARING", "READY_FOR_PICKUP"},
    "PREPARING": {"PREPARING", "READY_FOR_PICKUP"},
    "READY_FOR_PICKUP": {"PICKED_UP"},
    "PICKED_UP": set(),
}


def allowed_events(order):
    table = _ALLOWED_PICKUP if order.carrier == "PICKUP" else _ALLOWED
    return table.get(order.delivery_status, set())


def pickup_whatsapp_url(order):
    """Link do WhatsApp com o aviso de retirada para o telefone da cliente (None sem telefone)."""
    from urllib.parse import quote

    from .config import pickup

    phone = order.shipping_phone or (order.customer.phone if order.customer_id else None)
    digits = re.sub(r"\D", "", str(phone or ""))
    if len(digits) in (10, 11):
        digits = "55" + digits
    if not (12 <= len(digits) <= 13):
        return None
    name = (order.shipping_recipient_name or (order.customer.full_name if order.customer_id else "") or "").split()
    info = pickup()
    lines = [f"Olá{', ' + name[0] if name else ''}! Seu pedido {order.code} da MYLLER já está separado e pronto para retirada."]
    if info["address"]:
        lines.append(f"Endereço: {info['address']}")
    if info["hours"]:
        lines.append(f"Horário: {info['hours']}")
    if info["notes"]:
        lines.append(info["notes"])
    lines.append("Leve o código do pedido. Qualquer dúvida, é só responder esta mensagem.")
    return "https://wa.me/" + digits + "?text=" + quote("\n".join(lines))
DELIVERABLE_ORDER_STATUS = {"PAID", "PICKING", "SHIPPED", "DELIVERED"}


class DeliveryError(Exception):
    def __init__(self, code, message, status=400):
        super().__init__(message)
        self.code, self.message, self.status = code, message, status


def carrier_label(order):
    if order.carrier == "OTHER":
        return order.carrier_name or CARRIERS["OTHER"]
    return CARRIERS.get(order.carrier) if order.carrier else None


def _check_order(order):
    if order.payment_status != "PAID" or order.status not in DELIVERABLE_ORDER_STATUS:
        raise DeliveryError("ORDER_NOT_READY", "A entrega só pode ser registrada em pedidos pagos e não cancelados.", 409)


def _parse_dt(value, field):
    if value in (None, ""):
        return None
    try:
        dt = datetime.fromisoformat(str(value).replace("Z", "+00:00"))
    except ValueError:
        raise DeliveryError("INVALID_INPUT", f"Data inválida em {field}.")
    if timezone.is_naive(dt):
        dt = timezone.make_aware(dt, timezone.get_current_timezone())
    return dt


def _text(data, key, limit):
    value = data.get(key)
    if value is None:
        return None
    return str(value).strip()[:limit] or None


def update_details(order, data):
    """Transportadora, modalidade, código, postagem e previsão. Devolve os campos alterados."""
    _check_order(order)
    changed = []
    if "carrier" in data:
        carrier = (str(data.get("carrier") or "").strip().upper()) or None
        if carrier and carrier not in CARRIERS:
            raise DeliveryError("INVALID_INPUT", "Transportadora inválida.")
        order.carrier = carrier
        changed.append("carrier")
    if "carrierName" in data:
        order.carrier_name = _text(data, "carrierName", 60)
        changed.append("carrier_name")
    if order.carrier == "OTHER" and not order.carrier_name:
        raise DeliveryError("INVALID_INPUT", "Informe o nome da transportadora.")
    if order.carrier != "OTHER":
        order.carrier_name = None
    if "service" in data:
        order.shipping_service = _text(data, "service", 60)
        changed.append("shipping_service")
    if "trackingCode" in data:
        code = str(data.get("trackingCode") or "").strip().upper().replace(" ", "")
        if code and not TRACKING_RE.match(code):
            raise DeliveryError("INVALID_INPUT", "Código de rastreio inválido: use de 4 a 40 letras, números ou hífen.")
        order.tracking_code = code or None
        changed.append("tracking_code")
    if "postedAt" in data:
        posted = _parse_dt(data.get("postedAt"), "postedAt")
        if posted and (posted > timezone.now() + timedelta(minutes=5) or posted < order.created_at - timedelta(days=1)):
            raise DeliveryError("INVALID_INPUT", "A data de postagem precisa ser entre o pedido e agora.")
        order.posted_at = posted
        changed.append("posted_at")
    if "estimatedDeliveryDate" in data:
        raw = data.get("estimatedDeliveryDate")
        if raw in (None, ""):
            order.estimated_delivery_date = None
        else:
            try:
                eta = date.fromisoformat(str(raw))
            except ValueError:
                raise DeliveryError("INVALID_INPUT", "Previsão de entrega inválida.")
            if eta < timezone.localtime(order.created_at).date() or eta > timezone.localdate() + timedelta(days=120):
                raise DeliveryError("INVALID_INPUT", "A previsão de entrega precisa ser depois do pedido e em até 120 dias.")
            order.estimated_delivery_date = eta
        changed.append("estimated_delivery_date")
    if changed:
        order.updated_at = timezone.now()
        order.save()
    return changed


def add_event(order, data, actor_name=None, source="MANUAL", external_id=None):
    """Registra uma movimentação e ajusta a etapa do pedido quando for o caso."""
    from apps.orders.models import DeliveryEvent

    _check_order(order)
    status = str(data.get("status") or "").strip().upper()
    if status not in DELIVERY_STATUS:
        raise DeliveryError("INVALID_INPUT", "Situação da entrega inválida.")
    if status not in allowed_events(order):
        current = DELIVERY_STATUS.get(order.delivery_status, "sem movimentação")
        raise DeliveryError("INVALID_TRANSITION", f"Não é possível registrar “{DELIVERY_STATUS[status]}” depois de “{current}”.", 409)
    if status == "SHIPPED" and not order.carrier:
        raise DeliveryError("CARRIER_REQUIRED", "Escolha a transportadora antes de marcar como enviado.", 409)
    if status == "SHIPPED":
        _require_paid_label(order)
    now = timezone.now()
    occurred = _parse_dt(data.get("occurredAt"), "occurredAt") or now
    if occurred > now + timedelta(minutes=5) or occurred < order.created_at - timedelta(days=1):
        raise DeliveryError("INVALID_INPUT", "A data da movimentação precisa ser entre o pedido e agora.")

    with transaction.atomic():
        DeliveryEvent.objects.create(
            order=order, status=status, description=_text(data, "description", 200),
            location=_text(data, "location", 120), occurred_at=occurred, source=source,
            created_by_name=(actor_name or "")[:120] or None, created_at=now, external_id=external_id,
        )
        order.delivery_status = status
        if status == "PREPARING" and order.status == "PAID":
            order.status = "PICKING"
        elif status == "SHIPPED":
            order.posted_at = order.posted_at or occurred
            if order.status in ("PAID", "PICKING"):
                order.status = "SHIPPED"
        elif status == "READY_FOR_PICKUP" and order.status == "PAID":
            order.status = "PICKING"
        elif status in ("DELIVERED", "PICKED_UP"):
            order.delivered_at = occurred
            order.status = "DELIVERED"
        order.updated_at = now
        order.save()
    return order


def carrier_code_for(name):
    """Nome da transportadora vindo do fornecedor -> código da loja (OTHER quando não conhecido)."""
    key = re.sub(r"[^a-z0-9&]+", "", str(name or "").lower())
    for code, needle in (("CORREIOS", "correios"), ("JADLOG", "jadlog"), ("LOGGI", "loggi"),
                         ("JT", "j&t"), ("JT", "jtexpress"), ("AZUL", "azul")):
        if needle in key:
            return code
    return "OTHER"


def record_provider_event(order, status, *, occurred_at=None, description=None, location=None, external_id=None):
    """Movimentação vinda do Melhor Envio ou dos Correios. Não repete o mesmo evento.

    Se a etapa não puder avançar a partir da atual, o evento fica como "Atualização da transportadora".
    Devolve True quando gravou algo novo.
    """
    from apps.orders.models import DeliveryEvent

    if external_id and DeliveryEvent.objects.filter(order=order, external_id=external_id).exists():
        return False
    now = timezone.now()
    when = min(occurred_at or now, now)
    when = max(when, order.created_at)
    data = {"status": status, "occurredAt": when.isoformat(), "description": description, "location": location}
    allowed = status in allowed_events(order)
    if allowed and order.payment_status == "PAID" and order.status in DELIVERABLE_ORDER_STATUS \
            and (status != "SHIPPED" or order.carrier):
        add_event(order, data, actor_name=None, source="PROVIDER", external_id=external_id)
        return True
    label = DELIVERY_STATUS.get(status)
    note = description or label
    DeliveryEvent.objects.create(order=order, status="CARRIER_UPDATE", description=(note or "")[:200] or None,
                                 location=(location or "")[:120] or None, occurred_at=when, source="PROVIDER",
                                 created_at=now, external_id=external_id)
    return True


def sync_from_order_status(order, new_status, actor_name=None):
    """Mudança de etapa feita pela tela do pedido: mantém a entrega coerente (sem inventar dados)."""
    from apps.orders.models import DeliveryEvent

    if order.carrier == "PICKUP":
        mapping = {"PICKING": "PREPARING", "DELIVERED": "PICKED_UP"}
    else:
        mapping = {"PICKING": "PREPARING", "SHIPPED": "SHIPPED", "DELIVERED": "DELIVERED"}
    status = mapping.get(new_status)
    if not status or order.delivery_status == status:
        return
    now = timezone.now()
    DeliveryEvent.objects.create(order=order, status=status, occurred_at=now, source="MANUAL",
                                 created_by_name=(actor_name or "")[:120] or None, created_at=now)
    fields = {"delivery_status": status}
    if status == "SHIPPED" and not order.posted_at:
        fields["posted_at"] = now
    if status in ("DELIVERED", "PICKED_UP"):
        fields["delivered_at"] = now
    for k, v in fields.items():
        setattr(order, k, v)
    type(order).objects.filter(id=order.id).update(**fields)


def _shipment_of(order):
    from apps.shipping.models import Shipment

    try:
        return order.shipment
    except Shipment.DoesNotExist:
        return None


def _tracking_page(order, shipment):
    if not order.tracking_code:
        return None
    if order.carrier in CARRIER_TRACKING_PAGES:
        return CARRIER_TRACKING_PAGES[order.carrier]
    if shipment and shipment.tracking_url:
        return shipment.tracking_url
    return None


def _last_update(events, shipment):
    stamps = [e.occurred_at for e in events[:1]]
    if shipment and shipment.tracking_synced_at:
        stamps.append(shipment.tracking_synced_at)
    return max(stamps).isoformat() if stamps else None


PROVIDER_LABELS = {"SUPERFRETE": "SuperFrete", "MELHOR_ENVIO": "Melhor Envio", "CORREIOS": "Correios (contrato da loja)", "MANUAL": "Cotação da loja"}
LABEL_STATUS = {"NONE": "Sem etiqueta", "IN_CART": "Criada, aguardando pagamento", "PURCHASED": "Paga, pronta para imprimir",
                "GENERATED": "Gerada com rastreio, pronta para imprimir", "CANCELED": "Cancelada"}


def _require_paid_label(order):
    """Envio pela SuperFrete só pode ser marcado como enviado com a etiqueta paga."""
    shipment = _shipment_of(order)
    if shipment and shipment.provider == "SUPERFRETE" and shipment.label_status not in ("PURCHASED", "GENERATED"):
        raise DeliveryError("LABEL_NOT_PAID", "Pague a etiqueta na SuperFrete antes de marcar como enviado.", 409)


def shipment_admin_payload(shipment):
    if not shipment:
        return None
    return {
        "provider": shipment.provider, "providerLabel": PROVIDER_LABELS.get(shipment.provider, shipment.provider),
        "serviceId": shipment.service_id, "carrier": shipment.carrier_name, "service": shipment.service_name,
        "priceCents": shipment.price_cents,
        "deliveryDays": {"min": shipment.delivery_days_min, "max": shipment.delivery_days_max},
        "package": shipment.package, "labelStatus": shipment.label_status,
        "labelStatusLabel": LABEL_STATUS.get(shipment.label_status, shipment.label_status),
        "labelPriceCents": shipment.label_price_cents, "providerProtocol": shipment.provider_protocol,
        "labelSupported": shipment.provider in ("SUPERFRETE", "MELHOR_ENVIO"),
        "labelPrintable": (shipment.label_status in ("PURCHASED", "GENERATED")) if shipment.provider == "SUPERFRETE" else shipment.label_status == "GENERATED",
        "providerOrderId": shipment.provider_order_id,
        "trackingSyncedAt": shipment.tracking_synced_at.isoformat() if shipment.tracking_synced_at else None,
        "lastError": shipment.last_error,
        "quoteId": str(shipment.quote_id) if shipment.quote_id else None,
    }


def delivery_payload(order, *, admin=False):
    events = list(order.delivery_events.all().order_by("-occurred_at", "-created_at"))
    shipment = _shipment_of(order)
    today = timezone.localdate()
    late = bool(order.estimated_delivery_date and order.delivery_status not in _FINAL
                and order.estimated_delivery_date < today)
    payload = {
        "status": order.delivery_status,
        "statusLabel": DELIVERY_STATUS.get(order.delivery_status) if order.delivery_status else None,
        "carrier": order.carrier,
        "carrierLabel": carrier_label(order),
        "carrierName": order.carrier_name,
        "service": order.shipping_service or (shipment.service_name if shipment else None),
        "trackingCode": order.tracking_code,
        "trackingPage": _tracking_page(order, shipment),
        "deliveryDays": ({"min": shipment.delivery_days_min, "max": shipment.delivery_days_max} if shipment else None),
        "lastUpdate": _last_update(events, shipment),
        "postedAt": order.posted_at.isoformat() if order.posted_at else None,
        "estimatedDeliveryDate": order.estimated_delivery_date.isoformat() if order.estimated_delivery_date else None,
        "deliveredAt": order.delivered_at.isoformat() if order.delivered_at else None,
        "late": late,
        "events": [
            {
                "status": e.status,
                "label": DELIVERY_STATUS.get(e.status, e.status),
                "description": e.description,
                "location": e.location,
                "at": e.occurred_at.isoformat(),
                **({"by": e.created_by_name, "source": e.source} if admin else {}),
            }
            for e in events
        ],
    }
    if order.carrier == "PICKUP":
        from .config import pickup

        info = pickup()
        payload["pickup"] = {"address": info["address"], "hours": info["hours"], "notes": info["notes"]}
        if admin:
            payload["pickup"]["whatsappUrl"] = pickup_whatsapp_url(order)
    if admin:
        payload["shipment"] = shipment_admin_payload(shipment)
        payload["allowedEvents"] = sorted(allowed_events(order), key=list(DELIVERY_STATUS).index)
    return payload
