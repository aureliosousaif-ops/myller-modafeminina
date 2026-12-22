"""Configurações de frete: painel primeiro, variáveis de ambiente como reserva.

Os serviços do Melhor Envio e dos Correios leem tudo por `providers.base.env(NOME)`. Este módulo
responde a esses nomes com o que foi salvo no painel (Entregas › Configurações) e, se o campo
estiver vazio lá, com a variável de ambiente de mesmo nome, como antes.

Segredos (client secret, token fixo, código de acesso dos Correios) ficam cifrados no banco com a
mesma chave das credenciais de pagamento (MYLLER_SETTINGS_ENCRYPTION_KEY). Sem essa chave o painel
não aceita segredos e eles continuam só nas variáveis de ambiente.
"""
import logging
import os
import re
import threading
import time
import uuid

from django.core.cache import cache
from django.utils import timezone

logger = logging.getLogger(__name__)

STORE, MELHOR_ENVIO, CORREIOS, SUPERFRETE = "STORE", "MELHOR_ENVIO", "CORREIOS", "SUPERFRETE"
SCOPES = (STORE, MELHOR_ENVIO, CORREIOS, SUPERFRETE)

# nome da variável -> (escopo, campo, é segredo, rótulo)
FIELDS = {
    "STORE_ORIGIN_CEP": (STORE, "origin_cep", False, "CEP de origem"),
    "MELHORENVIO_SENDER_NAME": (STORE, "sender_name", False, "Nome do remetente"),
    "MELHORENVIO_SENDER_PHONE": (STORE, "sender_phone", False, "Telefone do remetente"),
    "MELHORENVIO_SENDER_EMAIL": (STORE, "sender_email", False, "E-mail do remetente"),
    "MELHORENVIO_SENDER_DOCUMENT": (STORE, "sender_document", False, "CPF do remetente"),
    "MELHORENVIO_SENDER_COMPANY_DOCUMENT": (STORE, "sender_company_document", False, "CNPJ do remetente"),
    "MELHORENVIO_SENDER_STATE_REGISTER": (STORE, "sender_state_register", False, "Inscrição estadual"),
    "MELHORENVIO_SENDER_ADDRESS": (STORE, "sender_address", False, "Rua de expedição"),
    "MELHORENVIO_SENDER_NUMBER": (STORE, "sender_number", False, "Número"),
    "MELHORENVIO_SENDER_COMPLEMENT": (STORE, "sender_complement", False, "Complemento"),
    "MELHORENVIO_SENDER_DISTRICT": (STORE, "sender_district", False, "Bairro"),
    "MELHORENVIO_SENDER_CITY": (STORE, "sender_city", False, "Cidade"),
    "MELHORENVIO_SENDER_STATE": (STORE, "sender_state", False, "UF"),
    "MELHORENVIO_ENVIRONMENT": (MELHOR_ENVIO, "environment", False, "Ambiente do Melhor Envio"),
    "MELHORENVIO_CLIENT_ID": (MELHOR_ENVIO, "client_id", False, "Client ID do aplicativo"),
    "MELHORENVIO_REDIRECT_URI": (MELHOR_ENVIO, "redirect_uri", False, "URL de retorno (redirect URI)"),
    "MELHORENVIO_USER_AGENT": (MELHOR_ENVIO, "user_agent", False, "Identificação (User-Agent com e-mail técnico)"),
    "MELHORENVIO_CLIENT_SECRET": (MELHOR_ENVIO, "client_secret", True, "Client secret do aplicativo"),
    "MELHORENVIO_ACCESS_TOKEN": (MELHOR_ENVIO, "access_token", True, "Token de acesso fixo"),
    "CORREIOS_ENVIRONMENT": (CORREIOS, "environment", False, "Ambiente dos Correios"),
    "CORREIOS_USERNAME": (CORREIOS, "username", False, "Usuário do Meu Correios"),
    "CORREIOS_ACCESS_CODE": (CORREIOS, "access_code", True, "Código de acesso às APIs"),
    "CORREIOS_POSTCARD": (CORREIOS, "postcard", False, "Cartão de postagem"),
    "CORREIOS_CONTRACT": (CORREIOS, "contract", False, "Contrato"),
    "CORREIOS_DR": (CORREIOS, "dr", False, "DR do contrato"),
    "CORREIOS_SERVICES": (CORREIOS, "services", False, "Serviços do contrato"),
    "SUPERFRETE_ENVIRONMENT": (SUPERFRETE, "environment", False, "Ambiente da SuperFrete"),
    "SUPERFRETE_USER_AGENT": (SUPERFRETE, "user_agent", False, "Identificação (User-Agent com e-mail técnico)"),
    "SUPERFRETE_SERVICES": (SUPERFRETE, "services", False, "Serviços cotados"),
    "SUPERFRETE_SANDBOX_TOKEN": (SUPERFRETE, "sandbox_token", True, "Token da SuperFrete (sandbox)"),
    "SUPERFRETE_TOKEN": (SUPERFRETE, "token", True, "Token da SuperFrete (produção)"),
    "SUPERFRETE_SANDBOX_WEBHOOK_SECRET": (SUPERFRETE, "sandbox_webhook_secret", True, "Segredo do webhook (sandbox)"),
    "SUPERFRETE_WEBHOOK_SECRET": (SUPERFRETE, "webhook_secret", True, "Segredo do webhook (produção)"),
}
# Segredos lidos só de variáveis de ambiente (nenhum hoje; os da SuperFrete também podem vir do painel, cifrados).
ENV_ONLY_SECRETS = ()
ENV_ONLY_LABELS = {}
BY_FIELD = {(scope, field): name for name, (scope, field, _s, _l) in FIELDS.items()}
PACKAGE_FIELDS = ("package_weight_grams", "package_length_cm", "package_width_cm", "package_height_cm")
DECLARED_MODES = {"ITEMS": "Valor das peças", "FIXED": "Valor fixo por envio", "NONE": "Não declarar"}

