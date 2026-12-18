"""Painel: cupons de desconto (listar, criar, editar, ativar/desativar).

Não existe exclusão: um cupom usado fica no histórico dos pedidos; para tirar
de circulação, desative.
"""
from django.db import IntegrityError, transaction
from django.db.models import Count, Q
from django.utils import timezone
from rest_framework.decorators import api_view, authentication_classes, permission_classes
from rest_framework.response import Response

from apps.accounts.authentication import AdminSessionAuthentication
from apps.accounts.permissions import IsAdminAuthenticated, ROLE_PERMISSIONS
from apps.core.security import is_trusted_origin

from . import coupons
from .models import Coupon

NO_STORE = {"Cache-Control": "no-store"}


def _can(request, key):
    role = getattr(getattr(request, "user", None), "role", None)
    return bool(role and role in ROLE_PERMISSIONS.get(key, []))


def _err(code, message, status):
    return Response({"success": False, "error": {"code": code, "message": message}}, status=status, headers=NO_STORE)


def _guard(request, key):
    if request.method != "GET" and not is_trusted_origin(request):
        return _err("FORBIDDEN", "Invalid request origin.", 403)
    if not _can(request, key):
        return _err("FORBIDDEN", f"Permission denied: '{key}' requires appropriate role.", 403)
    return None


def _uses_map(ids):
    rows = (
        Coupon.objects.filter(id__in=ids)
        .annotate(n=Count("redemptions", filter=~Q(redemptions__order__status="CANCELED")))
        .values_list("id", "n")
    )
    return dict(rows)


@api_view(["GET", "POST"])
@authentication_classes([AdminSessionAuthentication])
@permission_classes([IsAdminAuthenticated])
def admin_coupons(request):
    if request.method == "GET":
        denied = _guard(request, "coupons:read")
        if denied:
            return denied
        items = list(Coupon.objects.order_by("-created_at")[:200])
        uses = _uses_map([c.id for c in items])
        return Response({"success": True, "data": {"items": [coupons.coupon_payload(c, uses.get(c.id, 0)) for c in items]}}, headers=NO_STORE)

    denied = _guard(request, "coupons:write")
    if denied:
        return denied
    data = request.data if isinstance(request.data, dict) else {}
    try:
        fields = coupons.clean_coupon_input(data)
        coupons.check_consistency(fields["kind"], fields["value"], fields.get("starts_at"), fields.get("ends_at"))
    except coupons.CouponError as e:
        return _err(e.code, e.message, 400)
    now = timezone.now()
    user = getattr(request, "user", None)
    try:
        with transaction.atomic():
            c = Coupon.objects.create(**fields, created_by=str(getattr(user, "email", "") or "")[:191], created_at=now, updated_at=now)
    except IntegrityError:
        return _err("COUPON_EXISTS", "Já existe um cupom com este código.", 409)
    return Response({"success": True, "data": {"coupon": coupons.coupon_payload(c, 0)}}, status=201, headers=NO_STORE)


@api_view(["PATCH"])
@authentication_classes([AdminSessionAuthentication])
@permission_classes([IsAdminAuthenticated])
def admin_coupon_detail(request, coupon_id):
    denied = _guard(request, "coupons:write")
    if denied:
        return denied
    c = Coupon.objects.filter(id=coupon_id).first()
    if not c:
        return _err("NOT_FOUND", "Cupom não encontrado.", 404)
    data = request.data if isinstance(request.data, dict) else {}
    try:
        fields = coupons.clean_coupon_input(data, partial=True)
        # O código e o tipo não mudam depois de criado: o histórico dos pedidos guarda o código.
        if "code" in fields and fields["code"] != c.code:
            raise coupons.CouponError("INVALID_INPUT", "O código não pode ser alterado. Crie outro cupom.")
        if "kind" in fields and fields["kind"] != c.kind:
            raise coupons.CouponError("INVALID_INPUT", "O tipo não pode ser alterado. Crie outro cupom.")
        fields.pop("code", None)
        fields.pop("kind", None)
        coupons.check_consistency(c.kind, fields.get("value", c.value), fields.get("starts_at", c.starts_at), fields.get("ends_at", c.ends_at))
    except coupons.CouponError as e:
        return _err(e.code, e.message, 400)
    for k, v in fields.items():
        setattr(c, k, v)
    c.updated_at = timezone.now()
    c.save()
    return Response({"success": True, "data": {"coupon": coupons.coupon_payload(c)}}, headers=NO_STORE)
