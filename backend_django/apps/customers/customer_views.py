from django.db import IntegrityError, transaction
from datetime import timedelta
from django.utils import timezone
from rest_framework.decorators import api_view, authentication_classes, permission_classes
from rest_framework.permissions import AllowAny
from rest_framework.response import Response

from apps.core.security import is_trusted_origin
from django.conf import settings

from django.db import IntegrityError

from apps.orders.events import STATUS_LABELS, timeline as order_timeline, progress as order_progress


def _status_label(o):
    """Na retirada na loja, as etapas falam de retirada, não de entrega."""
    if o.carrier == "PICKUP":
        if o.delivery_status == "READY_FOR_PICKUP":
            return "Pronto para retirada"
        if o.status == "DELIVERED":
            return "Retirado na loja"
        if o.status == "PENDING":
            return "Aguardando o pagamento"
    return STATUS_LABELS.get(o.status, o.status)
from apps.shipping.deliveries import delivery_payload
from .models import Customer, Address, CustomerCredential, Favorite
from apps.accounts.unified_login import admin_from_request, can_open_panel, set_admin_cookie, start_store_session
from .auth import (
    hash_customer_password,
    verify_customer_password,
    create_customer_session,
    revoke_customer_session,
    revoke_all_customer_sessions,
    is_rate_limited,
    reset_rate_limit,
    CustomerSessionAuthentication,
)


def _normalize_email(value):
    return str(value or "").strip().lower()


def _json_body(request):
    data = request.data
    return data if isinstance(data, dict) else {}


def _customer_payload(customer: Customer):
    return {
        "id": str(customer.id),
        "fullName": customer.full_name,
        "email": customer.email,
        "phone": customer.phone,
        "role": "CLIENTE",
        "createdAt": customer.created_at.isoformat() if customer.created_at else None,
    }


def _admin_with_password(email, password):
    from apps.accounts.models import AdminUser
    from apps.accounts.security import verify_password
    admin = AdminUser.objects.filter(email=email, is_active=True).first() if email and password else None
    return admin if admin and verify_password(password, admin.password_hash or "") else None


def _set_customer_cookie(response, token):
    response.set_cookie(
        settings.CUSTOMER_SESSION_COOKIE,
        token,
        max_age=int(getattr(settings, "CUSTOMER_SESSION_TTL_SECONDS", 60 * 60 * 24 * 7)),
        httponly=True,
        secure=settings.SESSION_COOKIE_SECURE,
        samesite=settings.SESSION_COOKIE_SAMESITE,
        path="/",
    )
    return response


def _clear_customer_cookie(response):
    response.delete_cookie(settings.CUSTOMER_SESSION_COOKIE, path="/")
    return response


def _address_payload(a: Address):
    return {
        "id": str(a.id),
        "label": a.label,
        "recipientName": a.recipient_name,
        "phone": a.phone,
        "cep": a.cep,
        "street": a.street,
        "number": a.number,
        "complement": a.complement,
        "district": a.district,
        "city": a.city,
        "state": a.state,
        "country": a.country,
        "isDefault": a.is_default,
    }


def _deny_origin():
    return Response({"success": False, "error": {"code": "FORBIDDEN", "message": "Origem não confiável."}}, status=403)


def _auth_required():
    return Response({"success": False, "error": {"code": "UNAUTHORIZED", "message": "Não autenticado."}}, status=401)


def _too_many_requests():
    return Response({"success": False, "error": {"code": "TOO_MANY_REQUESTS", "message": "Muitas tentativas. Aguarde alguns minutos e tente novamente."}}, status=429)


def _get_auth_customer(request):
    principal = getattr(request, "user", None)
    customer = getattr(principal, "customer", None)
    session = getattr(principal, "session", None)
    return customer, session


