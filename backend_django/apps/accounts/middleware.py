"""Bloqueio do painel administrativo no servidor.

O painel (/admin/) é uma página estática servida pelo WhiteNoise. Sem este
middleware, qualquer visitante receberia o HTML do painel (os dados continuam
protegidos pela API, mas a página em si ficaria acessível). Aqui o servidor
confere a sessão administrativa e o perfil gravado no banco antes de entregar a
página; quem não tem acesso é redirecionado para o login do painel.

O cargo nunca vem do navegador: o token só identifica a conta, e o perfil é lido
do banco a cada acesso.
"""

from django.conf import settings
from django.http import HttpResponseRedirect

from .models import AdminUser
from .permissions import ROLE_PERMISSIONS
from .security import verify_admin_session_token

PANEL_PATHS = frozenset({"/admin", "/admin/", "/admin/index.html"})
LOGIN_PATH = "/admin/login/"


def admin_can_open_panel(admin: AdminUser | None) -> bool:
    return bool(admin and admin.is_active and admin.role in ROLE_PERMISSIONS.get("dashboard:view", []))


def admin_from_request(request) -> AdminUser | None:
    token = request.COOKIES.get(settings.ADMIN_SESSION_COOKIE)
    if not token:
        return None
    payload = verify_admin_session_token(token)
    if not payload:
        return None
    return AdminUser.objects.filter(id=payload["sub"]).first()


class AdminPanelGateMiddleware:
    """Deve ficar antes do WhiteNoiseMiddleware na lista MIDDLEWARE."""

    def __init__(self, get_response):
        self.get_response = get_response

    def __call__(self, request):
        if request.path in PANEL_PATHS and request.method in ("GET", "HEAD"):
            if not admin_can_open_panel(admin_from_request(request)):
                response = HttpResponseRedirect(LOGIN_PATH)
                response["Cache-Control"] = "no-store"
                return response
            response = self.get_response(request)
            # A página liberada depende da sessão: não deve ficar em cache compartilhado.
            response["Cache-Control"] = "private, no-store"
            return response
        return self.get_response(request)
