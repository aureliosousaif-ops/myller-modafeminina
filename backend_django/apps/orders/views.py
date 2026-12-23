import re
from datetime import datetime, timedelta
import secrets

from django.utils import timezone
from django.db import IntegrityError
from django.db.models import Q, Count, Min
from apps.core.pagination import parse_page, pagination_payload
from rest_framework.decorators import api_view, authentication_classes, permission_classes
from rest_framework.permissions import AllowAny
from rest_framework.response import Response
from apps.accounts.authentication import AdminSessionAuthentication
from apps.accounts.permissions import IsAdminAuthenticated
from apps.core.security import is_trusted_origin
from apps.catalog.models import Product, ProductVariant
from apps.inventory.models import ManualSale
from apps.inventory.sales import page_with_sales, sale_as_order
from .models import Order, OrderItem, PaymentStatus, CouponRedemption
from . import coupons
from . import events as order_events
from apps.shipping.cep import UFS, format_cep, normalize_cep
from apps.shipping import quotes as shipping_quotes
from apps.shipping.deliveries import delivery_payload, sync_from_order_status as sync_delivery
from apps.customers.auth import CustomerSessionAuthentication, is_rate_limited


def _deny(request):
    if request.method in ("POST","PUT","PATCH","DELETE") and not is_trusted_origin(request):
        return Response({"success": False, "error": {"code": "FORBIDDEN", "message": "Invalid request origin."}}, status=403)
    return None

def _perm(request,key):
    from apps.accounts.permissions import ROLE_PERMISSIONS
    role=getattr(getattr(request,'user',None),'role',None)
    return bool(role and role in ROLE_PERMISSIONS.get(key,[]))
def _forbidden(key):
    return Response({"success":False,"error":{"code":"FORBIDDEN","message":f"Permission denied: '{key}' requires appropriate role."}}, status=403)

TRACKING_RE = re.compile(r'^[A-Z0-9-]{4,40}$')

ALLOWED_TRANSITIONS = {
  'DRAFT': ['AWAITING_SHIPPING', 'CANCELED'],
  'AWAITING_SHIPPING': ['PENDING', 'CANCELED'],
  'PENDING': ['CONFIRMED', 'PAID', 'CANCELED', 'PAYMENT_REVIEW'],
  'CONFIRMED': ['PAID', 'PICKING', 'CANCELED', 'PAYMENT_REVIEW'],
  'PAID': ['PICKING', 'CANCELED'],
  'PICKING': ['SHIPPED', 'CANCELED'],
  'SHIPPED': ['DELIVERED'],
  'DELIVERED': [],
  'CANCELED': [],
  'PAYMENT_REVIEW': ['PENDING', 'PAID', 'CANCELED'],
}


@api_view(["GET"])
@authentication_classes([AdminSessionAuthentication])
@permission_classes([IsAdminAuthenticated])
def admin_paid_feed(request):
    """Pedidos que ficaram pagos depois de `since` (alerta de pedido novo no painel).

    A hora do pagamento é a primeira vez que o histórico registrou o pedido como pago,
    então mudanças de etapa depois disso não repetem o alerta.
    """
    if not _perm(request,'orders:read'): return _forbidden('orders:read')
    now=timezone.now()
    since=None
    raw=(request.query_params.get('since') or '').strip()
    if raw:
        try:
            since=datetime.fromisoformat(raw.replace('Z','+00:00'))
            if timezone.is_naive(since): since=timezone.make_aware(since)
        except ValueError:
            since=None
    if since is None or since > now:
        since=now
    since=max(since, now-timedelta(days=2))
    qs=(Order.objects.filter(payment_status='PAID').exclude(status='CANCELED').select_related('customer')
        .annotate(paid_at=Min('events__created_at', filter=Q(events__payment_status='PAID')))
        .filter(paid_at__gt=since).order_by('-paid_at')[:20])
    items=[{"id":str(o.id),"code":o.code,"customerName":(o.customer.full_name if o.customer_id else o.shipping_recipient_name) or "",
            "totalCents":o.total_cents,"paidAt":o.paid_at.isoformat(),
            "deliveryMethod":("PICKUP" if o.carrier=="PICKUP" else "SHIPPING")} for o in qs]
    to_handle=Order.objects.filter(payment_status='PAID', status='PAID').count()
    response=Response({"success":True,"data":{"now":now.isoformat(),"items":items,"toHandle":to_handle}})
    response["Cache-Control"]="no-store"
    return response


