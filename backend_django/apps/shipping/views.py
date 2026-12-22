from django.db import transaction
from django.utils import timezone
from rest_framework.decorators import api_view, authentication_classes, permission_classes
from rest_framework.response import Response
from apps.accounts.authentication import AdminSessionAuthentication
from apps.accounts.permissions import IsAdminAuthenticated
from apps.core.security import is_trusted_origin
from apps.orders.models import Order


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


@api_view(["GET"])
@authentication_classes([AdminSessionAuthentication])
@permission_classes([IsAdminAuthenticated])
def admin_orders_awaiting_shipping(request):
    if not _perm(request,'orders:read:awaiting-shipping'): return _forbidden('orders:read:awaiting-shipping')
    items=[]
    for o in Order.objects.filter(status='AWAITING_SHIPPING').order_by('created_at'):
        items.append({"id":str(o.id),"code":o.code,"status":o.status,"subtotalCents":o.subtotal_cents,"shippingCents":o.shipping_cents,"totalCents":o.total_cents,"createdAt":o.created_at.isoformat() if o.created_at else None,"shippingCity":o.shipping_city,"shippingState":o.shipping_state,"shippingCep":o.shipping_cep})
    return Response({"success":True,"data":{"items":items}})


@api_view(["PATCH"])
@authentication_classes([AdminSessionAuthentication])
@permission_classes([IsAdminAuthenticated])
def admin_order_shipping(request, order_id):
    denied=_deny(request)
    if denied: return denied
    if not _perm(request,'shipping:quote'): return _forbidden('shipping:quote')
    data=request.data if isinstance(request.data,dict) else {}
    try:
        shipping_cents=int(data.get('shippingCents'))
    except Exception:
        return Response({"success":False,"error":{"code":"INVALID_INPUT","message":"shippingCents inválido."}}, status=400)
    if shipping_cents < 0 or shipping_cents > 1000000:
        return Response({"success":False,"error":{"code":"INVALID_INPUT","message":"shippingCents inválido."}}, status=400)
    o=Order.objects.filter(id=order_id).first()
    if not o: return Response({"success":False,"error":{"code":"NOT_FOUND","message":"Order not found."}}, status=404)
    if o.status != 'AWAITING_SHIPPING':
        return Response({"success":False,"error":{"code":"INVALID_STATE","message":"Order is not awaiting shipping quote."}}, status=409)
    o.shipping_cents = shipping_cents
    o.total_cents = int(o.subtotal_cents) - int(o.discount_cents or 0) + shipping_cents
    o.status = 'PENDING'
    o.admin_note = f"Frete cotado manualmente: R$ {(shipping_cents/100):.2f}".replace('.',',')
    o.updated_at = timezone.now()
    o.save()
    return Response({"success":True,"data":{"order":{"id":str(o.id),"code":o.code,"status":o.status,"shippingCents":o.shipping_cents,"totalCents":o.total_cents,"subtotalCents":o.subtotal_cents}}})


# ---------------- CEP (público) ----------------
from django.db.models import Q
from rest_framework.permissions import AllowAny

from apps.customers.auth import is_rate_limited
from . import cep as cep_lookup
from . import deliveries as dlv


@api_view(["GET"])
@authentication_classes([])
@permission_classes([AllowAny])
def public_cep(request, cep):
    digits = cep_lookup.normalize_cep(cep)
    if not digits:
        return Response({"success": False, "error": {"code": "INVALID_CEP", "message": "CEP inválido: use 8 números."}}, status=400)
    if is_rate_limited("cep_lookup", request, limit=40, window_seconds=600):
        return Response({"success": False, "error": {"code": "TOO_MANY_REQUESTS", "message": "Muitas consultas de CEP. Aguarde alguns minutos ou preencha o endereço."}}, status=429)
    try:
        address = cep_lookup.lookup(digits)
    except cep_lookup.CepNotFound:
        return Response({"success": False, "error": {"code": "CEP_NOT_FOUND", "message": "CEP não encontrado. Confira os números."}}, status=404)
    except cep_lookup.CepUnavailable:
        return Response({"success": False, "error": {"code": "CEP_UNAVAILABLE", "message": "Não foi possível consultar o CEP agora. Preencha o endereço manualmente."}}, status=503)
    response = Response({"success": True, "data": {"address": address}})
    response["Cache-Control"] = "public, max-age=86400"
    return response


