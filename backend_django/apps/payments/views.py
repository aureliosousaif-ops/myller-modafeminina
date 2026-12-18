import json
import os
import hmac
from apps.core.pagination import parse_page
from datetime import timedelta

from django.utils import timezone
from django.db import IntegrityError, transaction
from django.db.models import Q, F
from rest_framework.decorators import api_view, authentication_classes, permission_classes
from rest_framework.permissions import AllowAny
from rest_framework.response import Response

from apps.accounts.authentication import AdminSessionAuthentication
from apps.accounts.permissions import IsAdminAuthenticated
from apps.core.security import is_trusted_origin
from apps.orders.models import Order
from apps.inventory.models import Inventory, InventoryMovement
from .models import Payment
from .mercadopago import (
    create_payment as mp_create_payment,
    get_payment as mp_get_payment,
    map_mp_status,
    is_final_failure,
    verify_webhook_signature,
    MercadoPagoConfigError,
    MercadoPagoApiError,
)

RESERVATION_MINUTES = 10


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


def _public_payment(p):
    md = p.metadata or {}
    mp = md.get('mp') if isinstance(md, dict) else {}
    return {
        "id": str(p.id),
        "orderId": str(p.order_id),
        "orderCode": getattr(getattr(p, 'order', None), 'code', None),
        "status": p.status,
        "amountCents": p.amount_cents,
        "expiresAt": p.expires_at.isoformat() if p.expires_at else None,
        "paidAt": p.paid_at.isoformat() if p.paid_at else None,
        "qrCode": (mp or {}).get('qrCode'),
        "qrCodeBase64": (mp or {}).get('qrCodeBase64'),
        "ticketUrl": (mp or {}).get('ticketUrl'),
        "reservationMinutes": (md.get('reservationMinutes') if isinstance(md, dict) else None) or RESERVATION_MINUTES,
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


def _consume_or_flag(order_id, payment_id):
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


def expire_payment_by_id(payment_id):
    now = timezone.now()
    with transaction.atomic():
        p = Payment.objects.select_for_update().filter(id=payment_id).first()
        if not p or p.status != 'PENDING':
            return False
        if p.expires_at >= now:
            return False
        p.status = 'EXPIRED'
        p.updated_at = now
        p.save(update_fields=['status', 'updated_at'])
    # release outside nested atomic confusion? keep simple: release then update order
    release_reservation(p.order_id, p.id, f"release:{p.id}:expired")
    Order.objects.filter(id=p.order_id).exclude(payment_status='PAID').update(payment_status='EXPIRED', updated_at=timezone.now())
    return True


@api_view(["GET"])
@authentication_classes([AdminSessionAuthentication])
@permission_classes([IsAdminAuthenticated])
def admin_payments(request):
    if not _perm(request, 'payments:read'):
        return _forbidden('payments:read')
    qs = Payment.objects.select_related('order__customer').all().order_by('-created_at')
    status = request.query_params.get('status')
    method = request.query_params.get('method')
    q = (request.query_params.get('q') or '').strip()
    if status:
        qs = qs.filter(status=status)
    if method:
        qs = qs.filter(method=method)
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
    md = p.metadata or {}
    mp = md.get('mp') if isinstance(md, dict) else {}
    safe = {"mpStatus": (mp or {}).get('status') or md.get('mpStatus'), "mpStatusDetail": (mp or {}).get('statusDetail'), "providerCreateState": md.get('providerCreateState'), "review": md.get('review'), "lateApproval": md.get('lateApproval'), "reservationMinutes": md.get('reservationMinutes')}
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
        "metadata": safe,
    }}})