@api_view(["GET"])
@authentication_classes([AdminSessionAuthentication])
@permission_classes([IsAdminAuthenticated])
def admin_orders(request):
    if not _perm(request,'orders:read'): return _forbidden('orders:read')
    q=(request.query_params.get('q') or '').strip()
    status=request.query_params.get('status')
    payment_status=request.query_params.get('paymentStatus')
    page, page_size = parse_page(request, default_size=20, max_size=100)
    qs=Order.objects.select_related('customer').annotate(items_total=Count('items', distinct=True), payments_total=Count('payments', distinct=True))
    if q: qs=qs.filter(Q(code__icontains=q)|Q(customer__full_name__icontains=q)|Q(customer__email__icontains=q)|Q(shipping_recipient_name__icontains=q))
    if status: qs=qs.filter(status=status)
    if payment_status: qs=qs.filter(payment_status=payment_status)
    # Baixas pagas da loja aparecem junto, como venda paga e entregue.
    sales=ManualSale.objects.all()
    if q: sales=sales.filter(Q(movement__reason__icontains=q)|Q(movement__variant__product__name__icontains=q))
    if status not in (None,'','DELIVERED') or payment_status not in (None,'','PAID'): sales=sales.none()
    rows,total=page_with_sales(qs,sales,page,page_size); items=[]
    for o in rows:
        if isinstance(o,ManualSale):
            items.append(sale_as_order(o)); continue
        items.append({"id":str(o.id),"code":o.code,"deliveryMethod":("PICKUP" if o.carrier=="PICKUP" else "SHIPPING"),"status":o.status,"paymentStatus":o.payment_status,"channel":o.channel,"currency":o.currency,"totalCents":o.total_cents,"subtotalCents":o.subtotal_cents,"shippingCents":o.shipping_cents,"createdAt":o.created_at.isoformat() if o.created_at else None,"recipientName":o.shipping_recipient_name,"shippingCity":o.shipping_city,"shippingState":o.shipping_state,"customer": ({"id":str(o.customer.id),"fullName":o.customer.full_name,"email":o.customer.email} if o.customer_id else None), "_count":{"items":o.items_total,"payments":o.payments_total}})
    return Response({"success":True,"data":{"items":items,"pagination":pagination_payload(page,page_size,total)}})


@api_view(["GET"])
@authentication_classes([AdminSessionAuthentication])
@permission_classes([IsAdminAuthenticated])
def admin_order_detail(request, order_id):
    if not _perm(request,'orders:read'): return _forbidden('orders:read')
    o=Order.objects.select_related('customer','shipping_address').prefetch_related('items__product','items__variant__size','payments','inventory_movements').filter(id=order_id).first()
    if not o: return Response({"success":False,"error":{"code":"NOT_FOUND","message":"Order not found."}}, status=404)
    return Response({"success":True,"data":{"order":{
        "id":str(o.id),"code":o.code,"deliveryMethod":("PICKUP" if o.carrier=="PICKUP" else "SHIPPING"),"status":o.status,"channel":o.channel,"currency":o.currency,"subtotalCents":o.subtotal_cents,"discountCents":o.discount_cents,"shippingCents":o.shipping_cents,"totalCents":o.total_cents,"paymentMethod":o.payment_method,"paymentStatus":o.payment_status,"customerNote":o.customer_note,"adminNote":o.admin_note,
        "shipping": {"recipientName":o.shipping_recipient_name,"phone":o.shipping_phone,"cep":o.shipping_cep,"street":o.shipping_street,"number":o.shipping_number,"complement":o.shipping_complement,"district":o.shipping_district,"city":o.shipping_city,"state":o.shipping_state,"country":o.shipping_country},
        "customer": ({"id":str(o.customer.id),"fullName":o.customer.full_name,"email":o.customer.email,"phone":o.customer.phone} if o.customer_id else None),
        "items":[{"id":str(i.id),"productNameSnapshot":i.product_name_snapshot,"sizeSnapshot":i.size_snapshot,"quantity":i.quantity,"unitPriceCents":i.unit_price_cents,"lineTotalCents":i.line_total_cents,"productId":str(i.product_id) if i.product_id else None,"variantId":str(i.variant_id) if i.variant_id else None} for i in o.items.all()],
        "payments":[{"id":str(p.id),"status":p.status,"method":p.method,"amountCents":p.amount_cents,"createdAt":p.created_at.isoformat() if p.created_at else None,"paidAt":p.paid_at.isoformat() if p.paid_at else None,"expiresAt":p.expires_at.isoformat() if p.expires_at else None} for p in o.payments.all().order_by('-created_at')],
        "inventoryMovements":[{"id":str(m.id),"type":m.type,"quantity":m.quantity,"createdAt":m.created_at.isoformat() if m.created_at else None} for m in o.inventory_movements.all().order_by('-created_at')[:50]],
        "createdAt":o.created_at.isoformat() if o.created_at else None,"updatedAt":o.updated_at.isoformat() if o.updated_at else None,
        "allowedTransitions": _effective_transitions(o, list(o.payments.all())),
        "trackingCode": o.tracking_code,
        "events": order_events.timeline(o),
        "delivery": delivery_payload(o, admin=True),
    }}})