UFS = {"AC", "AL", "AM", "AP", "BA", "CE", "DF", "ES", "GO", "MA", "MG", "MS", "MT", "PA", "PB", "PE",
       "PI", "PR", "RJ", "RN", "RO", "RR", "RS", "SC", "SE", "SP", "TO"}

VERSION_KEY = "shipping:settings:version"
_TTL = 30  # segundos; cada processo relê o banco depois disso ou quando a versão muda
_local = {"version": None, "at": 0.0, "data": None}
_lock = threading.Lock()


class SettingsError(ValueError):
    def __init__(self, field, message):
        super().__init__(message)
        self.field = field
        self.message = message


def label(name):
    if " ou " in name:  # ex.: "MELHORENVIO_SENDER_DOCUMENT ou MELHORENVIO_SENDER_COMPANY_DOCUMENT"
        return " ou ".join(label(part.strip()) for part in name.split(" ou "))
    if name in ENV_ONLY_LABELS:
        return ENV_ONLY_LABELS[name]
    return FIELDS.get(name, (None, None, None, name))[3]


# ------------------------------------------------------------------ leitura
def _load():
    """{escopo: {"enabled", "values", "secrets" (decifrados), "row"}} direto do banco."""
    from apps.payments import provider_settings as crypto

    from .models import ShippingSetting

    data = {}
    try:
        rows = list(ShippingSetting.objects.all())
    except Exception:  # tabela ainda não migrada: tudo pelas variáveis
        rows = []
    for row in rows:
        secrets = {}
        for field, token in (row.secrets_enc or {}).items():
            try:
                secrets[field] = crypto.decrypt(token)
            except crypto.SettingsEncryptionUnavailable:
                logger.error("Credencial de frete do painel não pôde ser decifrada (%s/%s); usando variáveis de ambiente.", row.scope, field)
        data[row.scope] = {"enabled": row.enabled, "values": dict(row.values or {}), "secrets": secrets}
    return data


