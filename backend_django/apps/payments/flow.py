"""Regras do pagamento PIX, iguais para todos os provedores.

Único lugar que muda o estado de um pagamento e do pedido. A informação sempre vem de uma
consulta à API do provedor (``Charge``), nunca do navegador nem do corpo do webhook.

Ordem dos bloqueios no banco: pedido, pagamento, estoque.
"""
import logging
import uuid
from datetime import timedelta

from django.core.cache import cache
from django.db import IntegrityError, transaction
from django.db.models import F
from django.utils import timezone

from apps.orders.models import Order

from .errors import ProviderConfigError
from .gateways import Charge, get_gateway
from .models import Payment, PaymentEvent
from .stock import consume_or_flag, release_reservation, stock_was_consumed

logger = logging.getLogger("myller.payments")

SYNC_INTERVAL_SECONDS = 20
CREATE_CLAIM_SECONDS = 60


# ------------------------------------------------------------------ histórico

def log_event(payment, event_type, result="", detail="", *, source="sistema", provider=None, event_id=None, external_id=""):
    """Registra um evento sem nunca derrubar o pagamento por causa do histórico."""
    now = timezone.now()
    try:
        with transaction.atomic():
            return PaymentEvent.objects.create(
                provider=provider or payment.provider, event_id=event_id or f"{source}:{uuid.uuid4()}",
                event_type=event_type[:64], source=source, payment=payment,
                external_id=(external_id or (payment.external_id if payment else "") or "")[:64],
                result=result[:40], detail=detail[:200], created_at=now, processed_at=now,
            )
    except Exception:
        logger.exception("Falha ao registrar evento de pagamento")
        return None


def open_webhook_event(provider, event_id, event_type, external_id):
    """(evento, já_processado). A mesma notificação reenviada reaproveita a linha."""
    defaults = {"event_type": event_type[:64], "source": "webhook", "external_id": external_id[:64], "created_at": timezone.now()}
    try:
        with transaction.atomic():
            event, created = PaymentEvent.objects.get_or_create(provider=provider, event_id=event_id[:160], defaults=defaults)
    except IntegrityError:
        event, created = PaymentEvent.objects.get(provider=provider, event_id=event_id[:160]), False
    if not created:
        PaymentEvent.objects.filter(id=event.id).update(attempts=F("attempts") + 1)
    return event, (not created and event.processed_at is not None)


def close_webhook_event(event, payment, outcome):
    PaymentEvent.objects.filter(id=event.id).update(
        payment=payment, result=describe(outcome)[:40], detail="", processed_at=timezone.now(),
    )


def describe(outcome: dict) -> str:
    for key, label in (("ignored", "ignorado"), ("idempotent", "sem mudança"), ("duplicatePayment", "pagamento em dobro"),
                       ("refunded", "estorno"), ("lateApproval", "pago fora do prazo"), ("review", "revisão manual"), ("hold", "pago, aguardando liberação")):
        if outcome.get(key):
            return label
    return outcome.get("status", "processado")


# ------------------------------------------------------------------ estado

def _lock(payment_id):
    order_id = Payment.objects.filter(id=payment_id).values_list("order_id", flat=True).first()
    if order_id is None:
        return None, None
    order = Order.objects.select_for_update().filter(id=order_id).first()
    return order, Payment.objects.select_for_update().filter(id=payment_id).first()


def _save(p, **fields):
    fields["updated_at"] = timezone.now()
    for k, v in fields.items():
        setattr(p, k, v)
    p.save(update_fields=list(fields))


def _order(order_id, **fields):
    Order.objects.filter(id=order_id).update(updated_at=timezone.now(), **fields)


def _others(p, *statuses):
    return Payment.objects.filter(order_id=p.order_id, status__in=statuses).exclude(id=p.id).exists()


