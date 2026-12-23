from rest_framework.permissions import BasePermission

ROLE_PERMISSIONS = {
    "dashboard:view": ["ADMIN", "MANAGER", "OPERATOR"],
    "reports:read": ["ADMIN", "MANAGER"],
    "reports:export": ["ADMIN", "MANAGER"],
    "orders:read:recent": ["ADMIN", "MANAGER", "OPERATOR"],
    "orders:read:awaiting-shipping": ["ADMIN", "MANAGER"],
    "shipping:quote": ["ADMIN"],
    "auth:manage": ["ADMIN"],
    "products:read": ["ADMIN", "MANAGER", "OPERATOR"],
    "products:create": ["ADMIN", "MANAGER"],
    "products:update": ["ADMIN", "MANAGER"],
    "products:delete": ["ADMIN"],
    "products:toggle": ["ADMIN", "MANAGER"],
    "inventory:read": ["ADMIN", "MANAGER", "OPERATOR"],
    "inventory:write": ["ADMIN", "MANAGER"],
    # Auditoria e lançamento retroativo das baixas no financeiro: só a proprietária.
    "finance:regularize": ["ADMIN"],
    "orders:read": ["ADMIN", "MANAGER", "OPERATOR"],
    "orders:update": ["ADMIN", "MANAGER"],
    "deliveries:read": ["ADMIN", "MANAGER", "OPERATOR"],
    "deliveries:write": ["ADMIN", "MANAGER"],
    "shipping:labels": ["ADMIN"],
    "shipping:integrations": ["ADMIN"],
    "customers:read": ["ADMIN", "MANAGER", "OPERATOR"],
    "categories:read": ["ADMIN", "MANAGER", "OPERATOR"],
    "categories:write": ["ADMIN", "MANAGER"],
    "payments:read": ["ADMIN", "MANAGER", "OPERATOR"],
    # Textos do site (CMS): gerente prepara rascunho; só ADMIN (proprietária) publica.
    "coupons:read": ["ADMIN", "MANAGER"],
    "coupons:write": ["ADMIN", "MANAGER"],
    "content:read": ["ADMIN", "MANAGER"],
    "content:write": ["ADMIN", "MANAGER"],
    "content:publish": ["ADMIN"],
    # Credenciais de integrações (Mercado Pago): só ADMIN (proprietária/desenvolvedor).
    "integrations:manage": ["ADMIN"],
}


class IsAdminAuthenticated(BasePermission):
    message = "Authentication required."

    def has_permission(self, request, view):
        user = getattr(request, "user", None)
        # Só perfis administrativos reais (ADMIN/MANAGER/OPERATOR); uma sessão de
        # cliente (role "CUSTOMER") nunca passa por aqui.
        return bool(
            user
            and getattr(user, "is_authenticated", False)
            and getattr(user, "role", None) in ROLE_PERMISSIONS.get("dashboard:view", [])
        )


class HasAdminPermission(BasePermission):
    message = "Forbidden."

    def has_permission(self, request, view):
        key = getattr(view, "required_permission", None)
        if not key:
            return True
        user = getattr(request, "user", None)
        role = getattr(user, "role", None)
        if not role:
            return False
        allowed = ROLE_PERMISSIONS.get(key, [])
        return role in allowed
