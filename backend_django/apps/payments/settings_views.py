"""API da central de pagamentos: Mercado Pago e Asaas (somente ADMIN). Nunca devolve valores de credenciais."""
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
from .asaas import KEY_PREFIXES
from .errors import ProviderConfigError
from .gateways import get_gateway
from .models import PaymentProviderSetting, PaymentSettingAudit

PERM = "integrations:manage"
_SAFE = re.compile(r"^[A-Za-z0-9_\-\.]+$")
_PRINTABLE = re.compile(r"^[\x21-\x7e]+$")  # chave do Asaas usa $ e :; o token do webhook é livre
ENV_LABELS = {"sandbox": "Sandbox", "production": "Produção"}
MAX_LEN = {"access_token": 500, "public_key": 200, "webhook_secret": 300}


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


def _audit(provider, action, detail, actor):
    PaymentSettingAudit.objects.create(
        provider=provider, action=action, detail=detail[:200], actor=actor,
        actor_name=getattr(actor, "name", "") or "", created_at=timezone.now(),
    )


def _row_for_update(provider):
    now = timezone.now()
    row, _ = PaymentProviderSetting.objects.select_for_update().get_or_create(
        provider=provider, defaults={"enabled": ps.is_enabled(provider), "created_at": now, "updated_at": now}
    )
    return row


def _status(provider):
    row = ps.get_setting_row(provider)
    env = ps.env_config(provider)
    effective = ps.get_effective_config(provider)
    try:
        get_gateway(provider).check_config()
        problem = ""
    except ProviderConfigError as exc:
        problem = str(exc)
    base = (getattr(settings, "FRONTEND_BASE_URL", "") or "").rstrip("/")
    panel = {}
    for f in ps.FIELDS:
        configured = bool(row and getattr(row, f"{f}_enc"))
        panel[f] = {"configured": configured, "hint": getattr(row, f"{f}_hint") if configured else ""}
    audits = PaymentSettingAudit.objects.filter(provider=provider).order_by("-created_at")[:20]
    return {
        "provider": provider,
        "providerName": ps.PROVIDER_NAMES[provider],
        "enabled": ps.is_enabled(provider),
        "ready": not problem,
        "problem": problem,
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
        "webhookUrl": f"{base}/api/v1/payments/webhooks/{provider}",
        "testResults": ps.TEST_RESULTS,
        "audit": [
            {"action": a.action, "detail": a.detail, "actorName": a.actor_name, "createdAt": a.created_at.isoformat()}
            for a in audits
        ],
    }


def _clean_secret(provider, field, value, environment):
    label = ps.fields_for(provider)[field]
    if not isinstance(value, str):
        raise ValueError(f"{label}: valor inválido.")
    value = value.strip()
    if provider == ps.ASAAS:
        if len(value) > MAX_LEN[field] or not _PRINTABLE.match(value):
            raise ValueError(f"{label}: formato inválido. Cole o valor exatamente como aparece no Asaas.")
        if field == "access_token" and not value.startswith(KEY_PREFIXES[environment]):
            raise ValueError(f"{label}: não é uma chave de {ENV_LABELS[environment]} (deve começar com {KEY_PREFIXES[environment]}).")
        if field == "webhook_secret" and (not 32 <= len(value) <= 255 or value.startswith("$aact_")):
            raise ValueError(f"{label}: use de 32 a 255 caracteres, sem espaços, e nunca a própria API Key.")
        return value
    if len(value) < 8 or len(value) > MAX_LEN[field] or not _SAFE.match(value):
        raise ValueError(f"{label}: formato inválido. Cole o valor exatamente como aparece no Mercado Pago.")
    if field in ("access_token", "public_key"):
        # APP_USR- vale nos dois ambientes (as credenciais de teste atuais também começam assim).
        # A cobrança criada diz se é real (live_mode) e é cancelada se não combinar com o ambiente.
        allowed = ("APP_USR-",) if environment == "production" else ("TEST-", "APP_USR-")
        if not value.startswith(allowed):
            raise ValueError(f"{label}: não é uma credencial de {ENV_LABELS[environment]} (deve começar com {' ou '.join(allowed)}).")
    return value


def _run_test(provider, access_token, public_key, environment):
    if provider == ps.ASAAS:
        return ps.test_asaas_connection(access_token, environment)
    return ps.test_connection(access_token, public_key, environment)