def snapshot():
    """Configurações em memória (por processo). Nada de segredo vai para o cache compartilhado."""
    version = cache.get(VERSION_KEY)
    if version is None:
        version = uuid.uuid4().hex
        cache.set(VERSION_KEY, version, None)
    now = time.monotonic()
    with _lock:
        if _local["data"] is not None and _local["version"] == version and now - _local["at"] < _TTL:
            return _local["data"]
    data = _load()
    with _lock:
        _local.update(version=version, at=now, data=data)
    return data


def invalidate():
    cache.set(VERSION_KEY, uuid.uuid4().hex, None)
    with _lock:
        _local.update(version=None, data=None)


def _panel_value(scope, field, snap=None):
    entry = (snap or snapshot()).get(scope) or {}
    secret = FIELDS[BY_FIELD[(scope, field)]][2] if (scope, field) in BY_FIELD else False
    raw = (entry.get("secrets" if secret else "values") or {}).get(field)
    if field == "services" and isinstance(raw, list):
        raw = ",".join(f"{s['code']}:{s['name']}" for s in raw if s.get("code"))
    return str(raw or "").strip()


def get(name, default=""):
    """Valor efetivo de uma configuração: painel, senão variável de ambiente, senão `default`."""
    spec = FIELDS.get(name)
    if spec:
        value = _panel_value(spec[0], spec[1])
        if value:
            return value
    return (os.environ.get(name) or default).strip()


def source(name):
    spec = FIELDS[name]
    if _panel_value(spec[0], spec[1]):
        return "panel"
    return "env" if (os.environ.get(name) or "").strip() else None


def enabled(scope):
    entry = snapshot().get(scope)
    return True if entry is None else bool(entry["enabled"])


def store_value(field, default=None):
    return (snapshot().get(STORE) or {}).get("values", {}).get(field, default)


def default_package():
    """Embalagem padrão (peso e medidas) para peças sem medidas próprias, ou None."""
    values = [store_value(f) for f in PACKAGE_FIELDS]
    if all(isinstance(v, int) and v > 0 for v in values):
        return dict(zip(("weight_grams", "length_cm", "width_cm", "height_cm"), values))
    return None


def declared_value():
    """(modo, centavos fixos). Padrão: valor das peças, como antes."""
    mode = store_value("declared_value_mode") or "ITEMS"
    cents = store_value("declared_value_cents") or 0
    return (mode if mode in DECLARED_MODES else "ITEMS"), int(cents or 0)


def insurance_cents(items_cents, units):
    """Valor declarado de um envio inteiro."""
    mode, fixed = declared_value()
    if mode == "NONE":
        return 0
    if mode == "FIXED":
        return fixed
    return items_cents


# ------------------------------------------------------------------ validação
def _digits(value):
    return re.sub(r"\D", "", str(value or ""))


def _text(data, key, limit, required=False):
    value = str(data.get(key) or "").strip()
    if len(value) > limit:
        raise SettingsError(key, f"Use até {limit} caracteres.")
    if required and not value:
        raise SettingsError(key, "Campo obrigatório.")
    return value


def _int(data, key, low, high, label_):
    raw = data.get(key)
    if raw in (None, ""):
        return None
    try:
        value = int(str(raw).strip())
    except ValueError:
        raise SettingsError(key, f"{label_}: use um número inteiro.") from None
    if not low <= value <= high:
        raise SettingsError(key, f"{label_}: use um valor de {low} a {high}.")
    return value