@api_view(["POST"])
@authentication_classes([])
@permission_classes([AllowAny])
def create_payment(request, order_id):
    denied = _deny(request)
    if denied:
        return denied
    data = request.data if isinstance(request.data, dict) else {}
    method = data.get('method')
    idempotency_key = (data.get('idempotencyKey') or '').strip()
    payer_email = (data.get('payerEmail') or '').strip() or 'comprador@example.com'
    if method == 'CARD':
        # Cartão desabilitado para novas compras; histórico CARD é preservado no banco.
        return Response({"success": False, "error": {"code": "PAYMENT_METHOD_NOT_ALLOWED", "message": "Novas compras aceitam somente PIX."}}, status=400)
    if method != 'PIX' or len(idempotency_key) < 8:
        return Response({"success": False, "error": {"code": "INVALID_INPUT", "message": "Invalid payment data."}}, status=400)

    existing = Payment.objects.select_related('order').filter(idempotency_key=idempotency_key).first()
    if existing:
        can_retry = (
            existing.status == 'PENDING' and not existing.external_id and str(existing.order_id) == str(order_id)
            and existing.method == method and existing.expires_at > timezone.now()
        )
        if not can_retry:
            return Response({"success": True, "data": {"payment": _public_payment(existing), "idempotent": True}}, status=200)
        payment = existing
    else:
        payment = None

    order = Order.objects.prefetch_related('items__product', 'items__variant').filter(id=order_id).first()
    if not order:
        return Response({"success": False, "error": {"code": "NOT_FOUND", "message": "Order not found."}}, status=404)
    if order.status == 'AWAITING_SHIPPING' or order.total_cents is None or order.shipping_cents is None:
        return Response({"success": False, "error": {"code": "SHIPPING_REQUIRED", "message": "Shipping quote required before payment."}}, status=409)
    if order.payment_status == 'PAID':
        return Response({"success": False, "error": {"code": "ALREADY_PAID", "message": "Order already paid."}}, status=409)
    if order.payment_method and order.payment_method != method:
        return Response({"success": False, "error": {"code": "PAYMENT_METHOD_MISMATCH", "message": "Selected payment method differs from the order pricing method. Create a new checkout for the desired method."}}, status=409)

    amount_cents, amount_err = _recalculate_amount(order, method)
    if amount_err:
        return Response({"success": False, "error": {"code": amount_err[0], "message": amount_err[1]}}, status=400 if amount_err[0] != 'INVALID_PRODUCT' else 400)
    if amount_cents != order.total_cents:
        return Response({"success": False, "error": {"code": "TOTAL_MISMATCH", "message": "Order total must be recalculated. Please refresh checkout."}}, status=409)

    now = timezone.now()
    expires_at = now + timedelta(minutes=RESERVATION_MINUTES)

    if payment is None:
        try:
            with transaction.atomic():
                for it in order.items.all():
                    if not it.variant_id:
                        transaction.set_rollback(True)
                        return Response({"success": False, "error": {"code": "INVALID_VARIANT", "message": "Missing variant."}}, status=400)
                    updated_rows = Inventory.objects.filter(
                        variant_id=it.variant_id,
                        quantity_on_hand__gte=F('quantity_reserved') + it.quantity,
                    ).update(quantity_reserved=F('quantity_reserved') + it.quantity, updated_at=now)
                    if updated_rows != 1:
                        transaction.set_rollback(True)
                        return Response({"success": False, "error": {"code": "OUT_OF_STOCK", "message": "Insufficient stock for reservation."}}, status=409)
                    InventoryMovement.objects.create(
                        variant_id=it.variant_id, order=order, payment=None, type='RESERVE', quantity=it.quantity,
                        reason='Payment attempt reservation', created_by_admin_user=None,
                        idempotency_key=f"reserve:{order.id}:{idempotency_key}:{it.variant_id}", created_at=now,
                    )
                payment = Payment.objects.create(
                    order=order, provider='MERCADOPAGO', method=method, status='PENDING', amount_cents=amount_cents,
                    external_id=None, idempotency_key=idempotency_key, generated_at=now, expires_at=expires_at,
                    paid_at=None, metadata={"reservationMinutes": RESERVATION_MINUTES, "environment": _effective_environment()},
                    created_at=now, updated_at=now,
                )
                Order.objects.filter(id=order.id).update(payment_method=method, payment_status='PENDING', updated_at=now)
        except IntegrityError:
            # Corrida na mesma idempotencyKey (MySQL: "Duplicate entry"; SQLite: "UNIQUE constraint").
            conflicted = Payment.objects.filter(idempotency_key=idempotency_key).first()
            if conflicted:
                if str(conflicted.order_id) != str(order_id) or conflicted.method != method:
                    return Response({"success": False, "error": {"code": "IDEMPOTENCY_CONFLICT", "message": "Idempotency key already used for a different payment attempt."}}, status=409)
                return Response({"success": True, "data": {"payment": _public_payment(conflicted), "idempotent": True}}, status=200)
            raise

    # External MP call after reservation.
    try:
        mp_payload = {
            "transaction_amount": float(f"{amount_cents / 100:.2f}"),
            "description": f"Pedido MYLLER {order.code}",
            "external_reference": str(order.id),
            "payer": {"email": payer_email},
        }
        if method == 'PIX':
            mp_payload["payment_method_id"] = "pix"
        else:
            if not data.get('token') or not data.get('paymentMethodId'):
                # cannot create card payment without token; keep pending attempt for retry? no, fail clearly
                return Response({"success": False, "error": {"code": "INVALID_INPUT", "message": "Card payment requires token and paymentMethodId."}}, status=400)
            mp_payload["token"] = data.get('token')
            mp_payload["installments"] = int(data.get('installments') or 1)
            mp_payload["payment_method_id"] = data.get('paymentMethodId')
            if data.get('issuerId') is not None:
                mp_payload["issuer_id"] = data.get('issuerId')
            if data.get('payerIdentification'):
                mp_payload["payer"]["identification"] = data.get('payerIdentification')

        mp_result = mp_create_payment(mp_payload, idempotency_key)
        mp_status = str(mp_result.get('status') or 'pending')
        mapped = map_mp_status(mp_status)
        poi = (mp_result.get('point_of_interaction') or {}).get('transaction_data') or {}
        md = dict(payment.metadata or {})
        md['mp'] = {
            'status': mp_status,
            'statusDetail': mp_result.get('status_detail'),
            'qrCode': poi.get('qr_code'),
            'qrCodeBase64': poi.get('qr_code_base64'),
            'ticketUrl': poi.get('ticket_url'),
        }
        payment.external_id = str(mp_result.get('id') or '') or None
        payment.status = mapped['payment_status']
        payment.metadata = md
        payment.paid_at = timezone.now() if mapped['payment_status'] == 'PAID' else None
        payment.updated_at = timezone.now()
        payment.save()

        if mapped['payment_status'] == 'PAID':
            Order.objects.filter(id=order.id).update(payment_status='PAID', status='PAID', updated_at=timezone.now())
            _consume_or_flag(order.id, payment.id)
        elif is_final_failure(mapped['payment_status']):
            release_reservation(order.id, payment.id, f"release:{payment.id}:failed")
            Order.objects.filter(id=order.id).update(payment_status=mapped['payment_status'], updated_at=timezone.now())

        return Response({"success": True, "data": {"payment": {
            "id": str(payment.id),
            "status": payment.status,
            "amountCents": payment.amount_cents,
            "expiresAt": payment.expires_at.isoformat() if payment.expires_at else None,
            "qrCode": poi.get('qr_code'),
            "qrCodeBase64": poi.get('qr_code_base64'),
            "ticketUrl": poi.get('ticket_url'),
            "reservationMinutes": RESERVATION_MINUTES,
        }}}, status=201)
    except MercadoPagoConfigError as e:
        # provider unavailable/config error; keep reservation/payment pending? safer to return 503
        return Response({"success": False, "error": {"code": "PAYMENT_PROVIDER_UNAVAILABLE", "message": str(e)}}, status=503)
    except MercadoPagoApiError as e:
        if not e.definitive:
            # Timeout/5xx/429: não dá para saber se o pagamento foi criado; mantém a reserva
            # e a mesma idempotencyKey para nova tentativa (mesmo tratamento de falha de rede).
            md = dict(payment.metadata or {})
            md['providerCreateState'] = 'uncertain'
            md['providerCreateError'] = f'http_{e.http_status}' if e.http_status else 'invalid_response'
            Payment.objects.filter(id=payment.id).update(metadata=md, updated_at=timezone.now())
            return Response({"success": False, "error": {"code": "PAYMENT_PROVIDER_ERROR", "message": "Payment provider request failed. Retry with the same idempotency key."}}, status=502)
        # Recusa definitiva (4xx): o pagamento não existe no provedor. Libera o estoque reservado.
        md = dict(payment.metadata or {})
        md['providerCreateState'] = 'rejected'
        md['providerCreateError'] = f'http_{e.http_status}'
        now_fail = timezone.now()
        Payment.objects.filter(id=payment.id).update(status='FAILED', metadata=md, updated_at=now_fail)
        release_reservation(order.id, payment.id, f"release:{payment.id}:provider_rejected")
        Order.objects.filter(id=order.id).update(payment_status='FAILED', updated_at=now_fail)
        return Response({"success": False, "error": {"code": "PAYMENT_PROVIDER_REJECTED", "message": "O Mercado Pago recusou a criação do PIX. Tente novamente com uma nova tentativa de pagamento."}}, status=502)
    except Exception:
        md = dict(payment.metadata or {})
        md['providerCreateState'] = 'uncertain'
        md['providerCreateError'] = 'request_failed'
        Payment.objects.filter(id=payment.id).update(metadata=md, updated_at=timezone.now())
        return Response({"success": False, "error": {"code": "PAYMENT_PROVIDER_ERROR", "message": "Payment provider request failed. Do not retry with a different idempotency key; check payment status."}, "data": {"paymentId": str(payment.id), "idempotencyKey": idempotency_key}}, status=502)