def _effective_transitions(order, payments):
    """Transições que o PATCH de status realmente aceita para este pedido (mesmas regras do endpoint)."""
    has_paid_payment = any(p.status == 'PAID' for p in payments)
    result = []
    for target in ALLOWED_TRANSITIONS.get(order.status, []):
        if target == 'PAID' and not has_paid_payment:
            continue
        if target == 'CANCELED' and (order.payment_status == 'PAID' or has_paid_payment):
            continue
        result.append(target)
    return result


@api_view(["PATCH"])
@authentication_classes([AdminSessionAuthentication])
@permission_classes([IsAdminAuthenticated])
def admin_order_status(request, order_id):
    denied=_deny(request)
    if denied: return denied
    if not _perm(request,'orders:update'): return _forbidden('orders:update')
    data=request.data if isinstance(request.data,dict) else {}
    new_status = data.get('status')
    admin_note = data.get('adminNote')
    tracking = data.get('trackingCode')
    if tracking is not None:
        tracking = str(tracking).strip().upper()
        if tracking and not TRACKING_RE.match(tracking):
            return Response({"success":False,"error":{"code":"INVALID_INPUT","message":"Código de rastreio inválido: use de 4 a 40 letras, números ou hífen."}}, status=400)
        tracking = tracking or None
    if not new_status or new_status not in ALLOWED_TRANSITIONS:
        # still validate known statuses
        from apps.orders.models import OrderStatus as OS
        valid={c[0] for c in OS.choices}
        if new_status not in valid:
            return Response({"success":False,"error":{"code":"INVALID_INPUT","message":"Status inválido."}}, status=400)
    o=Order.objects.filter(id=order_id).first()
    if not o: return Response({"success":False,"error":{"code":"NOT_FOUND","message":"Order not found."}}, status=404)
    allowed = ALLOWED_TRANSITIONS.get(o.status, [])
    if new_status not in allowed:
        return Response({"success":False,"error":{"code":"INVALID_TRANSITION","message":f"Transição inválida: {o.status} -> {new_status}."}}, status=409)
    if new_status == 'PAID':
        has_paid = o.payments.filter(status='PAID').exists()
        if not has_paid:
            return Response({"success":False,"error":{"code":"PAYMENT_NOT_CONFIRMED","message":"Não é possível marcar como PAID sem pagamento confirmado."}}, status=409)
    if new_status == 'SHIPPED':
        from apps.shipping.deliveries import DeliveryError, _require_paid_label
        try:
            _require_paid_label(o)
        except DeliveryError as e:
            return Response({"success":False,"error":{"code":e.code,"message":e.message}}, status=409)
    if new_status == 'CANCELED':
        if o.payment_status == 'PAID':
            return Response({"success":False,"error":{"code":"PAID_ORDER_CANCEL_BLOCKED","message":"Pedido pago não pode ser cancelado por aqui: o estorno precisa ser feito no Mercado Pago."}}, status=409)
        paid_payment = o.payments.filter(status='PAID').first()
        if paid_payment:
            return Response({"success":False,"error":{"code":"PAID_ORDER_CANCEL_BLOCKED","message":"Pedido com pagamento confirmado: o estorno precisa ser feito no Mercado Pago."}}, status=409)
        # Release reservations safely (idempotent). Do not fake refunds.
        # Antes de cancelar, encerra o PIX no provedor para a cliente não pagar um pedido cancelado.
        from apps.payments import flow
        for p in o.payments.filter(status='PENDING').order_by('-created_at'):
            state = flow.shut_at_provider(p) if p.external_id else 'closed'
            if state == 'paid':
                return Response({"success":False,"error":{"code":"PAID_ORDER_CANCEL_BLOCKED","message":"O PIX deste pedido acabou de ser pago. Atualize a página; o estorno precisa ser feito no provedor."}}, status=409)
            flow.close_locally(p.id, 'CANCELED', 'admin_cancel', **({"closeState":"uncertain"} if state == 'uncertain' else {}))
        o.refresh_from_db()
        o.status='CANCELED'
        if admin_note is not None: o.admin_note = admin_note
        o.updated_at=timezone.now(); o.save()
        return Response({"success":True,"data":{"order":{"id":str(o.id),"code":o.code,"status":o.status,"paymentStatus":o.payment_status},"cancellation":{"reservationReleaseAttempted":True}}})
    o.status = new_status
    if admin_note is not None: o.admin_note = admin_note
    if tracking is not None: o.tracking_code = tracking
    if new_status == 'PAID': o.payment_status='PAID'
    o.updated_at=timezone.now(); o.save()
    sync_delivery(o, new_status, getattr(request.user, 'name', None))
    return Response({"success":True,"data":{"order":{"id":str(o.id),"code":o.code,"status":o.status,"paymentStatus":o.payment_status}}})


