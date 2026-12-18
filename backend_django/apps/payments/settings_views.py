"""API da central do Mercado Pago (somente ADMIN). Nunca devolve valores de credenciais."""
import re

from django.conf import settings
from django.db import transaction
from django.utils import timezone
from rest_framework.decorators import api_view, authentication_classes, permission_classes
from rest_framework.response import Response

from apps.accounts.authentication import AdminSessionAuthentication
from apps.accounts.permissions import IsAdminAuthenticated, ROLE_PERMISSIONS
from apps.core.security import is_trusted_origin

from . import provider_settings as ps
from .models import PaymentProviderSetting, PaymentSettingAudit

PERM = "integrations:manage"
_SAFE = re.compile(r"^[A-Za-z0-9_\-\.]+$")
MAX_LEN = {"access_token": 300, "public_key": 200, "webhook_secret": 300}


def _err(code, message, status):
    return Response({"success": False, "error": {"code": code, "message": message}}, status=status)


def _guard(request):
    if request.method in ("POST", "PUT", "PATCH", "DELETE") and not is_trusted_origin(request):
        return _err("FORBIDDEN", "Invalid request origin.", 403)
    role = getattr(getattr(request, "user", None), "role", None)
    if not (role and role in ROLE_PERMISSIONS.get(PERM, [])):
        return _err("FORBIDDEN", f"Permission denied: '{PERM}' requires appropriate role.", 403)
    return None


def _no_store(resp):
    resp["Cache-Control"] = "no-store"
    return resp


def _actor(request):
    from apps.accounts.models import AdminUser

    uid = getattr(getattr(request, "user", None), "id", None)
    return AdminUser.objects.filter(id=uid).first() if uid else None


def _audit(action, detail, actor):
    PaymentSettingAudit.objects.create(
        provider=ps.PROVIDER, action=action, detail=detail[:200], actor=actor,
        actor_name=getattr(actor, "name", "") or "", created_at=timezone.now(),
    )


def _row_for_update():
    now = timezone.now()
    row, _ = PaymentProviderSetting.objects.select_for_update().get_or_create(
        provider=ps.PROVIDER, defaults={"created_at": now, "updated_at": now}
    )
    return row


def _status(request=None):
    row = ps.get_setting_row()
    env = ps.env_config()
    effective = ps.get_effective_config()
    base = (getattr(settings, "FRONTEND_BASE_URL", "") or "").rstrip("/")
    panel = {}
    for f in ps.FIELDS:
        configured = bool(row and getattr(row, f"{f}_enc"))
        panel[f] = {"configured": configured, "hint": getattr(row, f"{f}_hint") if configured else ""}
    audits = PaymentSettingAudit.objects.filter(provider=ps.PROVIDER).order_by("-created_at")[:20]
    return {
        "provider": ps.PROVIDER,
        "encryptionReady": ps.encryption_ready(),
        "panelUndecryptable": ps.panel_undecryptable(row),
        "environment": (row.environment if row else None) or "sandbox",
        "allowedEnvironments": list(ps.ALLOWED_ENVIRONMENTS),
        "source": effective.source,
        "effectiveEnvironment": effective.environment,
        "panel": {
            "accessToken": panel["access_token"],
            "publicKey": panel["public_key"],
            "webhookSecret": panel["webhook_secret"],
            "validatedAt": row.validated_at.isoformat() if row and row.validated_at else None,
            "lastTestAt": row.last_test_at.isoformat() if row and row.last_test_at else None,
            "lastTestResult": (row.last_test_result if row else "") or None,
            "updatedAt": row.updated_at.isoformat() if row else None,
            "updatedBy": (getattr(row.updated_by, "name", "") if row and row.updated_by else ""),
        },
        "env": {
            "accessToken": bool(env.access_token),
            "publicKey": bool(env.public_key),
            "webhookSecret": bool(env.webhook_secret),
            "environment": env.environment,
        },
        "webhookUrl": f"{base}/api/v1/payments/webhooks/mercadopago" if base else "/api/v1/payments/webhooks/mercadopago",
        "testResults": ps.TEST_RESULTS,
        "audit": [
            {"action": a.action, "detail": a.detail, "actorName": a.actor_name, "createdAt": a.created_at.isoformat()}
            for a in audits
        ],
    }


def _clean_secret(field, value):
    if not isinstance(value, str):
        raise ValueError(f"{ps.FIELD_LABELS[field]}: valor inválido.")
    value = value.strip()
    if len(value) < 8 or len(value) > MAX_LEN[field] or not _SAFE.match(value):
        raise ValueError(f"{ps.FIELD_LABELS[field]}: formato inválido. Cole o valor exatamente como aparece no Mercado Pago.")
    # Fase Sandbox: só credenciais de teste. APP_USR- são de produção e criariam cobranças reais.
    if field in ("access_token", "public_key") and not value.startswith("TEST-"):
        raise ValueError(f"{ps.FIELD_LABELS[field]}: nesta fase só credenciais de teste (começam com TEST-). Produção ainda não está liberada.")
    return value


