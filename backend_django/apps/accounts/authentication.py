from rest_framework.authentication import BaseAuthentication
from rest_framework import exceptions
from django.conf import settings
from .models import AdminUser
from .security import verify_admin_session_token


class AdminPrincipal:
    def __init__(self, admin: AdminUser):
        self.admin = admin
        self.id = admin.id
        self.email = admin.email
        self.role = admin.role
        self.name = admin.name
        self.is_authenticated = True


class AdminSessionAuthentication(BaseAuthentication):
    def authenticate(self, request):
        token = request.COOKIES.get(settings.ADMIN_SESSION_COOKIE)
        if not token:
            auth = request.headers.get("Authorization", "")
            if auth.lower().startswith("bearer "):
                token = auth.split(" ", 1)[1].strip()
        if not token:
            return None
        payload = verify_admin_session_token(token)
        if not payload:
            raise exceptions.AuthenticationFailed("Invalid or expired session.")
        try:
            admin = AdminUser.objects.get(id=payload["sub"])
        except AdminUser.DoesNotExist:
            raise exceptions.AuthenticationFailed("Invalid or expired session.")
        if not admin.is_active:
            raise exceptions.PermissionDenied("Admin account is inactive.")
        return (AdminPrincipal(admin), token)