# ---------------- Public checkout (minimal compatible implementation) ----------------
@api_view(["GET"])
@authentication_classes([])
@permission_classes([AllowAny])
def checkout_config(request):
    # Sandbox-safe default; reads MP public key from env via settings
    from django.conf import settings
    import os
    # Mesmos nomes aceitos por apps/payments/mercadopago.get_mp_config (chave pública não é segredo).
    from apps.payments.gateways import available_providers
    from apps.payments.provider_settings import get_effective_config
    eff = get_effective_config()
    pk = eff.public_key or ''
    environment = (eff.environment or 'sandbox').lower()
    if environment not in ('sandbox', 'production'):
        environment = 'sandbox'
    from apps.shipping import config as ship_config
    pick = ship_config.pickup()
    pickup = {"available": pick["enabled"], "address": pick["address"], "hours": pick["hours"], "notes": pick["notes"]} if pick["enabled"] else {"available": False}
    return Response({"success":True,"data":{"environment": environment, "publicKey": pk, "enabled": bool(pk), "methods":["PIX"], "providers": available_providers(), "pickup": pickup, "note":"Novas compras somente por PIX."}})


def _ensure_origin(request):
    if not is_trusted_origin(request):
        return Response({"success": False, "error": {"code": "FORBIDDEN", "message": "Invalid request origin."}}, status=403)
    return None


class _ItemError(Exception):
    def __init__(self, response):
        self.response = response


def _resolve_items(items):
    """Confere itens, estoque e preço PIX. Devolve (subtotal, linhas) ou levanta _ItemError."""
    from apps.inventory.models import Inventory
    if not isinstance(items, list) or not items or len(items) > 50:
        raise _ItemError(Response({"success":False,"error":{"code":"INVALID_INPUT","message":"Itens inválidos."}}, status=400))
    subtotal=0; order_items=[]
    for it in items:
        if not isinstance(it, dict):
            raise _ItemError(Response({"success":False,"error":{"code":"INVALID_INPUT","message":"Item inválido."}}, status=400))
        ek=str(it.get('externalKey') or '').strip(); size_label=str(it.get('size') or '').strip()
        try:
            qty=int(it.get('quantity') or 0)
        except (TypeError, ValueError):
            qty=0
        if not ek or not size_label or qty<=0 or qty>20:
            raise _ItemError(Response({"success":False,"error":{"code":"INVALID_INPUT","message":"Item inválido."}}, status=400))
        product=Product.objects.filter(external_key=ek, is_active=True).first()
        if not product: raise _ItemError(Response({"success":False,"error":{"code":"INVALID_ITEM","message":f"Produto inválido: {ek}"}}, status=400))
        variant=ProductVariant.objects.select_related('size').filter(product=product, is_active=True, size__label=size_label).first()
        if not variant: raise _ItemError(Response({"success":False,"error":{"code":"INVALID_ITEM","message":f"Variante inválida: {ek}/{size_label}"}}, status=400))
        inv=Inventory.objects.filter(variant=variant).first()
        available = ((inv.quantity_on_hand - inv.quantity_reserved) if inv else 0)
        if available < qty:
            raise _ItemError(Response({"success":False,"error":{"code":"OUT_OF_STOCK","message":f"Sem estoque para {product.name} ({size_label})."}}, status=409))
        unit = product.price_pix_cents
        if unit is None:
            raise _ItemError(Response({"success":False,"error":{"code":"PRICE_UNAVAILABLE","message":"Preço indisponível para método selecionado."}}, status=400))
        subtotal += unit*qty
        order_items.append((product,variant,unit,qty,size_label))
    return subtotal, order_items