# ---------------- Entregas (painel) ----------------
def _delivery_error(e):
    return Response({"success": False, "error": {"code": e.code, "message": e.message}}, status=e.status)


def _delivery_row(o):
    customer = o.customer.full_name if o.customer_id else (o.shipping_recipient_name or "")
    return {
        "id": str(o.id), "code": o.code, "status": o.status, "paymentStatus": o.payment_status, "customerName": customer,
        "city": o.shipping_city, "state": o.shipping_state, "cep": o.shipping_cep,
        "deliveryStatus": o.delivery_status,
        "phone": o.shipping_phone if o.carrier == "PICKUP" else None,
        "deliveryStatusLabel": dlv.DELIVERY_STATUS.get(o.delivery_status) if o.delivery_status else None,
        "carrierLabel": dlv.carrier_label(o), "service": o.shipping_service, "trackingCode": o.tracking_code,
        "postedAt": o.posted_at.isoformat() if o.posted_at else None,
        "estimatedDeliveryDate": o.estimated_delivery_date.isoformat() if o.estimated_delivery_date else None,
        "late": bool(o.estimated_delivery_date and o.delivery_status not in ("DELIVERED", "RETURNED", "PICKED_UP") and o.estimated_delivery_date < timezone.localdate()),
        "createdAt": o.created_at.isoformat() if o.created_at else None,
    }


DELIVERY_TABS = {
    "pending": Q(status__in=["PAID", "PICKING"]),
    "shipped": Q(status="SHIPPED"),
    "delivered": Q(status="DELIVERED"),
}


@api_view(["GET"])
@authentication_classes([AdminSessionAuthentication])
@permission_classes([IsAdminAuthenticated])
def admin_deliveries(request):
    if not _perm(request, "deliveries:read"): return _forbidden("deliveries:read")
    tab = request.query_params.get("tab") or "pending"
    if tab not in DELIVERY_TABS:
        tab = "pending"
    qs = Order.objects.filter(payment_status="PAID").filter(DELIVERY_TABS[tab]).select_related("customer")
    q = (request.query_params.get("q") or "").strip()[:80]
    if q:
        qs = qs.filter(Q(code__icontains=q) | Q(tracking_code__icontains=q) | Q(customer__full_name__icontains=q) | Q(shipping_recipient_name__icontains=q))
    qs = qs.order_by("created_at" if tab == "pending" else "-updated_at")[:200]
    counts = {k: Order.objects.filter(payment_status="PAID").filter(v).count() for k, v in DELIVERY_TABS.items()}
    response = Response({"success": True, "data": {"items": [_delivery_row(o) for o in qs], "counts": counts, "tab": tab}})
    response["Cache-Control"] = "no-store"
    return response


@api_view(["GET", "PATCH"])
@authentication_classes([AdminSessionAuthentication])
@permission_classes([IsAdminAuthenticated])
def admin_order_delivery(request, order_id):
    o = Order.objects.filter(id=order_id).select_related("customer").first()
    if request.method == "GET":
        if not _perm(request, "deliveries:read"): return _forbidden("deliveries:read")
    else:
        denied = _deny(request)
        if denied: return denied
        if not _perm(request, "deliveries:write"): return _forbidden("deliveries:write")
    if not o: return Response({"success": False, "error": {"code": "NOT_FOUND", "message": "Pedido não encontrado."}}, status=404)
    if request.method == "PATCH":
        data = request.data if isinstance(request.data, dict) else {}
        try:
            dlv.update_details(o, data)
        except dlv.DeliveryError as e:
            return _delivery_error(e)
    payload = dlv.delivery_payload(o, admin=True)
    if o.payment_status != "PAID" or o.status not in dlv.DELIVERABLE_ORDER_STATUS:
        payload["allowedEvents"] = []
    response = Response({"success": True, "data": {"order": _delivery_row(o), "delivery": payload, "carriers": dlv.CARRIERS}})
    response["Cache-Control"] = "no-store"
    return response