@api_view(["POST"])
@permission_classes([AllowAny])
def register(request):
    if not is_trusted_origin(request):
        return _deny_origin()
    body = _json_body(request)
    full_name = str(body.get("fullName") or "").strip()
    email = _normalize_email(body.get("email"))
    password = str(body.get("password") or "")
    confirm = str(body.get("confirmPassword") or "")

    if is_rate_limited(
        "customer_register",
        request,
        email=email,
        limit=int(getattr(settings, "CUSTOMER_REGISTER_RATE_LIMIT", 8)),
        window_seconds=int(getattr(settings, "CUSTOMER_REGISTER_RATE_WINDOW_SECONDS", 600)),
    ):
        return _too_many_requests()

    if len(full_name) < 2:
        return Response({"success": False, "error": {"code": "VALIDATION_ERROR", "message": "Informe seu nome completo."}}, status=400)
    if not email or "@" not in email:
        return Response({"success": False, "error": {"code": "VALIDATION_ERROR", "message": "Informe um e-mail válido."}}, status=400)
    if len(password) < 8:
        return Response({"success": False, "error": {"code": "VALIDATION_ERROR", "message": "A senha deve ter no mínimo 8 caracteres."}}, status=400)
    if password != confirm:
        return Response({"success": False, "error": {"code": "VALIDATION_ERROR", "message": "A confirmação de senha não confere."}}, status=400)

    existing = Customer.objects.filter(email=email).first()
    if existing:
        # Security: do not auto-link credentials to an existing customer account by email alone.
        # Existing customer may have been created by admin/checkout; ownership verification is required.
        return Response({"success": False, "error": {"code": "ACCOUNT_CLAIM_REQUIRED", "message": "Já existe um cadastro com este e-mail. Para proteger sua conta, conclua a verificação de titularidade com o suporte antes de criar o acesso."}}, status=409)

    now = timezone.now()
    try:
        with transaction.atomic():
            # Papel CLIENTE atribuido exclusivamente pelo backend.
            customer = Customer.objects.create(
                full_name=full_name,
                email=email,
                phone=None,
                is_active=True,
                created_at=now,
                updated_at=now,
            )
            CustomerCredential.objects.create(
                customer=customer,
                password_hash=hash_customer_password(password),
                is_active=True,
                password_updated_at=now,
                last_login_at=None,
                failed_login_count=0,
                locked_until=None,
                created_at=now,
                updated_at=now,
            )
    except IntegrityError:
        return Response({"success": False, "error": {"code": "CONFLICT", "message": "Não foi possível concluir o cadastro com este e-mail."}}, status=409)

    session, token = create_customer_session(customer, request=request)
    reset_rate_limit("customer_register", request, email=email)
    resp = Response({"success": True, "data": {"customer": _customer_payload(customer)}}, status=201)
    return _set_customer_cookie(resp, token)


@api_view(["POST"])
@permission_classes([AllowAny])
def login(request):
    if not is_trusted_origin(request):
        return _deny_origin()
    body = _json_body(request)
    email = _normalize_email(body.get("email"))
    password = str(body.get("password") or "")

    if is_rate_limited(
        "customer_login",
        request,
        email=email,
        limit=int(getattr(settings, "CUSTOMER_LOGIN_RATE_LIMIT", 10)),
        window_seconds=int(getattr(settings, "CUSTOMER_LOGIN_RATE_WINDOW_SECONDS", 300)),
    ):
        return _too_many_requests()

    customer = Customer.objects.filter(email=email, is_active=True).first()
    credential = None
    if customer:
        credential = CustomerCredential.objects.filter(customer_id=customer.id).first()

    now = timezone.now()
    generic_error = Response({"success": False, "error": {"code": "UNAUTHORIZED", "message": "E-mail ou senha inválidos."}}, status=401)

    # Login único: se o e-mail e a senha são de uma conta do painel, entra nos dois lugares.
    admin = _admin_with_password(email, password)
    if admin:
        reset_rate_limit("customer_login", request, email=email)
        resp = Response()
        linked = start_store_session(resp, admin, request)
        if linked is None:
            return generic_error
        set_admin_cookie(resp, admin)
        resp.data = {"success": True, "data": {"customer": {**_customer_payload(linked), "canAccessAdminPanel": can_open_panel(admin)}}}
        return resp

    if not customer or not credential or not credential.is_active:
        return generic_error

    if credential.locked_until and credential.locked_until > now:
        return _too_many_requests()

    valid = verify_customer_password(password, credential.password_hash or "")
    if not valid:
        failed = int(credential.failed_login_count or 0) + 1
        updates = {"failed_login_count": failed, "updated_at": now}
        # Progressive temporary lock (local protection). Keeps response generic.
        if failed >= 10:
            updates["locked_until"] = now + timedelta(minutes=15)
            updates["failed_login_count"] = 0
        CustomerCredential.objects.filter(id=credential.id).update(**updates)
        return generic_error

    CustomerCredential.objects.filter(id=credential.id).update(
        failed_login_count=0,
        locked_until=None,
        last_login_at=now,
        updated_at=now,
    )
    session, token = create_customer_session(customer, request=request)
    reset_rate_limit("customer_login", request, email=email)
    resp = Response({"success": True, "data": {"customer": {**_customer_payload(customer), "canAccessAdminPanel": False}}})
    # Outra pessoa entrou neste navegador: a sessão do painel que havia aqui é encerrada.
    if request.COOKIES.get(settings.ADMIN_SESSION_COOKIE):
        resp.delete_cookie(settings.ADMIN_SESSION_COOKIE, path="/")
    return _set_customer_cookie(resp, token)