def _login_required():
    return Response({"success":False,"error":{"code":"LOGIN_REQUIRED","message":"Entre ou crie sua conta para finalizar a compra."}}, status=401)


def _too_many():
    return Response({"success":False,"error":{"code":"TOO_MANY_REQUESTS","message":"Muitas tentativas. Aguarde alguns minutos e tente novamente."}}, status=429)


def _limited(scope, request, account):
    from django.conf import settings
    limit=int(getattr(settings, scope.upper()+'_RATE_LIMIT', 20))
    window=int(getattr(settings, scope.upper()+'_RATE_WINDOW_SECONDS', 600))
    return is_rate_limited(scope, request, email=str(account.id), limit=limit, window_seconds=window)


def _auth_customer(request):
    return getattr(getattr(request, "user", None), "customer", None)


@api_view(["POST"])
@authentication_classes([CustomerSessionAuthentication])
@permission_classes([AllowAny])
def checkout_coupon(request):
    """Prévia do desconto de um cupom para o carrinho da cliente logada."""
    denied=_ensure_origin(request)
    if denied: return denied
    account=_auth_customer(request)
    if account is None: return _login_required()
    if _limited('checkout_coupon', request, account): return _too_many()
    data=request.data if isinstance(request.data,dict) else {}
    try:
        subtotal, _lines = _resolve_items(data.get('items'))
    except _ItemError as e:
        return e.response
    try:
        coupon, discount = coupons.evaluate(data.get('code'), subtotal, account)
    except coupons.CouponError as e:
        return Response({"success":False,"error":{"code":e.code,"message":e.message}}, status=e.status)
    return Response({"success":True,"data":{"code":coupon.code,"discountCents":discount,"subtotalCents":subtotal,"description":coupon.description}})


@api_view(["POST"])
@authentication_classes([CustomerSessionAuthentication])
@permission_classes([AllowAny])
def checkout_shipping_quotes(request):
    """Cotação de frete do carrinho. Peso, medidas e valores vêm do banco; o navegador só manda CEP e itens."""
    denied=_ensure_origin(request)
    if denied: return denied
    account=_auth_customer(request)
    if account is None: return _login_required()
    if _limited('checkout_shipping_quote', request, account): return _too_many()
    data=request.data if isinstance(request.data,dict) else {}
    cep_digits=normalize_cep(data.get('cep'))
    if not cep_digits:
        return Response({"success":False,"error":{"code":"INVALID_CEP","message":"CEP inválido: use 8 números."}}, status=400)
    try:
        _subtotal, order_items = _resolve_items(data.get('items'))
    except _ItemError as e:
        return e.response
    try:
        quote=shipping_quotes.quote_for(account, cep_digits, order_items)
    except shipping_quotes.QuoteError as e:
        return Response({"success":False,"error":{"code":e.code,"message":e.message},"data":{"manualFallback":e.manual_fallback}}, status=e.status)
    return Response({"success":True,"data":shipping_quotes.public_payload(quote)})