def clean_store(data):
    from .cep import normalize_cep

    out = {}
    cep_raw = str(data.get("originCep") or "").strip()
    cep = normalize_cep(cep_raw) if cep_raw else ""
    if cep_raw and not cep:
        raise SettingsError("originCep", "CEP inválido: use 8 números.")
    out["origin_cep"] = cep or ""
    out["sender_name"] = _text(data, "senderName", 80)
    phone = _digits(data.get("senderPhone"))
    if phone and len(phone) not in (10, 11):
        raise SettingsError("senderPhone", "Telefone com DDD: 10 ou 11 números.")
    out["sender_phone"] = phone
    email = _text(data, "senderEmail", 120)
    if email and not re.fullmatch(r"[^@\s]+@[^@\s]+\.[^@\s]+", email):
        raise SettingsError("senderEmail", "E-mail inválido.")
    out["sender_email"] = email
    doc = _digits(data.get("senderDocument"))
    if doc and len(doc) != 11:
        raise SettingsError("senderDocument", "CPF com 11 números.")
    out["sender_document"] = doc
    cnpj = _digits(data.get("senderCompanyDocument"))
    if cnpj and len(cnpj) != 14:
        raise SettingsError("senderCompanyDocument", "CNPJ com 14 números.")
    out["sender_company_document"] = cnpj
    out["sender_state_register"] = _text(data, "senderStateRegister", 20)
    out["sender_address"] = _text(data, "senderAddress", 120)
    out["sender_number"] = _text(data, "senderNumber", 20)
    out["sender_complement"] = _text(data, "senderComplement", 60)
    out["sender_district"] = _text(data, "senderDistrict", 80)
    out["sender_city"] = _text(data, "senderCity", 80)
    uf = str(data.get("senderState") or "").strip().upper()
    if uf and uf not in UFS:
        raise SettingsError("senderState", "UF inválida.")
    out["sender_state"] = uf
    package = {
        "package_weight_grams": _int(data, "packageWeightGrams", 1, 30000, "Peso"),
        "package_length_cm": _int(data, "packageLengthCm", 1, 200, "Comprimento"),
        "package_width_cm": _int(data, "packageWidthCm", 1, 200, "Largura"),
        "package_height_cm": _int(data, "packageHeightCm", 1, 200, "Altura"),
    }
    filled = [v for v in package.values() if v is not None]
    if filled and len(filled) != 4:
        raise SettingsError("packageWeightGrams", "Preencha peso e as três medidas da embalagem padrão, ou deixe todos vazios.")
    out.update(package)
    mode = str(data.get("declaredValueMode") or "ITEMS").upper()
    if mode not in DECLARED_MODES:
        raise SettingsError("declaredValueMode", "Opção de valor declarado inválida.")
    out["declared_value_mode"] = mode
    cents = _int(data, "declaredValueCents", 0, 10_000_000, "Valor declarado")
    if mode == "FIXED" and not cents:
        raise SettingsError("declaredValueCents", "Informe o valor declarado fixo.")
    out["declared_value_cents"] = cents if mode == "FIXED" else None
    out["pickup_enabled"] = data.get("pickupEnabled") in (True, "true", "on", "1", 1)
    out["pickup_address"] = _text(data, "pickupAddress", 200)
    out["pickup_hours"] = _text(data, "pickupHours", 120)
    out["pickup_notes"] = _text(data, "pickupNotes", 200)
    if out["pickup_enabled"] and not out["pickup_address"]:
        raise SettingsError("pickupAddress", "Informe o endereço da loja para a retirada.")
    return out


def pickup():
    """Retirada na loja física: {"enabled", "address", "hours", "notes"}. Desligada por padrão."""
    address = str(store_value("pickup_address") or "").strip()
    return {
        "enabled": bool(store_value("pickup_enabled")) and bool(address),
        "address": address,
        "hours": str(store_value("pickup_hours") or "").strip(),
        "notes": str(store_value("pickup_notes") or "").strip(),
    }