@api_view(["POST"])
@authentication_classes([AdminSessionAuthentication])
@permission_classes([IsAdminAuthenticated])
def admin_order_delivery_event(request, order_id):
    denied = _deny(request)
    if denied: return denied
    if not _perm(request, "deliveries:write"): return _forbidden("deliveries:write")
    data = request.data if isinstance(request.data, dict) else {}
    with transaction.atomic():
        o = Order.objects.select_for_update().filter(id=order_id).first()
        if not o: return Response({"success": False, "error": {"code": "NOT_FOUND", "message": "Pedido não encontrado."}}, status=404)
        try:
            dlv.add_event(o, data, actor_name=getattr(request.user, "name", None))
        except dlv.DeliveryError as e:
            return _delivery_error(e)
    o = Order.objects.select_related("customer").get(id=order_id)
    return Response({"success": True, "data": {"order": _delivery_row(o), "delivery": dlv.delivery_payload(o, admin=True)}}, status=201)


# ---------------- Integrações de frete (painel) ----------------
import json
import secrets as _secrets

from django.core.cache import cache
from django.http import HttpResponseRedirect
from django.views.decorators.csrf import csrf_exempt

from . import labels as shipping_labels
from . import tracking as shipping_tracking
from .providers import correios as correios_api
from .providers import melhorenvio as me_api
from .providers import superfrete as sf_api

OAUTH_STATE_KEY = "melhorenvio:oauth-state:{state}"


def _err(code, message, status):
    return Response({"success": False, "error": {"code": code, "message": message}}, status=status)


@api_view(["GET"])
@authentication_classes([AdminSessionAuthentication])
@permission_classes([IsAdminAuthenticated])
def admin_shipping_integrations(request):
    """Situação das integrações. Mostra só nomes de variáveis que faltam, nunca valores."""
    if not _perm(request, "deliveries:read"): return _forbidden("deliveries:read")
    token = me_api._stored_token() if not me_api.env("MELHORENVIO_ACCESS_TOKEN") else None
    data = {
        "melhorEnvio": {
            "environment": me_api.environment(),
            "missingForQuotes": me_api.missing_settings(),
            "missingForLabels": me_api.missing_settings(for_labels=True),
            "connected": me_api.is_connected(),
            "connectionMode": "env_token" if me_api.env("MELHORENVIO_ACCESS_TOKEN") else ("oauth" if token else None),
            "tokenExpiresAt": token.expires_at.isoformat() if token and token.expires_at else None,
            "canConnect": _perm(request, "shipping:integrations") and not me_api.env("MELHORENVIO_ACCESS_TOKEN"),
        },
        "correios": {
            "environment": correios_api.environment(),
            "missing": correios_api.missing_settings(),
            "services": [{"code": c, "name": n} for c, n in correios_api.services()],
        },
    }
    response = Response({"success": True, "data": data})
    response["Cache-Control"] = "no-store"
    return response


@api_view(["POST"])
@authentication_classes([AdminSessionAuthentication])
@permission_classes([IsAdminAuthenticated])
def admin_melhorenvio_authorize(request):
    denied = _deny(request)
    if denied: return denied
    if not _perm(request, "shipping:integrations"): return _forbidden("shipping:integrations")
    state = _secrets.token_urlsafe(24)
    try:
        url = me_api.authorize_url(state)
    except me_api.NotConfigured as e:
        return _err("NOT_CONFIGURED", e.message, 409)
    admin = getattr(request.user, "admin", None)
    cache.set(OAUTH_STATE_KEY.format(state=state), {"adminId": str(getattr(admin, "id", "")), "name": getattr(request.user, "name", "")}, timeout=600)
    return Response({"success": True, "data": {"url": url}})


