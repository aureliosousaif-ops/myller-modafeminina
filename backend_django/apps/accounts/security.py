import base64
import hashlib
import hmac
import os
from datetime import datetime, timedelta, timezone
from typing import Any

import jwt
from django.conf import settings
from django.contrib.auth.hashers import check_password as django_check_password, make_password, identify_hasher


def normalize_email(email: str) -> str:
    return (email or "").strip().lower()


def is_valid_email(email: str) -> bool:
    # simple validation; mirrors backend intent
    import re
    return bool(re.match(r"^[^\s@]+@[^\s@]+\.[^\s@]+$", normalize_email(email)))


def validate_password_strength(password: str) -> str | None:
    if not isinstance(password, str) or len(password) < 12:
        return "Password must be at least 12 characters long."
    if not any(c.islower() for c in password):
        return "Password must contain a lowercase letter."
    if not any(c.isupper() for c in password):
        return "Password must contain an uppercase letter."
    if not any(c.isdigit() for c in password):
        return "Password must contain a number."
    return None


def _verify_legacy_scrypt(password: str, encoded: str) -> bool:
    # Format: scrypt$N$r$p$saltB64$hashB64
    try:
        scheme, n_s, r_s, p_s, salt_b64, hash_b64 = encoded.split("$")
        if scheme != "scrypt":
            return False
        n, r, p = int(n_s), int(r_s), int(p_s)
        salt = base64.b64decode(salt_b64.encode("utf-8"))
        expected = base64.b64decode(hash_b64.encode("utf-8"))
        derived = hashlib.scrypt(password.encode("utf-8"), salt=salt, n=n, r=r, p=p, dklen=len(expected))
        return hmac.compare_digest(derived, expected)
    except Exception:
        return False


def verify_password(password: str, encoded_hash: str) -> bool:
    if not encoded_hash:
        return False
    if encoded_hash.startswith("scrypt$"):
        return _verify_legacy_scrypt(password, encoded_hash)
    # Django formats (pbkdf2_*, argon2, etc.)
    try:
        identify_hasher(encoded_hash)
        return django_check_password(password, encoded_hash)
    except Exception:
        return False


def hash_password(password: str) -> str:
    # Use Django's secure default hasher for new/updated passwords.
    return make_password(password)


def password_needs_rehash(encoded_hash: str) -> bool:
    if not encoded_hash:
        return True
    if encoded_hash.startswith("scrypt$"):
        return True  # legacy format; upgrade to Django hasher when convenient
    try:
        from django.contrib.auth.hashers import check_password
        identify_hasher(encoded_hash)
        # If using Django hasher, let Django decide (not critical here).
        return False
    except Exception:
        return True


def create_admin_session_token(admin) -> str:
    now = datetime.now(timezone.utc)
    payload = {
        "sub": str(admin.id),
        "email": admin.email,
        "role": admin.role,
        "name": admin.name,
        "iat": int(now.timestamp()),
        "exp": int((now + timedelta(seconds=settings.ADMIN_SESSION_TTL_SECONDS)).timestamp()),
    }
    return jwt.encode(payload, settings.ADMIN_SESSION_SECRET, algorithm="HS256")


def verify_admin_session_token(token: str) -> dict[str, Any] | None:
    try:
        payload = jwt.decode(token, settings.ADMIN_SESSION_SECRET, algorithms=["HS256"])
        if not payload.get("sub") or not payload.get("email") or not payload.get("role"):
            return None
        return payload
    except Exception:
        return None