@api_view(["GET", "PUT"])
@authentication_classes([AdminSessionAuthentication])
@permission_classes([IsAdminAuthenticated])
def admin_provider_settings(request, provider):
    denied = _guard(request)
    if denied:
        return denied
    if request.method == "GET":
        return _no_store(Response({"success": True, "data": _status(provider)}))

    body = request.data if isinstance(request.data, dict) else {}
    labels = ps.fields_for(provider)
    enabled = body.get("enabled")
    if enabled is not None and not isinstance(enabled, bool):
        return _no_store(_err("INVALID_INPUT", "Valor inválido para ativar ou desativar.", 400))
    row = ps.get_setting_row(provider)
    current_env = row.environment if row else "sandbox"
    environment = body.get("environment")
    if environment is not None and environment not in ps.ALLOWED_ENVIRONMENTS:
        return _no_store(_err("ENVIRONMENT_NOT_ALLOWED", "Ambiente inválido.", 400))
    target_env = environment or current_env
    changing_env = target_env != current_env

    keymap = {"accessToken": "access_token", "publicKey": "public_key", "webhookSecret": "webhook_secret"}
    updates = {}
    try:
        for api_key, field in keymap.items():
            v = body.get(api_key)
            if field not in labels or v is None or (isinstance(v, str) and not v.strip()):
                continue  # campo vazio = manter o que está guardado
            updates[field] = _clean_secret(provider, field, v, target_env)
    except ValueError as e:
        return _no_store(_err("INVALID_INPUT", str(e), 400))
    if not updates and environment is None and enabled is None:
        return _no_store(_err("INVALID_INPUT", "Nada para salvar.", 400))
    if (updates or changing_env) and not ps.encryption_ready():
        return _no_store(_err("ENCRYPTION_UNAVAILABLE", "A chave de criptografia (MYLLER_SETTINGS_ENCRYPTION_KEY) não está configurada no servidor.", 409))
    if target_env == "production" and (changing_env or updates) and body.get("confirmProduction") is not True:
        return _no_store(_err("PRODUCTION_CONFIRMATION_REQUIRED", "Confirme que quer usar credenciais de Produção: os PIX passam a ser cobranças reais.", 409))

    actor = _actor(request)
    with transaction.atomic():
        row = _row_for_update(provider)
        changed = []
        if environment is not None and environment != row.environment:
            row.environment = environment
            changed.append(f"Ambiente: {ENV_LABELS[environment]}")
            for field in ps.FIELDS:
                # Credencial de um ambiente nunca é reaproveitada no outro.
                if field not in updates and getattr(row, f"{field}_enc"):
                    setattr(row, f"{field}_enc", None)
                    setattr(row, f"{field}_hint", "")
                    changed.append(f"{labels[field]} do ambiente anterior removida")
        for field, value in updates.items():
            setattr(row, f"{field}_enc", ps.encrypt(value))
            setattr(row, f"{field}_hint", ps.hint_for(field, value))
            changed.append(labels[field])
        if changed:
            # Credencial nova precisa de novo teste antes de valer para pagamentos.
            row.validated_at = None
            row.last_test_result = ""
        if enabled is not None and enabled != row.enabled:
            row.enabled = enabled
            changed.append("Ativado no checkout" if enabled else "Desativado no checkout")
        if changed:
            row.updated_by = actor
            row.updated_at = timezone.now()
            row.save()
            _audit(provider, "UPDATE", "Alterado: " + ", ".join(changed), actor)
    return _no_store(Response({"success": True, "data": _status(provider)}))


@api_view(["DELETE"])
@authentication_classes([AdminSessionAuthentication])
@permission_classes([IsAdminAuthenticated])
def admin_provider_settings_remove(request, field, provider):
    denied = _guard(request)
    if denied:
        return denied
    mapping = {"access-token": "access_token", "public-key": "public_key", "webhook-secret": "webhook_secret"}
    f = mapping.get(field)
    if not f or f not in ps.fields_for(provider):
        return _err("NOT_FOUND", "Credencial não encontrada.", 404)
    actor = _actor(request)
    with transaction.atomic():
        row = _row_for_update(provider)
        if getattr(row, f"{f}_enc"):
            setattr(row, f"{f}_enc", None)
            setattr(row, f"{f}_hint", "")
            if f != "webhook_secret":
                row.validated_at = None  # sem token/chave o painel deixa de valer; voltam as variáveis
            row.updated_by = actor
            row.updated_at = timezone.now()
            row.save()
            _audit(provider, "REMOVE", f"Removido: {ps.fields_for(provider)[f]}", actor)
    return _no_store(Response({"success": True, "data": _status(provider)}))


@api_view(["POST"])
@authentication_classes([AdminSessionAuthentication])
@permission_classes([IsAdminAuthenticated])
def admin_provider_settings_test(request, provider):
    """Testa as credenciais do painel (ou, sem elas, as das variáveis). Não cria pagamento."""
    denied = _guard(request)
    if denied:
        return denied
    actor = _actor(request)
    row = ps.get_setting_row(provider)
    tested = "env"
    if row and (row.access_token_enc or row.public_key_enc):
        tested = "panel"
        try:
            vals = ps.panel_values(row)
        except ps.SettingsEncryptionUnavailable:
            return _no_store(_err("ENCRYPTION_UNAVAILABLE", "Não foi possível ler as credenciais salvas (chave de criptografia ausente ou trocada).", 409))
        tested_fp = ps.fingerprint(vals["access_token"], vals["public_key"])
        tested_env = row.environment
        result = _run_test(provider, vals["access_token"], vals["public_key"], tested_env)
    else:
        env = ps.env_config(provider)
        result = _run_test(provider, env.access_token, env.public_key, env.environment)

    if tested == "panel":
        with transaction.atomic():
            row = _row_for_update(provider)
            now = timezone.now()
            try:
                current = ps.panel_values(row)
                unchanged = row.environment == tested_env and ps.fingerprint(current["access_token"], current["public_key"]) == tested_fp
            except ps.SettingsEncryptionUnavailable:
                unchanged = False
            if not unchanged:
                # Alguém trocou a credencial durante o teste: não valida o que não foi testado.
                result = "TEMPORARY_FAILURE"
            row.last_test_at = now
            row.last_test_result = result
            row.validated_at = now if result == "OK" else None
            row.save(update_fields=["last_test_at", "last_test_result", "validated_at"])
    _audit(provider, "TEST", f"Teste ({'painel' if tested == 'panel' else 'variáveis'}): {ps.TEST_RESULTS[result]}", actor)
    data = _status(provider)
    data["test"] = {"source": tested, "result": result, "message": ps.TEST_RESULTS[result]}
    return _no_store(Response({"success": True, "data": data}))