@api_view(["GET"])
@authentication_classes([])
@permission_classes([AllowAny])
def payment_status(request, payment_id):
    p = Payment.objects.select_related('order').filter(id=payment_id).first()
    if not p:
        return Response({"success": False, "error": {"code": "NOT_FOUND", "message": "Payment not found."}}, status=404)
    if p.status == 'PENDING' and p.expires_at and p.expires_at < timezone.now():
        expire_payment_by_id(p.id)
        p = Payment.objects.select_related('order').filter(id=payment_id).first()
    return Response({"success": True, "data": {"payment": _public_payment(p)}})


def _effective_environment():
    from .provider_settings import get_effective_config
    return get_effective_config().environment


@api_view(["POST"])
@authentication_classes([])
@permission_classes([AllowAny])
def mercadopago_webhook(request):
    x_signature = request.headers.get('x-signature')
    x_request_id = request.headers.get('x-request-id')
    data_id = str(request.query_params.get('data.id') or (request.data.get('data', {}) or {}).get('id') or '')
    from .provider_settings import get_effective_config
    secret = get_effective_config().webhook_secret
    valid = verify_webhook_signature(x_signature=x_signature, x_request_id=x_request_id, data_id=data_id or None, secret=secret)
    if not valid:
        return Response({"success": False, "error": {"code": "INVALID_SIGNATURE", "message": "Invalid webhook signature."}}, status=401)

    # Só notificações de pagamento interessam; outros tópicos (ex.: merchant_order) são
    # confirmados sem processamento para o Mercado Pago não reenviar indefinidamente.
    body = request.data if isinstance(request.data, dict) else {}
    topic = str(request.query_params.get('type') or request.query_params.get('topic') or body.get('type') or body.get('topic') or 'payment')
    if topic != 'payment':
        return Response({"success": True, "data": {"ignored": True, "topic": topic[:40]}}, status=200)

    try:
        mp_payment = mp_get_payment(data_id)
    except Exception:
        return Response({"success": False, "error": {"code": "WEBHOOK_ERROR", "message": "Webhook processing failed."}}, status=500)

    external_id = str(mp_payment.get('id') or data_id)
    external_ref = str(mp_payment.get('external_reference') or '')
    status = str(mp_payment.get('status') or '')
    mapped = map_mp_status(status)

    local = Payment.objects.select_related('order').filter(external_id=external_id, provider='MERCADOPAGO').first()
    if not local:
        return Response({"success": True, "data": {"ignored": True}}, status=200)

    if external_ref and external_ref != str(local.order_id):
        md = dict(local.metadata or {}); md.update({'review': 'external_reference_mismatch', 'mpStatus': status})
        Payment.objects.filter(id=local.id).update(status='FAILED', metadata=md, updated_at=timezone.now())
        try:
            release_reservation(local.order_id, local.id, f"release:{local.id}:ref_mismatch")
        except Exception:
            pass
        Order.objects.filter(id=local.order_id).update(payment_status='FAILED', status='PAYMENT_REVIEW', updated_at=timezone.now())
        return Response({"success": True, "data": {"review": True}}, status=200)

    mp_amount_cents = int(round(float(mp_payment.get('transaction_amount') or 0) * 100))
    mp_currency = str(mp_payment.get('currency_id') or 'BRL')
    if mp_amount_cents != local.amount_cents or mp_currency != 'BRL':
        md = dict(local.metadata or {}); md.update({'review': 'amount_or_currency_mismatch', 'mpStatus': status, 'mpAmountCents': mp_amount_cents, 'mpCurrency': mp_currency})
        if mapped['payment_status'] == 'PAID':
            Payment.objects.filter(id=local.id).update(status='PAID', paid_at=local.paid_at or timezone.now(), metadata=md, updated_at=timezone.now())
            Order.objects.filter(id=local.order_id).update(payment_status='PAID', status='PAYMENT_REVIEW', admin_note='Pagamento aprovado no provedor com divergência de valor/moeda; revisão manual necessária.', updated_at=timezone.now())
        else:
            Payment.objects.filter(id=local.id).update(metadata=md, updated_at=timezone.now())
            Order.objects.filter(id=local.order_id).update(status='PAYMENT_REVIEW', updated_at=timezone.now())
        return Response({"success": True, "data": {"review": True}}, status=200)

    if local.status == mapped['payment_status']:
        return Response({"success": True, "data": {"idempotent": True}}, status=200)

    approved_at_raw = mp_payment.get('date_approved') or mp_payment.get('date_last_updated') or mp_payment.get('date_created')
    try:
        from django.utils.dateparse import parse_datetime
        approved_at = parse_datetime(str(approved_at_raw)) if approved_at_raw else timezone.now()
        if approved_at is None:
            approved_at = timezone.now()
    except Exception:
        approved_at = timezone.now()

    was_expired = local.status == 'EXPIRED' or (local.expires_at and local.expires_at < approved_at)
    if mapped['payment_status'] == 'PAID' and was_expired and local.status != 'PAID':
        md = dict(local.metadata or {}); md.update({'lateApproval': True, 'mpStatus': status, 'mpApprovedAt': approved_at.isoformat()})
        Payment.objects.filter(id=local.id).update(status='PAID', paid_at=approved_at, metadata=md, updated_at=timezone.now())
        Order.objects.filter(id=local.order_id).update(payment_status='PAID', status='PAYMENT_REVIEW', admin_note='Pagamento aprovado após expiração da reserva interna; revisão manual necessária.', updated_at=timezone.now())
        return Response({"success": True, "data": {"review": True, "lateApproval": True}}, status=200)

    if local.status == 'EXPIRED' and mapped['payment_status'] != 'PAID':
        return Response({"success": True, "data": {"ignored": True, "expired": True}}, status=200)

    if local.status == 'PAID' and mapped['payment_status'] == 'REFUNDED':
        # Estorno/chargeback de um PIX já pago: registra no pagamento e manda o pedido para
        # revisão. O estoque só volta automaticamente se o pedido ainda não foi enviado.
        md = dict(local.metadata or {}); md.update({'mpStatus': status, 'refundedAt': timezone.now().isoformat()})
        Payment.objects.filter(id=local.id, status='PAID').update(status='REFUNDED', metadata=md, updated_at=timezone.now())
        order_status = Order.objects.filter(id=local.order_id).values_list('status', flat=True).first()
        stock_note = 'estoque não alterado (pedido já enviado)'
        if stock_was_consumed(local.id):
            # A venda já deu baixa no estoque; devolver a peça depende de conferência física.
            stock_note = 'estoque já baixado na venda; registrar entrada manual se a peça voltar'
        elif order_status not in ('SHIPPED', 'DELIVERED'):
            try:
                release_reservation(local.order_id, local.id, f"release:{local.id}:refunded")
                stock_note = 'reserva de estoque liberada'
            except Exception:
                stock_note = 'falha ao liberar a reserva; conferir estoque'
        Order.objects.filter(id=local.order_id).update(
            payment_status='REFUNDED', status='PAYMENT_REVIEW',
            admin_note=f'Pagamento estornado no Mercado Pago ({status}); {stock_note}. Revisão manual necessária.',
            updated_at=timezone.now(),
        )
        return Response({"success": True, "data": {"review": True, "refunded": True}}, status=200)

    md = dict(local.metadata or {}); md.update({'mpStatus': status})
    if local.status == 'PENDING':
        # conditional transition
        updated = Payment.objects.filter(id=local.id, status='PENDING').update(status=mapped['payment_status'], paid_at=approved_at if mapped['payment_status'] == 'PAID' else None, metadata=md, updated_at=timezone.now())
        if updated == 0:
            local.refresh_from_db()
            if local.status == mapped['payment_status']:
                return Response({"success": True, "data": {"idempotent": True}}, status=200)
    else:
        Payment.objects.filter(id=local.id).update(metadata=md, updated_at=timezone.now())

    if mapped['payment_status'] == 'PAID':
        Order.objects.filter(id=local.order_id).update(payment_status='PAID', status='PAID', updated_at=timezone.now())
        _consume_or_flag(local.order_id, local.id)
    elif is_final_failure(mapped['payment_status']) or mapped['payment_status'] == 'REFUNDED':
        release_reservation(local.order_id, local.id, f"release:{local.id}:{mapped['payment_status'].lower()}")
        Order.objects.filter(id=local.order_id).update(payment_status=mapped['payment_status'], updated_at=timezone.now())
    else:
        Order.objects.filter(id=local.order_id).update(payment_status=mapped['payment_status'], updated_at=timezone.now())

    return Response({"success": True}, status=200)


@api_view(["POST"])
@authentication_classes([])
@permission_classes([AllowAny])
def internal_expire(request):
    cron_secret = os.environ.get('CRON_SECRET')
    provided = request.headers.get('x-cron-secret')
    if not cron_secret:
        return Response({"success": False, "error": {"code": "SERVICE_UNAVAILABLE", "message": "CRON_SECRET not configured."}}, status=503)
    if not provided or not hmac.compare_digest(provided, cron_secret):
        return Response({"success": False, "error": {"code": "UNAUTHORIZED", "message": "Unauthorized."}}, status=401)
    now = timezone.now()
    qs = Payment.objects.filter(status='PENDING', expires_at__lt=now)
    processed = 0
    for p in qs[:200]:
        if expire_payment_by_id(p.id):
            processed += 1
    return Response({"success": True, "data": {"processed": processed}})