def clean_integration(scope, data):
    """Valores não secretos de uma integração."""
    out = {}
    if scope == SUPERFRETE:
        env_ = str(data.get("environment") or "sandbox").lower()
        if env_ not in ("sandbox", "production"):
            raise SettingsError("environment", "Ambiente inválido.")
        out["environment"] = env_
        agent = _text(data, "userAgent", 120)
        if agent and "@" not in agent:
            raise SettingsError("userAgent", "Inclua o e-mail de contato técnico, ex.: MYLLER Loja (contato@dominio).")
        out["user_agent"] = agent
        codes = [c.strip() for c in str(data.get("services") or "").split(",") if c.strip()]
        if any(c not in ("1", "2", "3", "17", "31", "33") for c in codes):
            raise SettingsError("services", "Serviços: use os códigos 1 (PAC), 2 (SEDEX), 17 (Mini Envios), 3 (Jadlog), 31 (Loggi) ou 33 (J&T).")
        out["services"] = ",".join(dict.fromkeys(codes))
        return out
    if scope == MELHOR_ENVIO:
        env_ = str(data.get("environment") or "sandbox").lower()
        if env_ not in ("sandbox", "production"):
            raise SettingsError("environment", "Ambiente inválido.")
        out["environment"] = env_
        client_id = _digits(data.get("clientId"))
        if str(data.get("clientId") or "").strip() and not client_id:
            raise SettingsError("clientId", "O Client ID do Melhor Envio é numérico.")
        out["client_id"] = client_id[:12]
        uri = _text(data, "redirectUri", 200)
        if uri and not re.fullmatch(r"https://[^\s]+/api/v1/shipping/melhorenvio/callback", uri):
            raise SettingsError("redirectUri", "Use https://SEU-DOMINIO/api/v1/shipping/melhorenvio/callback.")
        out["redirect_uri"] = uri
        agent = _text(data, "userAgent", 120)
        if agent and "@" not in agent:
            raise SettingsError("userAgent", "Inclua o e-mail de contato técnico, ex.: MYLLER Loja (contato@dominio).")
        out["user_agent"] = agent
    else:
        env_ = str(data.get("environment") or "homologacao").lower()
        if env_ not in ("homologacao", "producao"):
            raise SettingsError("environment", "Ambiente inválido.")
        out["environment"] = env_
        out["username"] = _text(data, "username", 60)
        postcard = _digits(data.get("postcard"))
        if str(data.get("postcard") or "").strip() and (not postcard or len(postcard) > 16):
            raise SettingsError("postcard", "Cartão de postagem: só números (até 16).")
        out["postcard"] = postcard
        contract = _digits(data.get("contract"))
        if str(data.get("contract") or "").strip() and (not contract or len(contract) > 16):
            raise SettingsError("contract", "Contrato: só números (até 16).")
        out["contract"] = contract
        dr = _digits(data.get("dr"))
        if str(data.get("dr") or "").strip() and (not dr or len(dr) > 2):
            raise SettingsError("dr", "DR: 1 ou 2 números.")
        out["dr"] = dr
        services = []
        for item in data.get("services") or []:
            code = _digits((item or {}).get("code"))
            name = str((item or {}).get("name") or "").strip()[:40]
            if not code and not name:
                continue
            if len(code) != 5:
                raise SettingsError("services", "Código de serviço dos Correios com 5 números (ex.: o do contrato).")
            if any(s["code"] == code for s in services):
                raise SettingsError("services", f"Serviço {code} repetido.")
            services.append({"code": code, "name": name or f"Serviço {code}"})
        if len(services) > 6:
            raise SettingsError("services", "No máximo 6 serviços.")
        out["services"] = services
    return out


SECRET_FIELDS = {MELHOR_ENVIO: {"clientSecret": "client_secret", "accessToken": "access_token"}, CORREIOS: {"accessCode": "access_code"}, SUPERFRETE: {"sandboxToken": "sandbox_token", "token": "token",
                 "sandboxWebhookSecret": "sandbox_webhook_secret", "webhookSecret": "webhook_secret"}}


