"""Login único: uma conta de administrador também fica logada na loja, e vice-versa.

A conta da loja do administrador é o cadastro de cliente com o mesmo e-mail. Ele é
criado sem senha própria quando ainda não existe; a prova de posse é a senha do painel.
"""
from django.conf import settings
from django.utils import timezone

from .models import AdminUser
from .permissions import ROLE_PERMISSIONS
from .security import create_admin_session_token, verify_admin_session_token


def admin_from_request(request):
    """Administrador ativo da sessão do painel, ou None (nunca levanta erro)."""
    token = request.COOKIES.get(settings.ADMIN_SESSION_COOKIE)
    payload = verify_admin_session_token(token) if token else None
    if not payload:
        return None
    admin = AdminUser.objects.filter(id=payload.get("sub"), is_active=True).first()
    return admin


def can_open_panel(admin) -> bool:
    return bool(admin and admin.role in ROLE_PERMISSIONS.get("dashboard:view", []))


def set_admin_cookie(response, admin):
    response.set_cookie(
        settings.ADMIN_SESSION_COOKIE,
        create_admin_session_token(admin),
        max_age=settings.ADMIN_SESSION_TTL_SECONDS,
        httponly=True,
        secure=settings.SESSION_COOKIE_SECURE,
        samesite=settings.SESSION_COOKIE_SAMESITE,
        path="/",
    )
    AdminUser.objects.filter(id=admin.id).update(last_login_at=timezone.now())
    return response


def customer_for_admin(admin):
    """Cadastro de cliente do administrador (criado se não existir). None se estiver desativado."""
    from apps.customers.models import Customer

    now = timezone.now()
    customer, _ = Customer.objects.get_or_create(
        email=admin.email,
        defaults={"full_name": admin.name or admin.email, "phone": None, "is_active": True, "created_at": now, "updated_at": now},
    )
    return customer if customer.is_active else None


def start_store_session(response, admin, request):
    """Abre também a sessão da loja para o administrador que acabou de entrar."""
    from apps.customers.auth import create_customer_session

    customer = customer_for_admin(admin)
    if customer is None:
        return None
    _session, token = create_customer_session(customer, request=request)
    response.set_cookie(
        settings.CUSTOMER_SESSION_COOKIE,
        token,
        max_age=int(getattr(settings, "CUSTOMER_SESSION_TTL_SECONDS", 7 * 24 * 3600)),
        httponly=True,
        secure=settings.SESSION_COOKIE_SECURE,
        samesite=settings.SESSION_COOKIE_SAMESITE,
        path="/",
    )
    return customer


def has_store_session(request) -> bool:
    from apps.customers.auth import CustomerSessionAuthentication

    try:
        return bool(CustomerSessionAuthentication().authenticate(request))
    except Exception:
        return False


def end_store_session(response, request):
    """Sair do painel também encerra a sessão da loja aberta neste navegador."""
    from apps.customers.auth import CustomerSessionAuthentication, revoke_customer_session

    try:
        result = CustomerSessionAuthentication().authenticate(request)
    except Exception:  # sessão inválida ou vencida: só apagar o cookie
        result = None
    session = getattr(result[0], "session", None) if result else None
    if session:
        revoke_customer_session(session.id)
    response.delete_cookie(settings.CUSTOMER_SESSION_COOKIE, path="/")
    return response