@api_view(["POST"])
@authentication_classes([CustomerSessionAuthentication])
@permission_classes([AllowAny])
def checkout_orders(request):
    denied=_ensure_origin(request)
    if denied: return denied
    account=_auth_customer(request)
    if account is None: return _login_required()
    if _limited('checkout_order', request, account): return _too_many()
    data=request.data if isinstance(request.data,dict) else {}
    customer=dict(data.get('customer') or {})
    # Nome e e-mail vêm da conta; o telefone e o destinatário podem vir do formulário.
    customer['email']=account.email
    customer['fullName']=(str(customer.get('fullName') or '').strip() or account.full_name)
    customer['phone']=(str(customer.get('phone') or '').strip() or (account.phone or ''))
    coupon_code=coupons.normalize_code(data.get('couponCode'))
    shipping=(data.get('shippingAddress') or {})
    items=data.get('items') or []
    idempotency_key=(data.get('idempotencyKey') or '').strip()
    pref=data.get('paymentMethodPreference')
    if not idempotency_key or len(idempotency_key) < 8:
        return Response({"success":False,"error":{"code":"INVALID_INPUT","message":"idempotencyKey é obrigatório."}}, status=400)
    if pref not in (None, '', 'PIX'):
        # Cartão desabilitado para novas compras; histórico CARD é preservado no banco.
        return Response({"success":False,"error":{"code":"PAYMENT_METHOD_NOT_ALLOWED","message":"Novas compras aceitam somente PIX."}}, status=400)
    if not customer.get('fullName') or not customer.get('email') or not customer.get('phone'):
        return Response({"success":False,"error":{"code":"INVALID_INPUT","message":"Dados do cliente inválidos."}}, status=400)
    delivery_method=str(data.get('deliveryMethod') or 'SHIPPING').strip().upper()
    if delivery_method not in ('SHIPPING','PICKUP'):
        return Response({"success":False,"error":{"code":"INVALID_INPUT","message":"Forma de entrega inválida."}}, status=400)
    pickup_info=None
    if delivery_method=='PICKUP':
        from apps.shipping import config as ship_config
        pickup_info=ship_config.pickup()
        if not pickup_info['enabled']:
            return Response({"success":False,"error":{"code":"PICKUP_UNAVAILABLE","message":"A retirada na loja não está disponível agora. Escolha a entrega."}}, status=400)
        # Retirada: sem endereço de entrega nem cotação; o frete é zero.
        shipping={}
        data=dict(data); data.pop('shippingQuoteId',None); data.pop('shippingOptionKey',None)
    if delivery_method=='PICKUP':
        cep_digits=None
    elif not shipping.get('cep') or not shipping.get('street') or not shipping.get('number') or not shipping.get('district') or not shipping.get('city') or not shipping.get('state'):
        return Response({"success":False,"error":{"code":"INVALID_INPUT","message":"Endereço inválido."}}, status=400)
    if delivery_method!='PICKUP':
        cep_digits=normalize_cep(shipping.get('cep'))
        if not cep_digits:
            return Response({"success":False,"error":{"code":"INVALID_CEP","message":"CEP inválido: use 8 números."}}, status=400)
        if str(shipping.get('state') or '').strip().upper() not in UFS:
            return Response({"success":False,"error":{"code":"INVALID_INPUT","message":"Estado (UF) inválido."}}, status=400)
        shipping=dict(shipping); shipping['cep']=format_cep(cep_digits); shipping['state']=str(shipping['state']).strip().upper()
    quote_id=str(data.get('shippingQuoteId') or '').strip(); option_key=str(data.get('shippingOptionKey') or '').strip()
    if not isinstance(items,list) or not items:
        return Response({"success":False,"error":{"code":"INVALID_INPUT","message":"Itens inválidos."}}, status=400)
    existing=Order.objects.filter(idempotency_key=idempotency_key).prefetch_related('items').first()
    if existing:
        if existing.customer_id != account.id or existing.status == 'CANCELED':
            return _key_conflict()
        if not _same_checkout(existing, delivery_method, customer, shipping, items, coupon_code, quote_id, option_key):
            # A cliente voltou e mudou algo (ex.: entrega -> retirada): vale a última escolha.
            blocked=_close_previous_pix(existing)
            if blocked: return blocked
        else:
            return Response({"success":True,"data":{"order":_public_order(existing),"idempotent":True,"nextStep":"AWAITING_SHIPPING_QUOTE","message":"Pedido já existia para esta idempotencyKey."}}, status=200)
    # resolve products/variants
    from django.db import transaction
    now=timezone.now()
    try:
        # Qualquer recusa sai daqui como exceção: o pedido anterior só é trocado se o novo for criado.
        with transaction.atomic():
            if existing: _cancel_replaced(existing, now)
            subtotal, order_items = _resolve_items(items)
            coupon=None; discount=0
            if coupon_code:
                coupon, discount = coupons.evaluate(coupon_code, subtotal, account, lock=True)
            chosen=None
            if quote_id or option_key:
                quote, chosen = shipping_quotes.resolve_choice(account, quote_id, option_key, cep_digits, order_items)
            code = _new_order_code()
            order=Order.objects.create(code=code, customer=account, status='AWAITING_SHIPPING', channel='WEB', currency='BRL', subtotal_cents=subtotal, discount_cents=discount, shipping_cents=None, total_cents=None, payment_method='PIX', payment_status='PENDING', customer_note=None, admin_note=None, idempotency_key=idempotency_key,
                                       shipping_recipient_name=customer.get('fullName'), shipping_phone=customer.get('phone'), shipping_cep=shipping.get('cep'), shipping_street=shipping.get('street'), shipping_number=shipping.get('number'), shipping_complement=shipping.get('complement'), shipping_district=shipping.get('district'), shipping_city=shipping.get('city'), shipping_state=(str(shipping.get('state')).upper() if shipping.get('state') else None), shipping_country='BR', created_at=now, updated_at=now)
            for product,variant,unit,qty,size_label in order_items:
                OrderItem.objects.create(order=order, product=product, variant=variant, product_name_snapshot=product.name, sku_snapshot=None, size_snapshot=size_label, color_snapshot=None, unit_price_cents=unit, quantity=qty, line_total_cents=unit*qty, created_at=now, updated_at=now)
            if coupon is not None:
                CouponRedemption.objects.create(coupon=coupon, order=order, customer=account, code_snapshot=coupon.code, discount_cents=discount, created_at=now)
            if pickup_info is not None:
                _attach_pickup(order, now)
            elif chosen is not None:
                _attach_shipping(order, quote, chosen, now)
    except _ItemError as e:
        return e.response
    except (coupons.CouponError, shipping_quotes.QuoteError) as e:
        return Response({"success":False,"error":{"code":e.code,"message":e.message}}, status=e.status)
    except IntegrityError:
        # Corrida na mesma idempotencyKey (MySQL: "Duplicate entry"; SQLite: "UNIQUE constraint").
        existing=Order.objects.filter(idempotency_key=idempotency_key).first()
        if existing:
            return Response({"success":True,"data":{"order":_public_order(existing),"idempotent":True,"nextStep":"AWAITING_SHIPPING_QUOTE","message":"Pedido já existia para esta idempotencyKey."}}, status=200)
        raise
    if order.status == 'PENDING':
        return Response({"success":True,"data":{"order":_public_order(order),"nextStep":"PAYMENT","message":"Pedido criado com o frete escolhido."}}, status=201)
    return Response({"success":True,"data":{"order":_public_order(order),"nextStep":"AWAITING_SHIPPING_QUOTE","message":"Pedido criado. Aguardando cotação de frete pelo administrador."}}, status=201)