@api_view(["GET"])
@authentication_classes([AdminSessionAuthentication])
@permission_classes([AllowAny])
def melhorenvio_oauth_callback(request):
    """Retorno do Melhor Envio (MELHORENVIO_REDIRECT_URI). Exige o state emitido e a sessão da mesma administradora."""
    state = str(request.query_params.get("state") or "")
    code = str(request.query_params.get("code") or "")
    saved = cache.get(OAUTH_STATE_KEY.format(state=state)) if state else None
    if saved:
        cache.delete(OAUTH_STATE_KEY.format(state=state))  # uso único
    admin = getattr(getattr(request, "user", None), "admin", None)
    ok = bool(saved and code and admin and str(admin.id) == saved.get("adminId") and getattr(request.user, "role", None) in ("ADMIN",))
    if ok:
        try:
            me_api.exchange_code(code, saved.get("name") or "")
        except me_api.ProviderError:
            ok = False
    return HttpResponseRedirect("/admin/#/shipping-settings?melhorenvio=" + ("conectado" if ok else "erro"))


@csrf_exempt
@api_view(["POST"])
@authentication_classes([])
@permission_classes([AllowAny])
def melhorenvio_webhook(request):
    raw = request.body or b""
    if len(raw) > 64 * 1024 or not me_api.verify_webhook(raw, request.headers.get("X-ME-Signature", "")):
        return _err("INVALID_SIGNATURE", "Assinatura inválida.", 401)
    try:
        payload = json.loads(raw.decode("utf-8"))
    except (ValueError, UnicodeDecodeError):
        return _err("INVALID_INPUT", "Corpo inválido.", 400)
    shipping_tracking.handle_me_webhook(payload)
    return Response({"success": True})


def _label_action(request, order_id, fn):
    denied = _deny(request)
    if denied: return denied
    if not _perm(request, "shipping:labels"): return _forbidden("shipping:labels")
    try:
        result = fn()
    except shipping_labels.LabelError as e:
        return _err(e.code, e.message, e.status)
    o = Order.objects.select_related("customer").get(id=order_id)
    data = {"order": _delivery_row(o), "delivery": dlv.delivery_payload(o, admin=True)}
    if isinstance(result, str):
        data["url"] = result
    return Response({"success": True, "data": data})


@api_view(["POST", "DELETE"])
@authentication_classes([AdminSessionAuthentication])
@permission_classes([IsAdminAuthenticated])
def admin_shipment_label(request, order_id):
    """POST: coloca a etiqueta no carrinho do Melhor Envio. DELETE: tira do carrinho (antes de pagar)."""
    data = request.data if isinstance(request.data, dict) else {}
    if request.method == "DELETE":
        return _label_action(request, order_id, lambda: shipping_labels.remove_from_cart(order_id))
    return _label_action(request, order_id, lambda: shipping_labels.prepare(
        order_id, recipient_document=data.get("recipientDocument"), invoice_key=data.get("invoiceKey")))


@api_view(["POST"])
@authentication_classes([AdminSessionAuthentication])
@permission_classes([IsAdminAuthenticated])
def admin_shipment_label_purchase(request, order_id):
    data = request.data if isinstance(request.data, dict) else {}
    try:
        confirm = int(data.get("confirmPriceCents"))
    except (TypeError, ValueError):
        return _err("PRICE_CONFIRMATION", "Confirme o valor da etiqueta.", 400)
    if data.get("confirm") is not True:
        return _err("PRICE_CONFIRMATION", "A compra precisa de confirmação.", 400)
    return _label_action(request, order_id, lambda: shipping_labels.purchase(order_id, confirm_price_cents=confirm))


@api_view(["POST"])
@authentication_classes([AdminSessionAuthentication])
@permission_classes([IsAdminAuthenticated])
def admin_shipment_label_print(request, order_id):
    return _label_action(request, order_id, lambda: shipping_labels.print_url(order_id))


@api_view(["POST"])
@authentication_classes([AdminSessionAuthentication])
@permission_classes([IsAdminAuthenticated])
def admin_shipment_tracking_sync(request, order_id):
    denied = _deny(request)
    if denied: return denied
    if not _perm(request, "deliveries:write"): return _forbidden("deliveries:write")
    throttle = f"tracking-sync:{order_id}"
    if not cache.add(throttle, 1, timeout=int(shipping_tracking.SYNC_INTERVAL.total_seconds())):
        return _err("TOO_SOON", "O rastreio foi consultado há pouco. Tente de novo em alguns minutos.", 429)
    try:
        changed = shipping_tracking.sync_order(order_id)
    except shipping_tracking.TrackingError as e:
        if e.code != "TOO_SOON":
            cache.delete(throttle)
        return _err(e.code, e.message, e.status)
    o = Order.objects.select_related("customer").get(id=order_id)
    return Response({"success": True, "data": {"changed": changed, "order": _delivery_row(o), "delivery": dlv.delivery_payload(o, admin=True)}})