def _close_unpaid(p, status, md, reason):
    """PENDING -> encerrado sem pagamento. Devolve o estoque e ajusta o pedido, se nada mais estiver em jogo."""
    try:
        release_reservation(p.order_id, p.id, f"release:{p.id}:{reason}")
    except RuntimeError as exc:
        # Estoque divergente não pode prender a cobrança em aberto: fica sinalizado para conferência.
        md["review"] = md.get("review") or "stock_release_failed"
        logger.error("Reserva do pagamento %s não liberada: %s", p.id, exc)
    _save(p, status=status, metadata=md)
    if not _others(p, "PENDING", "PAID"):
        _order(p.order_id, payment_status=status)


def close_locally(payment_id, status, reason, **extra) -> bool:
    with transaction.atomic():
        _o, p = _lock(payment_id)
        if not p or p.status != "PENDING":
            return False
        md = {**(p.metadata or {}), **extra}
        _close_unpaid(p, status, md, reason)
    return True


def apply_charge(payment_id, charge: Charge, *, creating=False) -> dict:
    """Aplica ao pagamento o estado consultado no provedor. Repetir não tem efeito."""
    with transaction.atomic():
        order, p = _lock(payment_id)
        if not p:
            return {"ignored": True}
        outcome = _apply(order, p, charge, creating)
    outcome.setdefault("status", charge.status)
    return outcome


def _apply(order, p, charge, creating):
    gw = get_gateway(p.provider)
    md = dict(p.metadata or {})
    environment = md.get("environment")
    info = dict(md.get(gw.meta_key) or {})
    info.update({"status": charge.raw_status, "statusDetail": charge.detail or None})
    md[gw.meta_key] = info
    md["providerStatus"] = charge.raw_status
    paid = charge.status == "PAID"

    # 1) Cobrança de teste nunca aprova um pedido de Produção.
    if environment == "production" and charge.live is False:
        if p.status == "PENDING":
            md["review"] = "environment_mismatch"
            _save(p, metadata=md)
        return {"review": True, "ignored": True}

    # 2) A cobrança precisa ser deste pedido (Asaas: deste pagamento).
    expected = {str(p.order_id), str(p.id)}
    if charge.reference and charge.reference not in expected or (charge.payment_ref and charge.payment_ref != str(p.id)):
        if p.status != "PENDING":
            return {"review": True, "idempotent": True}
        md["review"] = "external_reference_mismatch"
        _close_unpaid(p, "FAILED", md, "ref_mismatch")
        _order(p.order_id, status="PAYMENT_REVIEW")
        return {"review": True}

    # 3) Valor e moeda precisam bater com o que foi cobrado.
    unknown_amount = charge.amount_cents is None and creating
    if not unknown_amount and charge.status != "REFUNDED" and (charge.amount_cents != p.amount_cents or charge.currency != "BRL"):
        if md.get("review") == "amount_or_currency_mismatch" and p.status == charge.status:
            return {"review": True, "idempotent": True}
        md.update({"review": "amount_or_currency_mismatch", "providerAmountCents": charge.amount_cents, "providerCurrency": charge.currency})
        if paid:
            _save(p, status="PAID", paid_at=p.paid_at or timezone.now(), metadata=md)
            _order(p.order_id, payment_status="PAID", status="PAYMENT_REVIEW",
                   admin_note="Pagamento aprovado no provedor com divergência de valor/moeda; revisão manual necessária.")
        else:
            _save(p, metadata=md)
            if order.status in ("PENDING", "CONFIRMED"):
                _order(p.order_id, status="PAYMENT_REVIEW")
        return {"review": True}

    if p.status == charge.status:
        if paid and md.get("hold") and not charge.hold:
            # O provedor liberou o dinheiro que estava bloqueado.
            md.pop("hold")
            _save(p, metadata=md)
            if order.status == "PAYMENT_REVIEW" and not md.get("review") and not md.get("lateApproval"):
                _order(p.order_id, status="PAID", admin_note=f"{gw.name}: valor do PIX liberado.")
            return {"released": True}
        if (p.metadata or {}) != md:
            _save(p, metadata=md)
        return {"idempotent": True}

    if paid:
        return _approve(order, p, charge, md, gw)

    if p.status == "PAID":
        if charge.status == "REFUNDED":
            return _refund(order, p, charge, md, gw)
        return {"ignored": True}  # nunca "despaga" um pedido por uma notificação atrasada

    if p.status != "PENDING":
        return {"ignored": True, "expired": p.status == "EXPIRED"}

    if charge.payable:
        md["closeState"] = "uncertain"  # vencida, mas o QR ainda aceita pagamento: encerrar na próxima rotina
    _close_unpaid(p, charge.status, md, charge.status.lower())
    return {}