def _key_conflict():
    return Response({"success":False,"error":{"code":"IDEMPOTENCY_CONFLICT","message":"Este pedido já foi encerrado. Tente de novo para criar outro."}}, status=409)


def _same_checkout(order, method, customer, shipping, items, coupon_code, quote_id, option_key):
    """O envio repetido é o mesmo pedido? Compara o que a cliente escolheu com o que está gravado."""
    if (method == 'PICKUP') != (order.carrier == 'PICKUP'):
        return False
    try:
        asked=sorted((str(i['externalKey']).strip(), str(i['size']).strip(), int(i['quantity'])) for i in items)
    except (KeyError, TypeError, ValueError):
        return False
    saved=sorted((i.product.external_key if i.product_id else '', i.size_snapshot or '', i.quantity) for i in order.items.select_related('product'))
    used=CouponRedemption.objects.filter(order=order).values_list('code_snapshot', flat=True).first()
    if asked != saved or coupon_code != (used or ''):
        return False
    fields={'fullName':order.shipping_recipient_name, 'phone':order.shipping_phone}
    if any((customer.get(k) or '') != (v or '') for k, v in fields.items()):
        return False
    if method == 'PICKUP':
        return True
    if any((shipping.get(k) or '') != (getattr(order, f'shipping_{k}') or '') for k in ('cep','street','number','complement','district','city','state')):
        return False
    if not (quote_id or option_key):
        return True  # sem frete escolhido agora: mantém o que o pedido já tem
    from apps.shipping.models import Shipment
    sent=Shipment.objects.filter(order=order).first()
    chosen=shipping_quotes.saved_option(order.customer_id, quote_id, option_key)
    return bool(sent and chosen and (sent.provider, sent.service_id, sent.price_cents)
                == (chosen['provider'], str(chosen['service_id'])[:32], int(chosen['price_cents'])))


def _close_previous_pix(order):
    """Encerra o Pix aberto do pedido que vai ser trocado. Devolve a recusa se ele não puder ser trocado."""
    from apps.payments import flow
    if order.status not in ('AWAITING_SHIPPING','PENDING') or order.payment_status == 'PAID' or order.payments.filter(status='PAID').exists():
        return _key_conflict()
    for p in order.payments.filter(status='PENDING'):
        state=flow.shut_at_provider(p)
        if state != 'closed':
            message=("O Pix do pedido anterior acabou de ser pago. Veja em Meus pedidos." if state == 'paid'
                     else "O Pix do pedido anterior ainda está aberto. Aguarde alguns minutos e tente de novo.")
            return Response({"success":False,"error":{"code":"PREVIOUS_ORDER_OPEN","message":message}}, status=409)
        flow.close_locally(p.id, 'CANCELED', 'checkout_changed')
    return None


