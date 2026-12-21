import time
from collections import defaultdict, deque

from django.conf import settings
from django.utils import timezone
from rest_framework.decorators import api_view, authentication_classes, permission_classes
from rest_framework.permissions import AllowAny
from rest_framework.response import Response

from apps.core.security import is_trusted_origin
from .authentication import AdminSessionAuthentication
from .models import AdminUser
from .permissions import IsAdminAuthenticated
from .security import (
    create_admin_session_token,
    hash_password,
    is_valid_email,
    normalize_email,
    validate_password_strength,
    verify_password,
)

# Simple in-memory login rate limit (best-effort; resets on process restart)
_LOGIN_ATTEMPTS = defaultdict(deque)
_LOGIN_WINDOW = 15 * 60
_LOGIN_MAX = 20


def _client_ip(request):
    forwarded = request.META.get("HTTP_X_FORWARDED_FOR")
    if forwarded:
        return forwarded.split(",")[0].strip()
    return request.META.get("REMOTE_ADDR", "unknown")


def _rate_limited(ip: str) -> bool:
    now = time.time()
    q = _LOGIN_ATTEMPTS[ip]
    while q and now - q[0] > _LOGIN_WINDOW:
        q.popleft()
    if len(q) >= _LOGIN_MAX:
        return True
    q.append(now)
    return False


def _set_session_cookie(response: Response, token: str):
    response.set_cookie(
        settings.ADMIN_SESSION_COOKIE,
        token,
        max_age=settings.ADMIN_SESSION_TTL_SECONDS,
        httponly=True,
        secure=settings.SESSION_COOKIE_SECURE,
        samesite=settings.SESSION_COOKIE_SAMESITE,
        path="/",
    )


def _clear_session_cookie(response: Response):
    response.delete_cookie(settings.ADMIN_SESSION_COOKIE, path="/")


def _admin_payload(admin: AdminUser):
    from .permissions import ROLE_PERMISSIONS
    can_access_admin = admin.role in ROLE_PERMISSIONS.get("dashboard:view", [])
    return {
        "id": str(admin.id),
        "email": admin.email,
        "name": admin.name,
        "role": admin.role,
        "canAccessAdminPanel": can_access_admin,
        # Lista informativa para a interface esconder ações; a autorização real
        # continua sendo verificada em cada endpoint do backend.
        "permissions": sorted(k for k, roles in ROLE_PERMISSIONS.items() if admin.role in roles),
    }


@api_view(["POST"])
@authentication_classes([])
@permission_classes([AllowAny])
def login(request):
    if not is_trusted_origin(request):
        return Response({"success": False, "error": {"code": "FORBIDDEN", "message": "Invalid request origin."}}, status=403)
    if _rate_limited(_client_ip(request)):
        return Response({"success": False, "error": {"code": "RATE_LIMITED", "message": "Too many login attempts. Try again later."}}, status=429)

    data = request.data if isinstance(request.data, dict) else {}
    email = normalize_email(str(data.get("email") or ""))
    password = str(data.get("password") or "")
    invalid = Response({"success": False, "error": {"code": "INVALID_CREDENTIALS", "message": "Invalid email or password."}}, status=401)
    if not email or not password:
        return invalid

    admin = AdminUser.objects.filter(email=email).first()
    # constant-ish work
    dummy_hash = "scrypt$16384$8$1$" + ("AAAAAAAAAAAAAAAAAAAAAA==" ) + "$" + ("AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=")
    password_hash = admin.password_hash if admin else dummy_hash
    ok = verify_password(password, password_hash)
    if not admin or not admin.is_active or not ok:
        return invalid

    token = create_admin_session_token(admin)
    # best effort last login
    try:
        AdminUser.objects.filter(id=admin.id).update(last_login_at=timezone.now())
    except Exception:
        pass

    resp = Response({"success": True, "data": {"admin": _admin_payload(admin)}})
    _set_session_cookie(resp, token)
    # Login único: quem entra no painel já fica logado na loja também.
    # Uma sessão da loja já aberta neste navegador é mantida como está.
    from .unified_login import has_store_session, start_store_session
    if not has_store_session(request):
        start_store_session(resp, admin, request)
    return resp