# ---------------------------------------------------------------------------
# Entregas › Configurações (somente ADMIN). Segredos nunca voltam ao navegador.
# ---------------------------------------------------------------------------
from . import config as ship_config  # noqa: E402

STORE_KEYS = {
    "originCep": "origin_cep", "senderName": "sender_name", "senderPhone": "sender_phone", "senderEmail": "sender_email",
    "senderDocument": "sender_document", "senderCompanyDocument": "sender_company_document",
    "senderStateRegister": "sender_state_register", "senderAddress": "sender_address", "senderNumber": "sender_number",
    "senderComplement": "sender_complement", "senderDistrict": "sender_district", "senderCity": "sender_city",
    "senderState": "sender_state", "packageWeightGrams": "package_weight_grams", "packageLengthCm": "package_length_cm",
    "packageWidthCm": "package_width_cm", "packageHeightCm": "package_height_cm",
    "declaredValueMode": "declared_value_mode", "declaredValueCents": "declared_value_cents",
    "pickupEnabled": "pickup_enabled", "pickupAddress": "pickup_address", "pickupHours": "pickup_hours",
    "pickupNotes": "pickup_notes",
}
INTEGRATION_KEYS = {
    ship_config.MELHOR_ENVIO: {"environment": "environment", "clientId": "client_id", "redirectUri": "redirect_uri", "userAgent": "user_agent"},
    ship_config.CORREIOS: {"environment": "environment", "username": "username", "postcard": "postcard", "contract": "contract", "dr": "dr", "services": "services"},
    ship_config.SUPERFRETE: {"environment": "environment", "userAgent": "user_agent", "services": "services"},
}
SCOPE_PATHS = {"melhorenvio": ship_config.MELHOR_ENVIO, "correios": ship_config.CORREIOS, "superfrete": ship_config.SUPERFRETE}
TEST_THROTTLE_KEY = "shipping:settings:test:{scope}"


def _env_values(scope, keys):
    """Valores não secretos vindos das variáveis de ambiente (para o painel mostrar a origem)."""
    import os

    out = {}
    for camel, field in keys.items():
        name = ship_config.BY_FIELD.get((scope, field))
        if name and (os.environ.get(name) or "").strip():
            out[camel] = os.environ[name].strip()
    return out


def _row_meta(entry_row):
    if not entry_row:
        return {"updatedAt": None, "updatedBy": None, "lastCheckAt": None, "lastCheckOk": None, "lastCheckMessage": ""}
    return {
        "updatedAt": entry_row.updated_at.isoformat() if entry_row.updated_at else None,
        "updatedBy": entry_row.updated_by_name or None,
        "lastCheckAt": entry_row.last_check_at.isoformat() if entry_row.last_check_at else None,
        "lastCheckOk": entry_row.last_check_ok,
        "lastCheckMessage": entry_row.last_check_message or "",
    }


def _secret_state(scope, field):
    name = ship_config.BY_FIELD[(scope, field)]
    panel = ship_config._panel_value(scope, field)
    src = ship_config.source(name)
    return {"set": bool(src), "source": src, "hint": ship_config.secret_hint(panel) if src == "panel" else ("••••" if src else None)}