def clean_secrets(scope, data):
    """{campo: novo valor | None (apagar)} só para os segredos enviados; ausente = manter."""
    changes = {}
    clear = set(data.get("clearSecrets") or [])
    for key, field in SECRET_FIELDS[scope].items():
        if key in clear:
            changes[field] = None
            continue
        value = data.get(key)
        if value is None or str(value).strip() == "":
            continue
        value = str(value).strip()
        if len(value) > 2000 or any(c.isspace() for c in value):
            raise SettingsError(key, "Credencial inválida (sem espaços, até 2000 caracteres).")
        changes[field] = value
    return changes


# ------------------------------------------------------------------ gravação
def _row(scope):
    from .models import ShippingSetting

    row = ShippingSetting.objects.select_for_update().filter(scope=scope).first()
    return row or ShippingSetting(scope=scope, enabled=True, values={}, secrets_enc={}, updated_at=timezone.now())


def save_store(data, admin_name):
    from django.db import transaction

    values = clean_store(data)
    with transaction.atomic():
        row = _row(STORE)
        row.values = values
        row.updated_by_name = (admin_name or "")[:120]
        row.updated_at = timezone.now()
        row.save()
    invalidate()
    return row


def save_integration(scope, data, admin_name):
    from django.db import transaction

    from apps.payments import provider_settings as crypto

    values = clean_integration(scope, data)
    secrets = clean_secrets(scope, data)
    if any(v for v in secrets.values()) and not crypto.encryption_ready():
        raise SettingsError("secrets", "O servidor não tem a chave de criptografia (MYLLER_SETTINGS_ENCRYPTION_KEY). Sem ela, credenciais ficam só nas variáveis de ambiente.")
    with transaction.atomic():
        row = _row(scope)
        before = (row.values or {}).get("environment"), dict(row.secrets_enc or {}), (row.values or {}).get("username"), (row.values or {}).get("postcard")
        row.values = values
        enc = dict(row.secrets_enc or {})
        for field, value in secrets.items():
            if value is None:
                enc.pop(field, None)
            else:
                enc[field] = crypto.encrypt(value)
        row.secrets_enc = enc
        if "enabled" in data:
            row.enabled = bool(data.get("enabled"))
        changed = before != (values.get("environment"), enc, values.get("username"), values.get("postcard"))
        if changed:  # credenciais ou ambiente mudaram: o último teste não vale mais
            row.last_check_at, row.last_check_ok, row.last_check_message = None, None, ""
        row.updated_by_name = (admin_name or "")[:120]
        row.updated_at = timezone.now()
        row.save()
    if scope == SUPERFRETE:
        cache.delete("superfrete:account:last")
    if scope == CORREIOS:
        from .providers import correios

        for env_ in correios.BASES:
            cache.delete(correios.TOKEN_CACHE_KEY.format(env=env_))
    invalidate()
    return row


def record_check(scope, ok, message):
    from .models import ShippingSetting

    now = timezone.now()
    row = ShippingSetting.objects.filter(scope=scope).first()
    if row is None:
        row = ShippingSetting(scope=scope, enabled=True, values={}, secrets_enc={}, updated_at=now)
    row.last_check_at, row.last_check_ok, row.last_check_message = now, ok, scrub(message)[:300]
    row.save()
    invalidate()
    return row


def scrub(text):
    """Remove de uma mensagem qualquer credencial conhecida, para nunca exibi-la."""
    text = str(text or "")
    for name, (_scope, _field, secret, _label) in FIELDS.items():
        if secret:
            for value in (get(name), os.environ.get(name, "")):
                if value and len(value) >= 4:
                    text = text.replace(value, "••••")
    for name in ENV_ONLY_SECRETS:
        value = (os.environ.get(name) or "").strip()
        if len(value) >= 4:
            text = text.replace(value, "••••")
    return text


def secret_hint(value):
    value = value or ""
    return f"••••{value[-4:]}" if len(value) >= 16 else "••••"