@api_view(["POST"])
@authentication_classes([AdminSessionAuthentication])
@permission_classes([AllowAny])
def logout(request):
    if not is_trusted_origin(request):
        return Response({"success": False, "error": {"code": "FORBIDDEN", "message": "Invalid request origin."}}, status=403)
    resp = Response({"success": True, "data": {"loggedOut": True}})
    _clear_session_cookie(resp)
    from .unified_login import end_store_session
    end_store_session(resp, request)
    return resp


@api_view(["GET"])
@authentication_classes([AdminSessionAuthentication])
@permission_classes([IsAdminAuthenticated])
def me(request):
    admin = request.user.admin
    return Response({"success": True, "data": {"admin": _admin_payload(admin)}})


@api_view(["PATCH"])
@authentication_classes([AdminSessionAuthentication])
@permission_classes([IsAdminAuthenticated])
def profile(request):
    if not is_trusted_origin(request):
        return Response({"success": False, "error": {"code": "FORBIDDEN", "message": "Invalid request origin."}}, status=403)
    admin = request.user.admin
    data = request.data if isinstance(request.data, dict) else {}
    name = str(data.get("name") or "").strip()
    email = normalize_email(str(data.get("email") or ""))
    if len(name) < 2 or len(name) > 120:
        return Response({"success": False, "error": {"code": "INVALID_INPUT", "message": "Dados inválidos."}}, status=400)
    if not is_valid_email(email):
        return Response({"success": False, "error": {"code": "INVALID_EMAIL", "message": "E-mail inválido."}}, status=400)
    exists = AdminUser.objects.filter(email=email).exclude(id=admin.id).exists()
    if exists:
        return Response({"success": False, "error": {"code": "EMAIL_IN_USE", "message": "E-mail já está em uso."}}, status=409)
    AdminUser.objects.filter(id=admin.id).update(name=name, email=email, updated_at=timezone.now())
    admin.refresh_from_db()
    return Response({"success": True, "data": {"admin": _admin_payload(admin)}})


@api_view(["POST"])
@authentication_classes([AdminSessionAuthentication])
@permission_classes([IsAdminAuthenticated])
def change_password(request):
    if not is_trusted_origin(request):
        return Response({"success": False, "error": {"code": "FORBIDDEN", "message": "Invalid request origin."}}, status=403)
    admin = request.user.admin
    data = request.data if isinstance(request.data, dict) else {}
    current_password = str(data.get("currentPassword") or "")
    new_password = str(data.get("newPassword") or "")
    confirm_password = str(data.get("confirmPassword") or "")
    if not current_password or not new_password or not confirm_password:
        return Response({"success": False, "error": {"code": "INVALID_INPUT", "message": "Dados inválidos."}}, status=400)
    if new_password != confirm_password:
        return Response({"success": False, "error": {"code": "PASSWORD_MISMATCH", "message": "Confirmação de senha não confere."}}, status=400)
    strength_error = validate_password_strength(new_password)
    if strength_error:
        return Response({"success": False, "error": {"code": "WEAK_PASSWORD", "message": strength_error}}, status=400)
    if not verify_password(current_password, admin.password_hash):
        return Response({"success": False, "error": {"code": "INVALID_CREDENTIALS", "message": "Senha atual inválida."}}, status=401)
    AdminUser.objects.filter(id=admin.id).update(password_hash=hash_password(new_password), updated_at=timezone.now())
    # Stateless JWT: cannot revoke existing tokens without store; clear current cookie.
    resp = Response({"success": True, "data": {"passwordChanged": True}})
    _clear_session_cookie(resp)
    return resp