def _cancel_replaced(previous, now):
    """Cancela o pedido não pago que a cliente trocou e libera a chave dele. Chamar dentro da transação."""
    order=Order.objects.select_for_update().get(id=previous.id)
    if order.status not in ('AWAITING_SHIPPING','PENDING') or order.payments.filter(status__in=['PENDING','PAID']).exists():
        raise _ItemError(_key_conflict())
    order.status='CANCELED'
    order.idempotency_key=None
    order.admin_note=order.admin_note or 'Trocado pela cliente no checkout por um novo pedido.'
    order.updated_at=now
    order.save()


def _attach_pickup(order, now):
    """Retirada na loja física: frete zero e pagamento liberado na hora."""
    order.shipping_cents=0
    order.total_cents=int(order.subtotal_cents)-int(order.discount_cents or 0)
    order.status='PENDING'
    order.carrier='PICKUP'
    order.carrier_name=None
    order.shipping_service='Retirada na loja'
    order.updated_at=now
    order.save()


def _attach_shipping(order, quote, option, now):
    """Grava no pedido o frete escolhido, com o valor da cotação feita pelo servidor."""
    from apps.shipping.deliveries import carrier_code_for
    from apps.shipping.models import Shipment

    price=int(option['price_cents'])
    carrier=carrier_code_for(option['carrier'])
    order.shipping_cents=price
    order.total_cents=int(order.subtotal_cents)-int(order.discount_cents or 0)+price
    order.status='PENDING'
    order.carrier=carrier
    order.carrier_name=option['carrier'][:60] if carrier=='OTHER' else None
    order.shipping_service=option['service'][:60]
    order.updated_at=now
    order.save()
    Shipment.objects.create(order=order, quote=quote, provider=option['provider'], service_id=str(option['service_id'])[:32],
                            carrier_name=option['carrier'][:60], service_name=option['service'][:60], price_cents=price,
                            delivery_days_min=option.get('days_min'), delivery_days_max=option.get('days_max'),
                            package=option.get('package') or {}, created_at=now, updated_at=now)


def _new_order_code():
    # Timestamp + sufixo aleatório: evita colisão de dois pedidos no mesmo segundo.
    return f"MYL-{timezone.now().strftime('%Y%m%d%H%M%S')}-{secrets.token_hex(3).upper()}"


def _public_order(o):
    return {"id":str(o.id),"code":o.code,"deliveryMethod":("PICKUP" if o.carrier=="PICKUP" else "SHIPPING"),"status":o.status,"paymentStatus":o.payment_status,"shippingCents":o.shipping_cents,"totalCents":o.total_cents,"subtotalCents":o.subtotal_cents,"discountCents":o.discount_cents,"currency":o.currency,"paymentMethod":o.payment_method,"createdAt":o.created_at.isoformat() if o.created_at else None}


@api_view(["GET"])
@authentication_classes([CustomerSessionAuthentication])
@permission_classes([AllowAny])
def checkout_order_detail(request, order_id):
    from apps.payments.views import order_for_customer
    o=order_for_customer(request, order_id)
    if not o: return Response({"success":False,"error":{"code":"NOT_FOUND","message":"Order not found."}}, status=404)
    data=_public_order(o); data['canPay']= (o.status != 'AWAITING_SHIPPING' and o.total_cents is not None)
    return Response({"success":True,"data":{"order":data}})


@api_view(["GET"])
@authentication_classes([CustomerSessionAuthentication])
@permission_classes([AllowAny])
def checkout_payment_options(request, order_id):
    from apps.payments.gateways import available_providers
    from apps.payments.views import order_for_customer
    o=order_for_customer(request, order_id, 'items__product')
    if not o: return Response({"success":False,"error":{"code":"NOT_FOUND","message":"Order not found."}}, status=404)
    if o.status == 'AWAITING_SHIPPING' or o.total_cents is None or o.shipping_cents is None:
        return Response({"success":False,"error":{"code":"SHIPPING_REQUIRED","message":"Shipping quote required before payment options."}}, status=409)
    pix_sub=0
    for it in o.items.all():
        p=it.product
        if not p: pix_sub += it.line_total_cents; continue
        pix_sub += (p.price_pix_cents or 0) * it.quantity
    shipping=o.shipping_cents
    discount=int(o.discount_cents or 0)
    return Response({"success":True,"data":{"currency":o.currency,"shippingCents":shipping,"discountCents":discount,"providers":available_providers(),
        "options":{
        "pix":{"available":True,"subtotalCents":pix_sub,"totalCents":pix_sub-discount+shipping},
        # Novas compras somente por PIX; o histórico de pagamentos com cartão continua no banco.
        "card": {"available":False,"reason":"Novas compras aceitam somente PIX."}
    }}})