def _settings_payload():
    from apps.payments import provider_settings as crypto

    from .models import ShippingSetting

    rows = {r.scope: r for r in ShippingSetting.objects.all()}
    store_row = rows.get(ship_config.STORE)
    store_values = dict(store_row.values or {}) if store_row else {}
    store = {
        "values": {camel: store_values.get(field) for camel, field in STORE_KEYS.items()},
        "envValues": _env_values(ship_config.STORE, STORE_KEYS),
        "declaredModes": ship_config.DECLARED_MODES,
        **_row_meta(store_row),
    }

    def integration(scope, module, extra):
        row = rows.get(scope)
        values = dict(row.values or {}) if row else {}
        missing = module.missing_settings()
        enabled = row.enabled if row else True
        return {
            "enabled": enabled,
            "configured": not missing,
            "active": enabled and not missing,
            "environment": module.environment(),
            "values": {camel: values.get(field) for camel, field in INTEGRATION_KEYS[scope].items()},
            "envValues": _env_values(scope, INTEGRATION_KEYS[scope]),
            "secrets": {camel: _secret_state(scope, field) for camel, field in ship_config.SECRET_FIELDS[scope].items()},
            "missing": [ship_config.label(n) for n in missing],
            **_row_meta(row),
            **extra,
        }

    fixed = me_api.env("MELHORENVIO_ACCESS_TOKEN")
    token = me_api._stored_token() if not fixed else None
    me = integration(ship_config.MELHOR_ENVIO, me_api, {
        "missingForLabels": [ship_config.label(n) for n in me_api.missing_settings(for_labels=True) if n not in me_api.missing_settings()],
        "connected": me_api.is_connected(),
        "connectionMode": "env_token" if fixed else ("oauth" if token else None),
        "tokenExpiresAt": token.expires_at.isoformat() if token and token.expires_at else None,
    })
    co = integration(ship_config.CORREIOS, correios_api, {})
    sf = integration(ship_config.SUPERFRETE, sf_api, {
        "missingForLabels": [ship_config.label(n) for n in sf_api.missing_settings(for_labels=True) if n not in sf_api.missing_settings()],
        "token": {"set": bool(sf_api.token_hint()), "hint": sf_api.token_hint(), "envName": sf_api.TOKEN_ENV[sf_api.environment()]},
        "webhook": {"secretSet": bool(sf_api.webhook_secret()), "envName": sf_api.WEBHOOK_SECRET_ENV[sf_api.environment()],
                    "path": "/api/v1/shipping/superfrete/webhook",
                    "events": ["order.created", "order.released", "order.generated", "order.posted", "order.delivered", "order.cancelled", "tracking.updated"]},
        "defaultServices": sf_api.DEFAULT_SERVICES,
    })
    return {"store": store, "superfrete": sf, "melhorEnvio": me, "correios": co, "encryptionReady": crypto.encryption_ready()}


def _settings_guard(request, write):
    if write:
        denied = _deny(request)
        if denied:
            return denied
    if not _perm(request, "shipping:integrations"):
        return _forbidden("shipping:integrations")
    return None


def _no_store(response):
    response["Cache-Control"] = "no-store"
    return response


@api_view(["GET"])
@authentication_classes([AdminSessionAuthentication])
@permission_classes([IsAdminAuthenticated])
def admin_shipping_settings(request):
    blocked = _settings_guard(request, write=False)
    if blocked:
        return blocked
    return _no_store(Response({"success": True, "data": _settings_payload()}))


@api_view(["PUT"])
@authentication_classes([AdminSessionAuthentication])
@permission_classes([IsAdminAuthenticated])
def admin_shipping_settings_store(request):
    blocked = _settings_guard(request, write=True)
    if blocked:
        return blocked
    data = request.data if isinstance(request.data, dict) else {}
    try:
        ship_config.save_store(data, getattr(request.user, "name", ""))
    except ship_config.SettingsError as e:
        return Response({"success": False, "error": {"code": "INVALID_SETTING", "field": e.field, "message": e.message}}, status=400)
    return _no_store(Response({"success": True, "data": _settings_payload()}))


@api_view(["PUT"])
@authentication_classes([AdminSessionAuthentication])
@permission_classes([IsAdminAuthenticated])
def admin_shipping_settings_integration(request, provider):
    blocked = _settings_guard(request, write=True)
    if blocked:
        return blocked
    scope = SCOPE_PATHS.get(provider)
    if not scope:
        return _err("NOT_FOUND", "Integração desconhecida.", 404)
    data = request.data if isinstance(request.data, dict) else {}
    try:
        ship_config.save_integration(scope, data, getattr(request.user, "name", ""))
    except ship_config.SettingsError as e:
        return Response({"success": False, "error": {"code": "INVALID_SETTING", "field": e.field, "message": e.message}}, status=400)
    return _no_store(Response({"success": True, "data": _settings_payload()}))