def _approve(order, p, charge, md, gw):
    approved_at = charge.approved_at or timezone.now()
    if _others(p, "PAID"):
        was_pending = p.status == "PENDING"
        md["review"] = "duplicate_payment"
        _save(p, status="PAID", paid_at=approved_at, metadata=md)
        if was_pending:
            release_reservation(p.order_id, p.id, f"release:{p.id}:duplicate")
        note = f"Atenção: este pedido foi pago duas vezes. Devolver o PIX em dobro no {gw.name} (ID {p.external_id})."
        if order.status in ("SHIPPED", "DELIVERED"):
            _order(p.order_id, admin_note=note)
        else:
            _order(p.order_id, status="PAYMENT_REVIEW", admin_note=note)
        return {"review": True, "duplicatePayment": True}

    # Enquanto está PENDING a reserva ainda existe; depois disso as peças já voltaram à venda.
    if p.status != "PENDING" or order.status == "CANCELED":
        md["lateApproval"] = True
        md["approvedAt"] = approved_at.isoformat()
        _save(p, status="PAID", paid_at=approved_at, metadata=md)
        note = ("Pagamento recebido em um pedido cancelado; devolver o PIX ou reabrir a venda." if order.status == "CANCELED"
                else "Pagamento aprovado após expiração da reserva interna; revisão manual necessária.")
        _order(p.order_id, payment_status="PAID", status="PAYMENT_REVIEW", admin_note=note)
        return {"review": True, "lateApproval": True}

    if charge.hold:
        md["hold"] = True
    _save(p, status="PAID", paid_at=approved_at, metadata=md)
    if charge.hold:
        why = "baixa manual em dinheiro no Asaas" if charge.raw_status == "RECEIVED_IN_CASH" else "valor ainda bloqueado pelo provedor"
        _order(p.order_id, payment_status="PAID", status="PAYMENT_REVIEW", admin_note=f"PIX confirmado pelo {gw.name}, mas com {why}. Não enviar até liberar.")
    else:
        _order(p.order_id, payment_status="PAID", status="PAID")
    consume_or_flag(p.order_id, p.id)
    return {"hold": True} if charge.hold else {}


def _refund(order, p, charge, md, gw):
    """Estorno/contestação de um PIX já pago: o estoque só volta sozinho se nunca saiu."""
    md["refundedAt"] = timezone.now().isoformat()
    _save(p, status="REFUNDED", metadata=md)
    if _others(p, "PAID"):
        _order(p.order_id, admin_note=f"PIX em dobro devolvido no {gw.name}. O outro pagamento continua valendo.")
        return {"refunded": True}
    if stock_was_consumed(p.id):
        stock_note = "estoque já baixado na venda; registrar entrada manual se a peça voltar"
    elif order.status in ("SHIPPED", "DELIVERED"):
        stock_note = "estoque não alterado (pedido já enviado)"
    else:
        try:
            release_reservation(p.order_id, p.id, f"release:{p.id}:refunded")
            stock_note = "reserva de estoque liberada"
        except RuntimeError:
            stock_note = "falha ao liberar a reserva; conferir estoque"
    _order(p.order_id, payment_status="REFUNDED", status="PAYMENT_REVIEW",
           admin_note=f"Pagamento estornado no {gw.name} ({charge.raw_status}); {stock_note}. Revisão manual necessária.")
    return {"review": True, "refunded": True}


# ------------------------------------------------------------------ provedor

def _same_environment(p, gw) -> bool:
    saved = (p.metadata or {}).get("environment")
    return saved is None or saved == gw.check_config()


