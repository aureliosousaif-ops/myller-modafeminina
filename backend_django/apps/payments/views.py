import hmac
import os
import uuid
from datetime import timedelta

from django.db import IntegrityError, transaction
from django.db.models import F, Q
from django.utils import timezone
from rest_framework.decorators import api_view, authentication_classes, permission_classes
from rest_framework.permissions import AllowAny
from rest_framework.response import Response

from apps.accounts.authentication import AdminSessionAuthentication
from apps.accounts.permissions import IsAdminAuthenticated
from apps.core.pagination import parse_page
from apps.core.security import is_trusted_origin
from apps.customers.auth import CustomerSessionAuthentication
from apps.inventory.models import Inventory, InventoryMovement
from apps.orders.models import Order

from . import flow
from . import provider_settings as ps
from .documents import document_type
from .errors import ProviderApiError, ProviderConfigError
from .flow import expire_payment_by_id
from .gateways import DEFAULT as DEFAULT_PROVIDER
from .gateways import GATEWAYS, Payer, get_gateway
from .mercadopago import verify_webhook_signature
from .models import Payment
from .stock import (  # noqa: F401 (reexportados: outros módulos importam daqui)
    StockConsumptionError,
    consume_reservation,
    release_reservation,
)

# Mesmo prazo para a reserva do estoque e para o PIX (mínimo aceito pelo Mercado Pago).
RESERVATION_MINUTES = 30
MAX_PAYMENTS_PER_ORDER = 10
PAYABLE_ORDER_STATUS = ("PENDING", "CONFIRMED")


def _error(code, message, status, **data):
    body = {"success": False, "error": {"code": code, "message": message}}
    if data:
        body["data"] = data
    return Response(body, status=status)


def _deny(request):
    if request.method in ("POST", "PUT", "PATCH", "DELETE") and not is_trusted_origin(request):
        return Response({"success": False, "error": {"code": "FORBIDDEN", "message": "Invalid request origin."}}, status=403)
    return None


def _perm(request, key):
    from apps.accounts.permissions import ROLE_PERMISSIONS
    role = getattr(getattr(request, 'user', None), 'role', None)
    return bool(role and role in ROLE_PERMISSIONS.get(key, []))


def _forbidden(key):
    return Response({"success": False, "error": {"code": "FORBIDDEN", "message": f"Permission denied: '{key}' requires appropriate role."}}, status=403)


def _mask_external(v):
    if not v:
        return None
    s = str(v)
    return f"{s[:4]}...{s[-4:]}" if len(s) > 8 else "****"


def order_for_customer(request, order_id, *related):
    """Pedido da cliente logada. Pedido de outra conta responde como inexistente.

    Pedidos sem conta (antigos) seguem acessíveis só por quem tem o id (UUID).
    """
    try:
        uuid.UUID(str(order_id))
    except ValueError:
        return None
    order = Order.objects.prefetch_related(*related).filter(id=order_id).first()
    if order and order.customer_id:
        customer = getattr(getattr(request, "user", None), "customer", None)
        if not customer or customer.id != order.customer_id:
            return None
    return order


def _provider_info(p):
    gw = get_gateway(p.provider)
    md = p.metadata if isinstance(p.metadata, dict) else {}
    return gw, md, (md.get(gw.meta_key) if gw else None) or {}


def _public_payment(p):
    gw, md, info = _provider_info(p)
    open_ = p.status == "PENDING"
    return {
        "id": str(p.id),
        "orderId": str(p.order_id),
        "orderCode": p.order.code,
        "provider": p.provider,
        "providerName": gw.name if gw else p.provider,
        "environment": md.get("environment"),
        "status": p.status,
        "amountCents": p.amount_cents,
        "expiresAt": p.expires_at.isoformat() if p.expires_at else None,
        "paidAt": p.paid_at.isoformat() if p.paid_at else None,
        # Encerrada a cobrança, o código some da tela para ninguém pagar um PIX vencido.
        "qrCode": info.get("qrCode") if open_ else None,
        "qrCodeBase64": info.get("qrCodeBase64") if open_ else None,
        "ticketUrl": info.get("ticketUrl") if open_ else None,
        "reservationMinutes": md.get("reservationMinutes") or RESERVATION_MINUTES,
    }