def _sample_items():
    pkg = ship_config.default_package() or {"weight_grams": 300, "length_cm": 20, "width_cm": 15, "height_cm": 5}
    return [{"id": "teste-conexao", "name": "Teste", "size": "U", "unit_cents": 10000, "quantity": 1, **pkg}]


def _run_test(scope):
    """Cota um pacote de exemplo do CEP de origem para ele mesmo. Não compra nada."""
    from .providers.base import NotConfigured, ProviderError, Unauthorized

    module = {ship_config.MELHOR_ENVIO: me_api, ship_config.SUPERFRETE: sf_api}.get(scope, correios_api)
    name = {me_api: "Melhor Envio", sf_api: "SuperFrete"}.get(module, "Correios")
    missing = module.missing_settings()
    if missing:
        return False, "Configuração incompleta. Falta: " + ", ".join(ship_config.label(n) for n in missing) + "."
    try:
        if module is correios_api:
            correios_api._token(force=True)
        options = module.quote(cep_lookup.normalize_cep(ship_config.get("STORE_ORIGIN_CEP")), _sample_items())
    except Unauthorized:
        return False, f"Credencial recusada pelo {name}. Confira os dados de acesso e o ambiente escolhido."
    except NotConfigured as e:
        return False, e.message
    except ProviderError as e:
        detail = f" Detalhe: {e.detail}" if e.detail else ""
        return False, f"{e.message}{detail}"
    if not options:
        hint = " Confira os serviços e se as APIs Preço e Prazo estão liberadas no contrato." if module is correios_api else ""
        return False, f"Acesso aceito, mas nenhum serviço devolveu preço e prazo.{hint}"
    return True, f"Conexão validada: {len(options)} serviço(s) cotado(s) para um pacote de exemplo."


@api_view(["POST"])
@authentication_classes([AdminSessionAuthentication])
@permission_classes([IsAdminAuthenticated])
def admin_shipping_settings_test(request, provider):
    blocked = _settings_guard(request, write=True)
    if blocked:
        return blocked
    scope = SCOPE_PATHS.get(provider)
    if not scope:
        return _err("NOT_FOUND", "Integração desconhecida.", 404)
    if not cache.add(TEST_THROTTLE_KEY.format(scope=scope), 1, timeout=15):
        return _err("RATE_LIMITED", "Aguarde alguns segundos antes de testar de novo.", 429)
    ok, message = _run_test(scope)
    ship_config.record_check(scope, ok, message)
    return _no_store(Response({"success": True, "data": {"ok": ok, "message": ship_config.scrub(message), "settings": _settings_payload()}}))



# ---------------------------------------------------------------------------
# SuperFrete: webhook público, conta (saldo) e envios para o painel.
# ---------------------------------------------------------------------------
@csrf_exempt
@api_view(["POST"])
@authentication_classes([])
@permission_classes([AllowAny])
def superfrete_webhook(request):
    """Recebe eventos da SuperFrete. Só aceita corpo assinado (X-ME-Signature, HMAC-SHA256 hex)."""
    raw = request.body or b""
    if len(raw) > 64 * 1024 or not sf_api.verify_webhook(raw, request.headers.get("X-ME-Signature", "")):
        return _err("INVALID_SIGNATURE", "Assinatura inválida.", 401)
    try:
        payload = json.loads(raw.decode("utf-8"))
    except (ValueError, UnicodeDecodeError):
        return _err("INVALID_INPUT", "Corpo inválido.", 400)
    result = shipping_tracking.handle_sf_webhook(payload)
    return Response({"success": True, "data": {"result": result}})