@api_view(["GET"])
@authentication_classes([CustomerSessionAuthentication])
@permission_classes([AllowAny])
def me(request):
    customer, _session = _get_auth_customer(request)
    if not customer:
        return _auth_required()
    admin = admin_from_request(request)
    payload = _customer_payload(customer)
    # O botão do painel só aparece para a conta do painel com o mesmo e-mail.
    payload["canAccessAdminPanel"] = bool(admin and admin.email == customer.email and can_open_panel(admin))
    return Response({"success": True, "data": {"customer": payload}})


@api_view(["POST"])
@authentication_classes([CustomerSessionAuthentication])
@permission_classes([AllowAny])
def logout(request):
    if not is_trusted_origin(request):
        return _deny_origin()
    _customer, session = _get_auth_customer(request)
    if session:
        revoke_customer_session(session.id)
    resp = Response({"success": True, "data": {"ok": True}})
    # Sair da loja também sai do painel neste navegador.
    resp.delete_cookie(settings.ADMIN_SESSION_COOKIE, path="/")
    return _clear_customer_cookie(resp)


@api_view(["PATCH"])
@authentication_classes([CustomerSessionAuthentication])
@permission_classes([AllowAny])
def update_profile(request):
    if not is_trusted_origin(request):
        return _deny_origin()
    customer, _session = _get_auth_customer(request)
    if not customer:
        return _auth_required()
    body = _json_body(request)
    full_name = str(body.get("fullName") or customer.full_name).strip()
    email = _normalize_email(body.get("email") or customer.email)
    phone = str(body.get("phone") or "").strip() or None
    if len(full_name) < 2:
        return Response({"success": False, "error": {"code": "VALIDATION_ERROR", "message": "Informe seu nome completo."}}, status=400)
    if not email or "@" not in email:
        return Response({"success": False, "error": {"code": "VALIDATION_ERROR", "message": "Informe um e-mail válido."}}, status=400)
    if Customer.objects.filter(email=email).exclude(id=customer.id).exists():
        return Response({"success": False, "error": {"code": "CONFLICT", "message": "Este e-mail já está em uso."}}, status=409)
    Customer.objects.filter(id=customer.id).update(full_name=full_name, email=email, phone=phone, updated_at=timezone.now())
    customer.refresh_from_db()
    return Response({"success": True, "data": {"customer": _customer_payload(customer)}})


@api_view(["POST"])
@authentication_classes([CustomerSessionAuthentication])
@permission_classes([AllowAny])
def change_password(request):
    if not is_trusted_origin(request):
        return _deny_origin()
    customer, session = _get_auth_customer(request)
    if not customer:
        return _auth_required()
    body = _json_body(request)
    current = str(body.get("currentPassword") or "")
    new = str(body.get("newPassword") or "")
    confirm = str(body.get("confirmPassword") or "")

    credential = CustomerCredential.objects.filter(customer_id=customer.id, is_active=True).first()
    if not credential or not verify_customer_password(current, credential.password_hash or ""):
        return Response({"success": False, "error": {"code": "UNAUTHORIZED", "message": "Senha atual inválida."}}, status=401)
    if len(new) < 8:
        return Response({"success": False, "error": {"code": "VALIDATION_ERROR", "message": "A nova senha deve ter no mínimo 8 caracteres."}}, status=400)
    if new != confirm:
        return Response({"success": False, "error": {"code": "VALIDATION_ERROR", "message": "A confirmação de senha não confere."}}, status=400)
    now = timezone.now()
    CustomerCredential.objects.filter(id=credential.id).update(
        password_hash=hash_customer_password(new),
        password_updated_at=now,
        failed_login_count=0,
        locked_until=None,
        updated_at=now,
    )
    # Revoke other sessions after password change; keep current session active.
    revoke_all_customer_sessions(customer.id, except_session_id=getattr(session, "id", None))
    return Response({"success": True, "data": {"ok": True}})


