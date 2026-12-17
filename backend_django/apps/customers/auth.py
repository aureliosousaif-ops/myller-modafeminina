import hashlib
import uuid

import jwt
from django.conf import settings
from django.core.cache import cache
from datetime import timedelta
from django.utils import timezone
from django.contrib.auth.hashers import make_password, check_password
from rest_framework.authentication import BaseAuthentication
from rest_framework import exceptions

from .models import Customer, CustomerCredential, CustomerSession


class CustomerPrincipal:
    is_authenticated = True
    role = "CUSTOMER"

    def __init__(self, customer: Customer, session: CustomerSession | None = None):
        self.customer = customer
        self.session = session
        self.id = customer.id
        self.email = customer.email


def hash_customer_password(raw_password: str) -> str:
    return make_password(raw_password)


def verify_customer_password(raw_password: str, encoded: str) -> bool:
    if not encoded:
        return False
    try:
        return check_password(raw_password, encoded)
    except Exception:
        return False


def _customer_secret() -> str:
    return getattr(settings, "CUSTOMER_SESSION_SECRET", None) or settings.ADMIN_SESSION_SECRET


def _customer_ttl_seconds() -> int:
    return int(getattr(settings, "CUSTOMER_SESSION_TTL_SECONDS", 60 * 60 * 24 * 7))


def _client_ip(request) -> str | None:
    try:
        forwarded = (request.META.get("HTTP_X_FORWARDED_FOR") or "").split(",")[0].strip()
        return forwarded or (request.META.get("REMOTE_ADDR") or None)
    except Exception:
        return None


def _rate_limit_key(scope: str, request, email: str = "") -> str:
    ip = _client_ip(request) or "unknown"
    email_norm = (email or "").strip().lower()
    raw = f"{scope}|{ip}|{email_norm}"
    digest = hashlib.sha256(raw.encode("utf-8")).hexdigest()
    return f"rl:{scope}:{digest}"


def is_rate_limited(scope: str, request, email: str = "", limit: int = 10, window_seconds: int = 300) -> bool:
    """Simple fixed-window limiter using Django cache. Best-effort local protection."""
    key = _rate_limit_key(scope, request, email)
    added = cache.add(key, 1, timeout=window_seconds)
    if added:
        return False
    try:
        current = cache.incr(key)
    except Exception:
        # If incr fails (backend without incr), fallback to get/set.
        current = int(cache.get(key) or 0) + 1
        cache.set(key, current, timeout=window_seconds)
    return int(current) > int(limit)


def reset_rate_limit(scope: str, request, email: str = ""):
    cache.delete(_rate_limit_key(scope, request, email))


def create_customer_session(customer: Customer, request=None) -> tuple[CustomerSession, str]:
    now = timezone.now()
    ttl = _customer_ttl_seconds()
    session = CustomerSession.objects.create(
        id=uuid.uuid4(),
        customer=customer,
        expires_at=now + timedelta(seconds=ttl),
        revoked_at=None,
        last_seen_at=now,
        ip_address=_client_ip(request) if request is not None else None,
        user_agent=((request.META.get("HTTP_USER_AGENT") or "")[:500] if request is not None else None),
        created_at=now,
        updated_at=now,
    )
    payload = {
        "sub": str(customer.id),
        "sid": str(session.id),
        "role": "CUSTOMER",
        "type": "customer_session",
        "iat": int(now.timestamp()),
        "exp": int(session.expires_at.timestamp()),
    }
    token = jwt.encode(payload, _customer_secret(), algorithm="HS256")
    return session, token


def decode_customer_session_token(token: str) -> dict:
    payload = jwt.decode(token, _customer_secret(), algorithms=["HS256"])
    if payload.get("type") != "customer_session":
        raise jwt.InvalidTokenError("Invalid token type")
    if not payload.get("sub") or not payload.get("sid"):
        raise jwt.InvalidTokenError("Invalid token payload")
    return payload


def revoke_customer_session(session_id) -> None:
    if not session_id:
        return
    now = timezone.now()
    CustomerSession.objects.filter(id=session_id, revoked_at__isnull=True).update(revoked_at=now, updated_at=now)


def revoke_all_customer_sessions(customer_id, except_session_id=None) -> int:
    now = timezone.now()
    qs = CustomerSession.objects.filter(customer_id=customer_id, revoked_at__isnull=True)
    if except_session_id:
        qs = qs.exclude(id=except_session_id)
    return qs.update(revoked_at=now, updated_at=now)


class CustomerSessionAuthentication(BaseAuthentication):
    def authenticate(self, request):
        token = request.COOKIES.get(settings.CUSTOMER_SESSION_COOKIE)
        if not token:
            return None
        try:
            payload = decode_customer_session_token(token)
        except Exception as exc:
            raise exceptions.AuthenticationFailed("Sessao invalida ou expirada.") from exc

        now = timezone.now()
        session = (
            CustomerSession.objects.select_related("customer")
            .filter(
                id=payload.get("sid"),
                customer_id=payload.get("sub"),
                revoked_at__isnull=True,
                expires_at__gt=now,
            )
            .first()
        )
        if not session or not session.customer or not session.customer.is_active:
            raise exceptions.AuthenticationFailed("Sessao invalida ou expirada.")

        # Best-effort touch (no failure if DB write has issue).
        try:
            CustomerSession.objects.filter(id=session.id).update(last_seen_at=now, updated_at=now)
        except Exception:
            pass

        return (CustomerPrincipal(session.customer, session=session), {"payload": payload, "session": session})