def _recalculate_amount(order, method):
    subtotal = 0
    for it in order.items.select_related('product').all():
        prod = it.product
        if not prod:
            return None, ("INVALID_PRODUCT", "Product unavailable.")
        unit = prod.price_pix_cents if method == 'PIX' else prod.price_normal_cents
        if unit is None:
            return None, ("PRICE_UNAVAILABLE", "Selected payment method unavailable for this cart.")
        subtotal += int(unit) * int(it.quantity)
    return subtotal - int(order.discount_cents or 0) + int(order.shipping_cents or 0), None


@api_view(["GET"])
@authentication_classes([AdminSessionAuthentication])
@permission_classes([IsAdminAuthenticated])
def admin_payments(request):
    if not _perm(request, 'payments:read'):
        return _forbidden('payments:read')
    qs = Payment.objects.select_related('order__customer').all().order_by('-created_at')
    status = request.query_params.get('status')
    method = request.query_params.get('method')
    provider = request.query_params.get('provider')
    q = (request.query_params.get('q') or '').strip()
    if status:
        qs = qs.filter(status=status)
    if method:
        qs = qs.filter(method=method)
    if provider:
        qs = qs.filter(provider=provider)
    if request.query_params.get('attention') == '1':
        qs = qs.filter(Q(metadata__providerCreateState__in=['uncertain', 'rejected']) | Q(metadata__closeState='uncertain')
                       | Q(metadata__review__isnull=False) | Q(metadata__lateApproval=True) | Q(metadata__hold=True))
    if q:
        qs = qs.filter(Q(external_id__icontains=q) | Q(order__code__icontains=q))
    page, page_size = parse_page(request, default_size=20, max_size=100)
    total = qs.count()
    items = []
    for p in qs[(page - 1) * page_size:page * page_size]:
        items.append({
            "id": str(p.id), "orderId": str(p.order_id), "provider": p.provider, "method": p.method,
            "status": p.status, "amountCents": p.amount_cents, "externalIdMasked": _mask_external(p.external_id),
            "generatedAt": p.generated_at.isoformat() if p.generated_at else None,
            "expiresAt": p.expires_at.isoformat() if p.expires_at else None,
            "paidAt": p.paid_at.isoformat() if p.paid_at else None,
            "createdAt": p.created_at.isoformat() if p.created_at else None,
            "updatedAt": p.updated_at.isoformat() if p.updated_at else None,
            "order": {"code": p.order.code, "paymentStatus": p.order.payment_status, "status": p.order.status, "totalCents": p.order.total_cents,
                      "customer": {"fullName": p.order.customer.full_name, "email": p.order.customer.email} if p.order.customer_id else None}
        })
    return Response({"success": True, "data": {"items": items, "pagination": {"page": page, "pageSize": page_size, "total": total, "totalPages": max(1, (total + page_size - 1) // page_size)}}})


@api_view(["GET"])
@authentication_classes([AdminSessionAuthentication])
@permission_classes([IsAdminAuthenticated])
def admin_payment_detail(request, payment_id):
    if not _perm(request, 'payments:read'):
        return _forbidden('payments:read')
    p = Payment.objects.select_related('order__customer').filter(id=payment_id).first()
    if not p:
        return Response({"success": False, "error": {"code": "NOT_FOUND", "message": "Payment not found."}}, status=404)
    gw, md, info = _provider_info(p)
    safe = {
        "providerStatus": info.get('status') or md.get('providerStatus') or md.get('mpStatus'), "providerStatusDetail": info.get('statusDetail'),
        "environment": md.get('environment'), "providerCreateState": md.get('providerCreateState'), "providerCreateError": md.get('providerCreateError'),
        "closeState": md.get('closeState'), "hold": bool(md.get('hold')), "review": md.get('review'), "lateApproval": md.get('lateApproval'),
        "reservationMinutes": md.get('reservationMinutes'),
    }
    events = [{"type": e.event_type, "source": e.source, "result": e.result, "detail": e.detail, "attempts": e.attempts, "createdAt": e.created_at.isoformat()}
              for e in p.events.order_by('-created_at')[:30]]
    return Response({"success": True, "data": {"payment": {
        "id": str(p.id), "orderId": str(p.order_id), "provider": p.provider, "method": p.method, "status": p.status,
        "amountCents": p.amount_cents, "externalIdMasked": _mask_external(p.external_id),
        "generatedAt": p.generated_at.isoformat() if p.generated_at else None,
        "expiresAt": p.expires_at.isoformat() if p.expires_at else None,
        "paidAt": p.paid_at.isoformat() if p.paid_at else None,
        "createdAt": p.created_at.isoformat() if p.created_at else None,
        "updatedAt": p.updated_at.isoformat() if p.updated_at else None,
        "order": {"id": str(p.order.id), "code": p.order.code, "status": p.order.status, "paymentStatus": p.order.payment_status, "totalCents": p.order.total_cents,
                  "customer": {"fullName": p.order.customer.full_name, "email": p.order.customer.email, "phone": p.order.customer.phone} if p.order.customer_id else None},
        "providerName": gw.name if gw else p.provider, "externalId": p.external_id, "events": events, "metadata": safe,
    }}})


@api_view(["POST"])
@authentication_classes([AdminSessionAuthentication])
@permission_classes([IsAdminAuthenticated])
def admin_payment_sync(request, payment_id):
    """Consulta o provedor agora e aplica o que ele responder. Não existe confirmação manual."""
    denied = _deny(request)
    if denied:
        return denied
    if not _perm(request, "orders:update"):
        return _forbidden("orders:update")
    p = Payment.objects.filter(id=payment_id).first()
    if not p:
        return _error("NOT_FOUND", "Pagamento não encontrado.", 404)
    try:
        outcome = flow.sync_payment(p, force=True)
    except (ProviderApiError, ProviderConfigError) as exc:
        flow.log_event(p, "consulta", "falha", flow.error_text(exc), source="consulta")
        return _error("PAYMENT_PROVIDER_ERROR", f"Não foi possível consultar o provedor: {flow.error_text(exc)}.", 502)
    if outcome is None:
        return _error("SYNC_UNAVAILABLE", "Esta cobrança não pode ser consultada: não tem ID no provedor ou é de outro ambiente.", 409)
    p.refresh_from_db()
    return Response({"success": True, "data": {"status": p.status, "result": flow.describe(outcome)}})


# ------------------------------------------------------------------ checkout

def _payer(order, data):
    customer = order.customer
    name = ((customer.full_name if customer else "") or order.shipping_recipient_name or "").strip()
    email = ((customer.email if customer else "") or str(data.get("payerEmail") or "")).strip()
    return Payer(name=name, email=email, document=str(data.get("payerDocument") or ""))


def _reserve(order, provider, idempotency_key, amount_cents, environment):
    """Reserva o estoque e grava a tentativa. Chamar dentro de uma transação, com o pedido bloqueado."""
    now = timezone.now()
    for it in order.items.all():
        if not it.variant_id:
            return None, _error("INVALID_VARIANT", "Missing variant.", 400)
        updated = Inventory.objects.filter(
            variant_id=it.variant_id, quantity_on_hand__gte=F("quantity_reserved") + it.quantity,
        ).update(quantity_reserved=F("quantity_reserved") + it.quantity, updated_at=now)
        if updated != 1:
            return None, _error("OUT_OF_STOCK", "Uma das peças acabou de esgotar.", 409)
        InventoryMovement.objects.create(
            variant_id=it.variant_id, order=order, payment=None, type="RESERVE", quantity=it.quantity,
            reason="Payment attempt reservation", created_by_admin_user=None,
            idempotency_key=f"reserve:{order.id}:{idempotency_key}:{it.variant_id}", created_at=now,
        )
    payment = Payment.objects.create(
        order=order, provider=provider, method="PIX", status="PENDING", amount_cents=amount_cents,
        external_id=None, idempotency_key=idempotency_key, generated_at=now,
        expires_at=now + timedelta(minutes=RESERVATION_MINUTES), paid_at=None,
        metadata={"reservationMinutes": RESERVATION_MINUTES, "environment": environment,
                  "providerCreateState": "creating", "creatingAt": now.timestamp(), "createAttempts": 1},
        created_at=now, updated_at=now,
    )
    Order.objects.filter(id=order.id).update(payment_method="PIX", payment_status="PENDING", updated_at=now)
    return payment, None


def _claim_retry(payment_id):
    """Só uma requisição por vez fala com o provedor para a mesma tentativa."""
    with transaction.atomic():
        p = Payment.objects.select_for_update().filter(id=payment_id).first()
        md = dict(p.metadata or {})
        if p.status != "PENDING" or (md.get("providerCreateState") == "creating" and not flow.claim_expired(md)):
            return None
        md.update({"providerCreateState": "creating", "creatingAt": timezone.now().timestamp(),
                   "createAttempts": int(md.get("createAttempts") or 1) + 1})
        p.metadata = md
        p.updated_at = timezone.now()
        p.save(update_fields=["metadata", "updated_at"])
        return p


def _set_metadata(payment_id, **changes):
    with transaction.atomic():
        p = Payment.objects.select_for_update().filter(id=payment_id).first()
        p.metadata = {**(p.metadata or {}), **changes}
        p.updated_at = timezone.now()
        p.save(update_fields=["metadata", "updated_at"])


def _has_qr(p):
    return bool(p.external_id and _provider_info(p)[2].get("qrCode"))


@api_view(["POST"])
@authentication_classes([CustomerSessionAuthentication])
@permission_classes([AllowAny])
def create_payment(request, order_id):
    denied = _deny(request)
    if denied:
        return denied
    data = request.data if isinstance(request.data, dict) else {}
    method = data.get("method")
    idempotency_key = str(data.get("idempotencyKey") or "").strip()
    if method == "CARD":
        # Cartão desabilitado para novas compras; histórico CARD é preservado no banco.
        return _error("PAYMENT_METHOD_NOT_ALLOWED", "Novas compras aceitam somente PIX.", 400)
    if method != "PIX" or not 8 <= len(idempotency_key) <= 100:
        return _error("INVALID_INPUT", "Dados de pagamento inválidos.", 400)
    gw = get_gateway(data.get("provider") or DEFAULT_PROVIDER)
    if gw is None:
        return _error("INVALID_PROVIDER", "Opção de pagamento inválida.", 400)

    order = order_for_customer(request, order_id, "items__product", "items__variant")
    if not order:
        return _error("NOT_FOUND", "Pedido não encontrado.", 404)
    payment = Payment.objects.select_related("order").filter(idempotency_key=idempotency_key).first()
    if payment and (payment.order_id != order.id or payment.method != method or payment.provider != gw.code):
        return _error("IDEMPOTENCY_CONFLICT", "Esta tentativa já foi usada em outro pagamento.", 409)
    if payment and (payment.status != "PENDING" or _has_qr(payment)):
        return Response({"success": True, "data": {"payment": _public_payment(payment), "idempotent": True}}, status=200)

    if order.status == "AWAITING_SHIPPING" or order.total_cents is None or order.shipping_cents is None:
        return _error("SHIPPING_REQUIRED", "O frete precisa ser definido antes do pagamento.", 409)
    if order.payment_status == "PAID":
        return _error("ALREADY_PAID", "Este pedido já foi pago.", 409)
    if order.status not in PAYABLE_ORDER_STATUS:
        return _error("ORDER_NOT_PAYABLE", "Este pedido não aceita mais pagamento.", 409)
    if order.payment_method and order.payment_method != method:
        return _error("PAYMENT_METHOD_MISMATCH", "Este pedido foi criado para outra forma de pagamento. Refaça o pedido.", 409)
    if not ps.is_enabled(gw.slug):
        return _error("PAYMENT_PROVIDER_DISABLED", f"O PIX pelo {gw.name} não está disponível agora. Escolha outra opção.", 409)

    payer = _payer(order, data)
    if payer.document and not document_type(payer.document):
        return _error("INVALID_DOCUMENT", "CPF ou CNPJ inválido. Confira os números.", 400)
    if gw.requires_document and not payer.document:
        return _error("DOCUMENT_REQUIRED", f"O {gw.name} exige o CPF ou CNPJ de quem vai pagar.", 400)
    if not payer.email:
        return _error("EMAIL_REQUIRED", "Informe um e-mail para gerar o PIX.", 400)

    amount_cents, amount_err = _recalculate_amount(order, method)
    if amount_err:
        return _error(amount_err[0], amount_err[1], 400)
    if amount_cents != order.total_cents:
        return _error("TOTAL_MISMATCH", "O total do pedido mudou. Atualize a página e refaça o pedido.", 409)

    # Só uma cobrança ativa por pedido.
    active = order.payments.select_related("order").filter(status="PENDING").order_by("-created_at").first()
    if active and active.expires_at <= timezone.now():
        expire_payment_by_id(active.id)
        order.refresh_from_db()
        if order.payment_status == "PAID":
            return _error("ALREADY_PAID", "Este pedido já foi pago.", 409)
        if payment and payment.id == active.id:
            payment.refresh_from_db()
            return Response({"success": True, "data": {"payment": _public_payment(payment), "idempotent": True}}, status=200)
        active = None
    if active and active.provider == gw.code:
        if _has_qr(active):
            return Response({"success": True, "data": {"payment": _public_payment(active), "reused": True}}, status=200)
        payment = active  # tentativa interrompida: retoma a mesma cobrança
    elif active:
        other = get_gateway(active.provider)
        if data.get("switchProvider") is not True:
            return _error("ACTIVE_PAYMENT", f"Já existe um PIX em aberto pelo {other.name if other else active.provider}. Confirme a troca para cancelá-lo.",
                          409, activeProvider=active.provider)
        state = flow.shut_at_provider(active)
        if state == "paid":
            return _error("ALREADY_PAID", "O PIX anterior já foi pago. Não é preciso pagar de novo.", 409, paymentId=str(active.id))
        if state != "closed":
            return _error("SWITCH_UNAVAILABLE", "Não foi possível cancelar o PIX anterior agora. Para evitar pagamento em dobro, "
                                                "use o código já gerado ou tente a troca em instantes.", 409)
        flow.close_locally(active.id, "CANCELED", "provider_switch", canceledBy="provider_switch")
        flow.log_event(active, "troca de provedor", "cancelado", f"Cliente escolheu {gw.name}")

    if payment is None:
        try:
            environment = gw.check_config()
        except ProviderConfigError:
            return _error("PAYMENT_PROVIDER_UNAVAILABLE", f"O PIX pelo {gw.name} está indisponível no momento.", 503)
        if order.payments.count() >= MAX_PAYMENTS_PER_ORDER:
            return _error("TOO_MANY_ATTEMPTS", "Muitas tentativas de pagamento neste pedido. Fale com a loja.", 429)
        in_progress = _error("PAYMENT_IN_PROGRESS", "Já existe um pagamento em andamento para este pedido. Aguarde alguns segundos.", 409)
        try:
            with transaction.atomic():
                locked = Order.objects.select_for_update().get(id=order.id)
                if (locked.payment_status == "PAID" or locked.status not in PAYABLE_ORDER_STATUS
                        or Payment.objects.filter(order_id=order.id, status__in=["PENDING", "PAID"]).exists()):
                    return in_progress
                payment, failure = _reserve(order, gw.code, idempotency_key, amount_cents, environment)
                if failure:
                    transaction.set_rollback(True)
                    return failure
        except IntegrityError:
            # Corrida na mesma idempotencyKey (MySQL: "Duplicate entry"; SQLite: "UNIQUE constraint").
            return in_progress
    else:
        payment = _claim_retry(payment.id)
        if payment is None:
            return _error("PAYMENT_IN_PROGRESS", "O PIX ainda está sendo gerado. Aguarde alguns segundos.", 409)

    return _charge_at_provider(gw, payment, order, payer)


def _charge_at_provider(gw, payment, order, payer):
    def on_created(external_id):
        # Gravado assim que a cobrança existe: se algo falhar depois, o webhook ainda a encontra.
        payment.external_id = external_id or None
        Payment.objects.filter(id=payment.id).update(external_id=payment.external_id, updated_at=timezone.now())

    try:
        if (payment.metadata or {}).get("environment") != gw.check_config():
            raise ProviderConfigError("O ambiente mudou desde a criação desta cobrança.")
        charge = gw.create(payment, order, payer, on_created)
    except ProviderConfigError as exc:
        flow.close_locally(payment.id, "FAILED", "provider_config", providerCreateState="rejected", providerCreateError="config")
        flow.log_event(payment, "criação", "falha", flow.error_text(exc))
        return _error("PAYMENT_PROVIDER_UNAVAILABLE", f"O PIX pelo {gw.name} está indisponível no momento.", 503)
    except Exception as exc:
        flow.log_event(payment, "criação", "falha", flow.error_text(exc))
        refused = isinstance(exc, ProviderApiError) and exc.definitive
        if refused and (exc.code == "environment_mismatch" or not payment.external_id):
            # Recusa definitiva: não há cobrança a pagar no provedor. Devolve o estoque.
            flow.close_locally(payment.id, "FAILED", "provider_rejected", providerCreateState="rejected",
                               providerCreateError=exc.code or f"http_{exc.http_status}")
            return _error("PAYMENT_PROVIDER_REJECTED", f"O {gw.name} recusou a criação do PIX. Confira seus dados ou escolha outra opção.", 502)
        # Timeout/5xx/429: não dá para saber se a cobrança existe. Mantém a reserva para retomar a mesma.
        _set_metadata(payment.id, providerCreateState="uncertain", providerCreateError=flow.error_text(exc))
        return _error("PAYMENT_PROVIDER_ERROR", f"O {gw.name} não respondeu. Tente de novo: a mesma cobrança será retomada.", 502,
                      paymentId=str(payment.id), idempotencyKey=payment.idempotency_key)

    with transaction.atomic():
        p = Payment.objects.select_for_update().get(id=payment.id)
        still_open = p.status == "PENDING"
        md = dict(p.metadata or {})
        md.update({"providerCreateState": "created", gw.meta_key: {
            "status": charge.raw_status, "statusDetail": charge.detail or None, "qrCode": charge.qr_code,
            "qrCodeBase64": charge.qr_code_base64, "ticketUrl": charge.ticket_url,
        }})
        md.pop("creatingAt", None)
        md.pop("providerCreateError", None)
        p.metadata = md
        p.updated_at = timezone.now()
        p.save(update_fields=["metadata", "updated_at"])
    flow.log_event(p, "criação", "cobrança criada")
    if not still_open and p.status != "PAID":
        # Pedido cancelado ou prazo vencido enquanto o provedor respondia.
        if flow.shut_at_provider(p) == "uncertain":
            _set_metadata(p.id, closeState="uncertain")
        return _error("PAYMENT_CLOSED", "Este pagamento foi encerrado. Gere um novo PIX.", 409)
    if charge.status != "PENDING":
        flow.apply_charge(p.id, charge, creating=True)
    p = Payment.objects.select_related("order").get(id=p.id)
    return Response({"success": True, "data": {"payment": _public_payment(p)}}, status=201)


@api_view(["GET"])
@authentication_classes([CustomerSessionAuthentication])
@permission_classes([AllowAny])
def payment_status(request, payment_id):
    try:
        p = Payment.objects.select_related("order").filter(id=uuid.UUID(str(payment_id))).first()
    except ValueError:
        p = None
    if not p or not order_for_customer(request, p.order_id):
        return _error("NOT_FOUND", "Payment not found.", 404)
    if p.status == "PENDING":
        if p.expires_at and p.expires_at < timezone.now():
            expire_payment_by_id(p.id)
        else:
            try:
                flow.sync_payment(p)
            except Exception as exc:
                # A tela continua com o último estado conhecido; a próxima consulta tenta de novo.
                flow.logger.warning("Consulta do pagamento %s falhou: %s", p.id, flow.error_text(exc))
        p = Payment.objects.select_related("order").get(id=p.id)
    return Response({"success": True, "data": {"payment": _public_payment(p)}})


# ------------------------------------------------------------------ webhooks

def _find_local(gw, external_id, charge):
    local = Payment.objects.filter(provider=gw.code, external_id=external_id).first()
    if local or not charge.payment_ref:
        return local
    # A notificação pode chegar antes de o id do provedor ser gravado aqui.
    try:
        ref = uuid.UUID(charge.payment_ref)
    except ValueError:
        return None
    if Payment.objects.filter(id=ref, provider=gw.code, external_id__isnull=True).update(external_id=external_id):
        return Payment.objects.get(id=ref)
    return None


def _handle_webhook(gw, external_id, event):
    """Comum aos dois provedores: a notificação só diz *o que* consultar; o estado vem da API."""
    try:
        charge = gw.get(external_id)
        local = _find_local(gw, external_id, charge)
        outcome = flow.apply_charge(local.id, charge) if local else {"ignored": True}
    except Exception as exc:
        type(event).objects.filter(id=event.id).update(result="falha", detail=flow.error_text(exc))
        flow.logger.warning("Webhook %s não processado: %s", gw.name, flow.error_text(exc))
        # 500: o provedor reenvia depois.
        return _error("WEBHOOK_ERROR", "Webhook processing failed.", 500)
    flow.close_webhook_event(event, local, outcome)
    return Response({"success": True, "data": outcome}, status=200)


@api_view(["POST"])
@authentication_classes([])
@permission_classes([AllowAny])
def mercadopago_webhook(request):
    body = request.data if isinstance(request.data, dict) else {}
    body_data = body.get("data") if isinstance(body.get("data"), dict) else {}
    data_id = str(request.query_params.get("data.id") or body_data.get("id") or "")
    request_id = request.headers.get("x-request-id")
    valid = verify_webhook_signature(
        x_signature=request.headers.get("x-signature"), x_request_id=request_id, data_id=data_id or None,
        secret=ps.get_effective_config().webhook_secret,
    )
    if not valid:
        return _error("INVALID_SIGNATURE", "Invalid webhook signature.", 401)

    # Só notificações de pagamento interessam; outros tópicos (ex.: merchant_order) são
    # confirmados sem processamento para o Mercado Pago não reenviar indefinidamente.
    topic = str(request.query_params.get("type") or request.query_params.get("topic") or body.get("type") or body.get("topic") or "payment")
    if topic != "payment":
        return Response({"success": True, "data": {"ignored": True, "topic": topic[:40]}}, status=200)

    gw = GATEWAYS["MERCADOPAGO"]
    event, _done = flow.open_webhook_event(gw.code, f"{body.get('id') or request_id}:{data_id}", str(body.get("action") or topic), data_id)
    # Mesmo repetida, a consulta é refeita: aplicar o mesmo estado duas vezes não tem efeito.
    return _handle_webhook(gw, data_id, event)


@api_view(["POST"])
@authentication_classes([])
@permission_classes([AllowAny])
def asaas_webhook(request):
    secret = ps.get_effective_config(ps.ASAAS).webhook_secret
    provided = request.headers.get("asaas-access-token") or ""
    if not secret or not hmac.compare_digest(provided.encode(), secret.encode()):
        return _error("INVALID_TOKEN", "Invalid webhook token.", 401)
    body = request.data if isinstance(request.data, dict) else {}
    event_type = str(body.get("event") or "")
    data = body.get("payment") if isinstance(body.get("payment"), dict) else {}
    external_id = str(data.get("id") or "")
    if not event_type.startswith("PAYMENT_") or not external_id or not body.get("id"):
        return Response({"success": True, "data": {"ignored": True}}, status=200)

    gw = GATEWAYS["ASAAS"]
    event, done = flow.open_webhook_event(gw.code, str(body["id"]), event_type, external_id)
    if done:
        return Response({"success": True, "data": {"duplicate": True}}, status=200)
    return _handle_webhook(gw, external_id, event)


@api_view(["POST"])
@authentication_classes([])
@permission_classes([AllowAny])
def internal_expire(request):
    """Rotina periódica: vence cobranças, confere no provedor e retoma cancelamentos pendentes."""
    cron_secret = os.environ.get("CRON_SECRET")
    provided = request.headers.get("x-cron-secret") or ""
    if not cron_secret:
        return _error("SERVICE_UNAVAILABLE", "CRON_SECRET not configured.", 503)
    if not hmac.compare_digest(provided.encode(), cron_secret.encode()):
        return _error("UNAUTHORIZED", "Unauthorized.", 401)
    due = Payment.objects.filter(status="PENDING", expires_at__lt=timezone.now()).order_by("expires_at").values_list("id", flat=True)
    processed = sum(1 for pid in list(due[:50]) if expire_payment_by_id(pid))
    return Response({"success": True, "data": {"processed": processed, "closed": flow.retry_uncertain_closures()}})