@api_view(["GET"])
@authentication_classes([AdminSessionAuthentication])
@permission_classes([IsAdminAuthenticated])
def admin_superfrete_account(request):
    """Situação da conexão e saldo da carteira (quando a API informa). Nunca devolve o token."""
    if not _perm(request, "deliveries:read"): return _forbidden("deliveries:read")
    from .providers.base import ProviderError, Unauthorized

    data = {"enabled": ship_config.enabled(ship_config.SUPERFRETE), "environment": sf_api.environment(),
            "configured": sf_api.is_configured(),
            "missing": [ship_config.label(n) for n in sf_api.missing_settings()],
            "connection": "not_configured", "account": None, "message": None}
    if sf_api.missing_settings():
        return _no_store(Response({"success": True, "data": data}))
    if not cache.add("superfrete:account:throttle", 1, timeout=5):
        cached = cache.get("superfrete:account:last")
        if cached:
            return _no_store(Response({"success": True, "data": cached}))
    try:
        data["account"] = sf_api.account()
        data["connection"] = "ok"
        balance = data["account"].get("balanceCents")
        if balance is not None and balance <= 0:
            data["message"] = "Carteira SuperFrete sem saldo: recarregue antes de pagar etiquetas."
    except Unauthorized:
        data["connection"], data["message"] = "unauthorized", "A SuperFrete recusou o token deste ambiente."
    except ProviderError as e:
        data["connection"], data["message"] = "unavailable", ship_config.scrub(e.message)
    cache.set("superfrete:account:last", data, 60)
    return _no_store(Response({"success": True, "data": data}))


SHIPMENT_FILTERS = {
    "awaiting": "Pagos aguardando etiqueta",
    "in_progress": "Etiqueta criada ou paga, ainda não enviada",
    "errors": "Com falha na última tentativa",
    "history": "Histórico de envios",
}


@api_view(["GET"])
@authentication_classes([AdminSessionAuthentication])
@permission_classes([IsAdminAuthenticated])
def admin_shipments(request):
    """Envios pela SuperFrete por situação: aguardando etiqueta, em andamento, com falha e histórico."""
    if not _perm(request, "deliveries:read"): return _forbidden("deliveries:read")
    from .models import Shipment, ShippingWebhookEvent

    kind = str(request.query_params.get("filter") or "awaiting")
    if kind not in SHIPMENT_FILTERS:
        return _err("INVALID_INPUT", "Filtro inválido.", 400)
    qs = Shipment.objects.select_related("order").exclude(order__carrier="PICKUP")
    if kind == "awaiting":
        qs = qs.filter(provider=sf_api.PROVIDER, label_status__in=("NONE", "CANCELED"), order__payment_status="PAID",
                       order__status__in=("PAID", "PICKING")).order_by("order__created_at")
    elif kind == "in_progress":
        qs = qs.filter(provider=sf_api.PROVIDER, label_status__in=("IN_CART", "PURCHASED", "GENERATED"),
                       order__status__in=("PAID", "PICKING")).order_by("order__created_at")
    elif kind == "errors":
        qs = qs.filter(provider=sf_api.PROVIDER).exclude(last_error__isnull=True).exclude(last_error="").order_by("-updated_at")
    else:
        qs = qs.order_by("-updated_at")
    rows = list(qs[:100])
    last_events = {}
    ids = [r.provider_order_id for r in rows if r.provider_order_id]
    for ev in ShippingWebhookEvent.objects.filter(provider_order_id__in=ids).order_by("received_at"):
        last_events[ev.provider_order_id] = {"event": ev.event, "at": ev.received_at.isoformat()}
    items = [{
        "orderId": str(r.order_id), "code": r.order.code, "orderStatus": r.order.status,
        "paymentStatus": r.order.payment_status, "provider": r.provider,
        "providerLabel": dlv.PROVIDER_LABELS.get(r.provider, r.provider),
        "carrier": r.carrier_name, "service": r.service_name, "priceCents": r.price_cents,
        "labelStatus": r.label_status, "labelStatusLabel": dlv.LABEL_STATUS.get(r.label_status, r.label_status),
        "labelPriceCents": r.label_price_cents, "trackingCode": r.order.tracking_code,
        "deliveryStatus": r.order.delivery_status,
        "deliveryStatusLabel": dlv.DELIVERY_STATUS.get(r.order.delivery_status) if r.order.delivery_status else None,
        "lastError": r.last_error, "lastWebhook": last_events.get(r.provider_order_id),
        "city": r.order.shipping_city, "state": r.order.shipping_state,
        "createdAt": r.order.created_at.isoformat() if r.order.created_at else None,
        "updatedAt": r.updated_at.isoformat() if r.updated_at else None,
    } for r in rows]
    return _no_store(Response({"success": True, "data": {"filter": kind, "filters": SHIPMENT_FILTERS, "items": items}}))