@api_view(["GET", "POST"])
@authentication_classes([CustomerSessionAuthentication])
@permission_classes([AllowAny])
def addresses(request):
    customer, _session = _get_auth_customer(request)
    if not customer:
        return _auth_required()
    if request.method == "GET":
        items = [_address_payload(a) for a in Address.objects.filter(customer_id=customer.id).order_by("-is_default", "-created_at")]
        return Response({"success": True, "data": {"items": items}})

    if not is_trusted_origin(request):
        return _deny_origin()
    body = _json_body(request)
    required = ["cep", "street", "number", "district", "city", "state"]
    missing = [k for k in required if not str(body.get(k) or "").strip()]
    if missing:
        return Response({"success": False, "error": {"code": "VALIDATION_ERROR", "message": "Preencha os campos obrigatórios do endereço."}}, status=400)
    now = timezone.now()
    is_default = bool(body.get("isDefault"))
    if is_default:
        Address.objects.filter(customer_id=customer.id, is_default=True).update(is_default=False, updated_at=now)
    addr = Address.objects.create(
        customer_id=customer.id,
        label=str(body.get("label") or "").strip() or None,
        recipient_name=str(body.get("recipientName") or "").strip() or None,
        phone=str(body.get("phone") or "").strip() or None,
        cep=str(body.get("cep") or "").strip(),
        street=str(body.get("street") or "").strip(),
        number=str(body.get("number") or "").strip(),
        complement=str(body.get("complement") or "").strip() or None,
        district=str(body.get("district") or "").strip(),
        city=str(body.get("city") or "").strip(),
        state=str(body.get("state") or "").strip(),
        country="BR",
        is_default=is_default,
        created_at=now, updated_at=now,
    )
    return Response({"success": True, "data": {"address": _address_payload(addr)}}, status=201)


@api_view(["PATCH", "DELETE"])
@authentication_classes([CustomerSessionAuthentication])
@permission_classes([AllowAny])
def address_detail(request, address_id):
    customer, _session = _get_auth_customer(request)
    if not customer:
        return _auth_required()
    if not is_trusted_origin(request):
        return _deny_origin()
    addr = Address.objects.filter(id=address_id, customer_id=customer.id).first()
    if not addr:
        return Response({"success": False, "error": {"code": "NOT_FOUND", "message": "Endereço não encontrado."}}, status=404)
    if request.method == "DELETE":
        addr.delete()
        return Response({"success": True, "data": {"ok": True}})

    body = _json_body(request)
    updates = {}
    mapping = {"label":"label","recipientName":"recipient_name","phone":"phone","cep":"cep","street":"street","number":"number","complement":"complement","district":"district","city":"city","state":"state"}
    for src,dst in mapping.items():
        if src in body:
            val = str(body.get(src) or "").strip()
            updates[dst] = val or None
    if "isDefault" in body and bool(body.get("isDefault")):
        Address.objects.filter(customer_id=customer.id, is_default=True).exclude(id=addr.id).update(is_default=False, updated_at=timezone.now())
        updates["is_default"] = True
    if not updates:
        return Response({"success": False, "error": {"code": "VALIDATION_ERROR", "message": "Nenhuma alteração informada."}}, status=400)
    updates["updated_at"] = timezone.now()
    Address.objects.filter(id=addr.id).update(**updates)
    addr.refresh_from_db()
    return Response({"success": True, "data": {"address": _address_payload(addr)}})


@api_view(["GET"])
@authentication_classes([CustomerSessionAuthentication])
@permission_classes([AllowAny])
def my_orders(request):
    customer, _session = _get_auth_customer(request)
    if not customer:
        return _auth_required()
    from django.db.models import Prefetch

    from apps.catalog.models import ProductImage
    from apps.orders.models import Order, OrderItem
    images = Prefetch("product__images", queryset=ProductImage.objects.order_by("-is_primary", "position", "created_at"))
    item_rows = Prefetch("items", queryset=OrderItem.objects.select_related("product").prefetch_related(images).order_by("created_at"))
    qs = Order.objects.filter(customer_id=customer.id).order_by("-created_at").prefetch_related(item_rows)[:50]
    items = []
    for o in qs:
        rows = list(o.items.all())
        preview = []
        for it in rows[:3]:
            product = it.product
            first = next(iter(product.images.all()), None) if product else None
            preview.append({"name": it.product_name_snapshot or (product.name if product else "Produto"),
                            "imageUrl": first.url if first else None})
        items.append({
            "id": str(o.id),
            "code": o.code,
            "status": o.status,
            "paymentStatus": o.payment_status,
            "statusLabel": _status_label(o),
            "totalCents": o.total_cents,
            "shippingCents": o.shipping_cents,
            "trackingCode": o.tracking_code,
            "createdAt": o.created_at,
            "itemsCount": sum(it.quantity or 0 for it in rows),
            "preview": preview,
        })
    return Response({"success": True, "data": {"items": items}})