@api_view(["GET", "PUT"])
@authentication_classes([AdminSessionAuthentication])
@permission_classes([IsAdminAuthenticated])
def admin_mp_settings(request):
    denied = _guard(request)
    if denied:
        return denied
    if request.method == "GET":
        return _no_store(Response({"success": True, "data": _status()}))

    if not ps.encryption_ready():
        return _err("ENCRYPTION_UNAVAILABLE", "A chave de criptografia (MYLLER_SETTINGS_ENCRYPTION_KEY) não está configurada no servidor.", 409)
    body = request.data if isinstance(request.data, dict) else {}
    keymap = {"accessToken": "access_token", "publicKey": "public_key", "webhookSecret": "webhook_secret"}
    updates = {}
    try:
        for api_key, field in keymap.items():
            v = body.get(api_key)
            if v is None or (isinstance(v, str) and not v.strip()):
                continue  # campo vazio = manter o que está guardado
            updates[field] = _clean_secret(field, v)
    except ValueError as e:
        return _no_store(_err("INVALID_INPUT", str(e), 400))
    environment = body.get("environment")
    if environment is not None and environment not in ps.ALLOWED_ENVIRONMENTS:
        return _no_store(_err("ENVIRONMENT_NOT_ALLOWED", "Produção ainda não está liberada neste projeto. Use Sandbox.", 400))
    if not updates and environment is None:
        return _no_store(_err("INVALID_INPUT", "Nada para salvar.", 400))

    actor = _actor(request)
    with transaction.atomic():
        row = _row_for_update()
        changed = []
        for field, value in updates.items():
            setattr(row, f"{field}_enc", ps.encrypt(value))
            setattr(row, f"{field}_hint", ps.hint_for(field, value))
            changed.append(ps.FIELD_LABELS[field])
        if environment is not None and environment != row.environment:
            row.environment = environment
            changed.append(f"Ambiente: {environment}")
        if changed:
            # Credencial nova precisa de novo teste antes de valer para pagamentos.
            row.validated_at = None
            row.last_test_result = ""
            row.updated_by = actor
            row.updated_at = timezone.now()
            row.save()
            _audit("UPDATE", "Alterado: " + ", ".join(changed), actor)
    return _no_store(Response({"success": True, "data": _status()}))


@api_view(["DELETE"])
@authentication_classes([AdminSessionAuthentication])
@permission_classes([IsAdminAuthenticated])
def admin_mp_settings_remove(request, field):
    denied = _guard(request)
    if denied:
        return denied
    mapping = {"access-token": "access_token", "public-key": "public_key", "webhook-secret": "webhook_secret"}
    f = mapping.get(field)
    if not f:
        return _err("NOT_FOUND", "Credencial não encontrada.", 404)
    actor = _actor(request)
    with transaction.atomic():
        row = _row_for_update()
        if getattr(row, f"{f}_enc"):
            setattr(row, f"{f}_enc", None)
            setattr(row, f"{f}_hint", "")
            if f != "webhook_secret":
                row.validated_at = None  # sem token/chave o painel deixa de valer; voltam as variáveis
            row.updated_by = actor
            row.updated_at = timezone.now()
            row.save()
            _audit("REMOVE", f"Removido: {ps.FIELD_LABELS[f]}", actor)
    return _no_store(Response({"success": True, "data": _status()}))


@api_view(["POST"])
@authentication_classes([AdminSessionAuthentication])
@permission_classes([IsAdminAuthenticated])
def admin_mp_settings_test(request):
    """Testa as credenciais do painel (ou, sem elas, as das variáveis). Não cria pagamento."""
    denied = _guard(request)
    if denied:
        return denied
    actor = _actor(request)
    row = ps.get_setting_row()
    tested = "env"
    if row and (row.access_token_enc or row.public_key_enc):
        tested = "panel"
        try:
            vals = ps.panel_values(row)
        except ps.SettingsEncryptionUnavailable:
            return _no_store(_err("ENCRYPTION_UNAVAILABLE", "Não foi possível ler as credenciais salvas (chave de criptografia ausente ou trocada).", 409))
        tested_fp = ps.fingerprint(vals["access_token"], vals["public_key"])
        result = ps.test_connection(vals["access_token"], vals["public_key"])
    else:
        env = ps.env_config()
        result = ps.test_connection(env.access_token, env.public_key)

    if tested == "panel":
        with transaction.atomic():
            row = _row_for_update()
            now = timezone.now()
            try:
                current = ps.panel_values(row)
                unchanged = ps.fingerprint(current["access_token"], current["public_key"]) == tested_fp
            except ps.SettingsEncryptionUnavailable:
                unchanged = False
            if not unchanged:
                # Alguém trocou a credencial durante o teste: não valida o que não foi testado.
                result = "TEMPORARY_FAILURE"
            row.last_test_at = now
            row.last_test_result = result
            row.validated_at = now if result == "OK" else None
            row.save(update_fields=["last_test_at", "last_test_result", "validated_at"])
    _audit("TEST", f"Teste ({'painel' if tested == 'panel' else 'variáveis'}): {ps.TEST_RESULTS[result]}", actor)
    data = _status()
    data["test"] = {"source": tested, "result": result, "message": ps.TEST_RESULTS[result]}
    return _no_store(Response({"success": True, "data": data}))