def shut_at_provider(p) -> str:
    """Garante que a cobrança não possa mais ser paga.

    "closed": encerrada no provedor (ou nunca entregue à cliente). "paid": já estava paga e foi
    registrada. "uncertain": não deu para confirmar; quem chama não deve criar outra cobrança.
    Não encerra o pagamento local: quem chama decide o status final.
    """
    gw = get_gateway(p.provider)
    md = p.metadata or {}
    if gw is None:
        return "uncertain"
    try:
        if not _same_environment(p, gw):
            # A credencial atual não enxerga a cobrança antiga. As de teste não movimentam dinheiro.
            return "closed" if md.get("environment") == "sandbox" else "uncertain"
        external_id = p.external_id
        if not external_id:
            if md.get("providerCreateState") == "creating" and not claim_expired(md):
                return "uncertain"
            found = gw.find(p)
            if found is None:
                return "closed"  # sem QR Code entregue, não há o que pagar
            external_id = found.external_id
        charge = gw.get(external_id)
        if charge.payable:
            try:
                gw.cancel(external_id)
            except Exception:
                # Pode ter sido paga entre a consulta e o cancelamento: confere de novo.
                charge = gw.get(external_id)
                if charge.payable:
                    raise
            else:
                return "closed"
        if charge.status in ("PAID", "REFUNDED"):
            apply_charge(p.id, charge)
            return "paid"
        return "closed"
    except Exception as exc:
        log_event(p, "cancelamento", "falha", error_text(exc))
        return "uncertain"


def claim_expired(md) -> bool:
    try:
        return timezone.now().timestamp() - float(md.get("creatingAt") or 0) > CREATE_CLAIM_SECONDS
    except (TypeError, ValueError):
        return True


def error_text(exc) -> str:
    """Resumo seguro de uma falha: tipo, HTTP e código. Nunca o corpo da resposta."""
    status, code = getattr(exc, "http_status", None), getattr(exc, "code", "")
    if isinstance(exc, ProviderConfigError):
        return str(exc)[:200]
    if status or code:
        return f"HTTP {status or '—'} {code}".strip()
    return type(exc).__name__


def expire_payment_by_id(payment_id) -> bool:
    """Vence um PIX: encerra no provedor, devolve o estoque e marca EXPIRED."""
    p = Payment.objects.filter(id=payment_id).first()
    if not p or p.status != "PENDING" or p.expires_at >= timezone.now():
        return False
    state = shut_at_provider(p) if (p.external_id or p.provider == "ASAAS") else "closed"
    if state == "paid":
        return False
    extra = {"closeState": "uncertain"} if state == "uncertain" else {}
    return close_locally(payment_id, "EXPIRED", "expired", **extra)


def retry_uncertain_closures(limit=20) -> int:
    """Tenta de novo encerrar no provedor cobranças vencidas quando ele estava fora do ar."""
    since = timezone.now() - timedelta(days=2)
    done = 0
    rows = Payment.objects.filter(status__in=["EXPIRED", "CANCELED"], metadata__closeState="uncertain", updated_at__gte=since)
    for p in rows.order_by("updated_at")[:limit]:
        if shut_at_provider(p) == "uncertain":
            continue
        with transaction.atomic():
            _o, locked = _lock(p.id)
            md = dict(locked.metadata or {})
            md.pop("closeState", None)
            locked.metadata = md
            locked.save(update_fields=["metadata"])
        done += 1
    return done


def sync_payment(p, *, force=False) -> dict | None:
    """Consulta o provedor. Cobre webhook atrasado, perdido ou ainda não cadastrado."""
    gw = get_gateway(p.provider)
    if not gw or not p.external_id:
        return None
    if not force and not cache.add(f"pay-sync:{p.id}", 1, timeout=SYNC_INTERVAL_SECONDS):
        return None
    if not _same_environment(p, gw):
        return None
    outcome = apply_charge(p.id, gw.get(p.external_id))
    if not outcome.get("idempotent"):
        log_event(p, "consulta", describe(outcome), source="consulta")
    return outcome