@api_view(["GET"])
@authentication_classes([CustomerSessionAuthentication])
@permission_classes([AllowAny])
def my_order_detail(request, order_id):
    customer, _session = _get_auth_customer(request)
    if not customer:
        return _auth_required()
    from apps.orders.models import Order, OrderItem
    o = Order.objects.filter(id=order_id, customer_id=customer.id).first()
    if not o:
        return Response({"success": False, "error": {"code": "NOT_FOUND", "message": "Pedido não encontrado."}}, status=404)
    order_items = []
    for it in OrderItem.objects.filter(order_id=o.id).select_related("variant","variant__product","variant__size"):
        order_items.append({
            "id": str(it.id),
            "productName": it.variant.product.name if it.variant and it.variant.product else None,
            "size": it.variant.size.label if it.variant and it.variant.size else None,
            "quantity": it.quantity,
            "unitPriceCents": it.unit_price_cents,
            "lineTotalCents": it.line_total_cents,
        })
    return Response({"success": True, "data": {"order": {
        "id": str(o.id), "code": o.code, "status": o.status, "paymentStatus": o.payment_status,
        "paymentMethod": o.payment_method, "subtotalCents": o.subtotal_cents, "shippingCents": o.shipping_cents,
        "discountCents": o.discount_cents, "totalCents": o.total_cents, "createdAt": o.created_at,
        "statusLabel": _status_label(o), "trackingCode": o.tracking_code,
        "timeline": order_timeline(o), "progress": order_progress(o),
        "delivery": delivery_payload(o),
        "items": order_items,
    }}})


FAVORITES_LIMIT = 200


@api_view(["GET"])
@authentication_classes([CustomerSessionAuthentication])
@permission_classes([AllowAny])
def favorites(request):
    customer, _session = _get_auth_customer(request)
    if not customer:
        return _auth_required()
    keys = list(
        Favorite.objects.filter(customer_id=customer.id)
        .order_by("-created_at")
        .values_list("product__external_key", flat=True)[:FAVORITES_LIMIT]
    )
    response = Response({"success": True, "data": {"keys": keys}})
    response["Cache-Control"] = "no-store"
    return response


@api_view(["PUT", "DELETE"])
@authentication_classes([CustomerSessionAuthentication])
@permission_classes([AllowAny])
def favorite_detail(request, external_key):
    customer, _session = _get_auth_customer(request)
    if not customer:
        return _auth_required()
    if not is_trusted_origin(request):
        return _deny_origin()
    from apps.catalog.models import Product
    product = Product.objects.filter(external_key=str(external_key)[:255]).only("id", "is_active").first()
    if request.method == "DELETE":
        if product:
            Favorite.objects.filter(customer_id=customer.id, product_id=product.id).delete()
        return Response({"success": True, "data": {"favorite": False}})
    if not product or not product.is_active:
        return Response({"success": False, "error": {"code": "NOT_FOUND", "message": "Peça não encontrada."}}, status=404)
    if Favorite.objects.filter(customer_id=customer.id, product_id=product.id).exists():
        return Response({"success": True, "data": {"favorite": True}})
    if Favorite.objects.filter(customer_id=customer.id).count() >= FAVORITES_LIMIT:
        return Response({"success": False, "error": {"code": "FAVORITES_FULL", "message": "Sua lista de favoritos está cheia. Remova alguma peça para adicionar outra."}}, status=409)
    try:
        Favorite.objects.create(customer_id=customer.id, product_id=product.id, created_at=timezone.now())
    except IntegrityError:
        pass  # dois cliques ao mesmo tempo: já está nos favoritos
    return Response({"success": True, "data": {"favorite": True}})
