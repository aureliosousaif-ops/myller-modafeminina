"""API dos textos da loja (CMS): rascunho, publicação, histórico e leitura pública."""
import hashlib
import re
import unicodedata

from django.db import transaction
from django.utils import timezone
from rest_framework.decorators import api_view, authentication_classes, permission_classes
from rest_framework.permissions import AllowAny
from rest_framework.response import Response

from apps.accounts.authentication import AdminSessionAuthentication
from apps.accounts.permissions import IsAdminAuthenticated, ROLE_PERMISSIONS
from apps.core.security import is_trusted_origin

from .content_registry import BY_KEY, FIELDS
from .models import ContentBlock, ContentRevision

_CONTROL = re.compile(r"[\x00-\x08\x0b-\x1f\x7f]")
_TAG = re.compile(r"<\s*/?\s*[a-zA-Z!?]")
HISTORY_LIMIT = 30


def _err(code, message, status):
    return Response({"success": False, "error": {"code": code, "message": message}}, status=status)


def _can(request, perm):
    role = getattr(getattr(request, "user", None), "role", None)
    return bool(role and role in ROLE_PERMISSIONS.get(perm, []))


def _guard(request, perm):
    if request.method in ("POST", "PUT", "PATCH", "DELETE") and not is_trusted_origin(request):
        return _err("FORBIDDEN", "Invalid request origin.", 403)
    if not _can(request, perm):
        return _err("FORBIDDEN", f"Permission denied: '{perm}' requires appropriate role.", 403)
    return None


def clean_image(value):
    """Foto: só o endereço de uma foto que já está nas peças da loja ("" tira a foto)."""
    from apps.catalog.models import ProductImage

    if not isinstance(value, str):
        raise ValueError("Escolha uma foto.")
    url = value.strip()
    if not url:
        return ""
    if not ProductImage.objects.filter(url=url).exists():
        raise ValueError("Escolha uma das fotos das peças da loja.")
    return url


def clean_text(field, value):
    """Texto puro: sem HTML, sem caracteres de controle, espaços normalizados."""
    if field.kind == "image":
        return clean_image(value)
    if not isinstance(value, str):
        raise ValueError("Informe o texto.")
    text = _CONTROL.sub("", value)
    # Remove invisíveis/direcionais (U+200B, U+202E...) que disfarçam o texto.
    text = "".join(ch for ch in text if unicodedata.category(ch) != "Cf")
    text = re.sub(r"\s+", " ", text).strip()
    if not text:
        raise ValueError("O texto não pode ficar vazio.")
    if len(text) > field.max_length:
        raise ValueError(f"Use no máximo {field.max_length} caracteres.")
    if _TAG.search(text):
        raise ValueError("Use só texto, sem códigos HTML (< e >).")
    return text


def _actor(request):
    from apps.accounts.models import AdminUser

    uid = getattr(getattr(request, "user", None), "id", None)
    return AdminUser.objects.filter(id=uid).first() if uid else None


def _name(user):
    return getattr(user, "name", "") or ""


def _item(field, block):
    published = block.published_text if block and block.published_text is not None else None
    draft = block.draft_text if block else None
    return {
        "key": field.key,
        "page": field.page,
        "section": field.section,
        "label": field.label,
        "maxLength": field.max_length,
        "multiline": field.multiline,
        "kind": field.kind,
        "defaultText": field.default,
        "publishedText": published if published is not None else field.default,
        "isCustomized": published is not None and published != field.default,
        "draftText": draft,
        "hasDraft": draft is not None,
        "status": "DRAFT" if draft is not None else ("CUSTOM" if published is not None and published != field.default else "ORIGINAL"),
        "publishedAt": block.published_at.isoformat() if block and block.published_at else None,
        "publishedBy": _name(block.published_by) if block else "",
        "draftUpdatedAt": block.draft_updated_at.isoformat() if block and block.draft_updated_at else None,
        "draftUpdatedBy": _name(block.draft_updated_by) if block else "",
    }


def _blocks_by_key():
    return {b.key: b for b in ContentBlock.objects.select_related("published_by", "draft_updated_by")}


def _field_or_404(key):
    return BY_KEY.get(key)


def _get_block_for_update(key):
    now = timezone.now()
    block, _ = ContentBlock.objects.select_for_update().get_or_create(
        key=key, defaults={"created_at": now, "updated_at": now}
    )
    return block


def _log(block, action, previous, new, actor):
    ContentRevision.objects.create(
        block=block, action=action, previous_text=previous, new_text=new,
        actor=actor, actor_name=_name(actor), created_at=timezone.now(),
    )


# ---------------------------------------------------------------- admin

@api_view(["GET"])
@authentication_classes([AdminSessionAuthentication])
@permission_classes([IsAdminAuthenticated])
def admin_content_list(request):
    denied = _guard(request, "content:read")
    if denied:
        return denied
    blocks = _blocks_by_key()
    items = [_item(f, blocks.get(f.key)) for f in FIELDS]
    return Response({
        "success": True,
        "data": {
            "items": items,
            "canWrite": _can(request, "content:write"),
            "canPublish": _can(request, "content:publish"),
        },
    })


@api_view(["PUT"])
@authentication_classes([AdminSessionAuthentication])
@permission_classes([IsAdminAuthenticated])
def admin_content_draft(request, key):
    denied = _guard(request, "content:write")
    if denied:
        return denied
    field = _field_or_404(key)
    if not field:
        return _err("NOT_FOUND", "Texto não encontrado.", 404)
    try:
        text = clean_text(field, (request.data or {}).get("text"))
    except ValueError as e:
        return _err("INVALID_INPUT", str(e), 400)
    actor = _actor(request)
    with transaction.atomic():
        block = _get_block_for_update(key)
        previous = block.draft_text if block.draft_text is not None else (block.published_text or field.default)
        if block.draft_text == text:
            return Response({"success": True, "data": _item(field, block)})
        now = timezone.now()
        block.draft_text = text
        block.draft_updated_at = now
        block.draft_updated_by = actor
        block.updated_at = now
        block.save()
        _log(block, "DRAFT", previous, text, actor)
    return Response({"success": True, "data": _item(field, block)})


@api_view(["POST"])
@authentication_classes([AdminSessionAuthentication])
@permission_classes([IsAdminAuthenticated])
def admin_content_publish(request, key):
    denied = _guard(request, "content:publish")
    if denied:
        return denied
    field = _field_or_404(key)
    if not field:
        return _err("NOT_FOUND", "Texto não encontrado.", 404)
    actor = _actor(request)
    with transaction.atomic():
        block = _get_block_for_update(key)
        if block.draft_text is None:
            return _err("NO_DRAFT", "Não há rascunho para publicar.", 409)
        expected = (request.data or {}).get("expectedText")
        if expected is not None and expected != block.draft_text:
            return _err("DRAFT_CHANGED", "O rascunho mudou desde que você abriu. Abra o texto de novo e confira.", 409)
        try:
            text = clean_text(field, block.draft_text)
        except ValueError as e:
            return _err("INVALID_INPUT", str(e), 400)
        previous = block.published_text if block.published_text is not None else field.default
        now = timezone.now()
        # Voltar ao texto original guarda NULL: a loja usa o HTML de sempre.
        block.published_text = None if text == field.default else text
        block.published_at = now
        block.published_by = actor
        block.draft_text = None
        block.draft_updated_at = None
        block.draft_updated_by = None
        block.updated_at = now
        block.save()
        _log(block, "PUBLISH", previous, text, actor)
    return Response({"success": True, "data": _item(field, block)})


@api_view(["POST"])
@authentication_classes([AdminSessionAuthentication])
@permission_classes([IsAdminAuthenticated])
def admin_content_discard(request, key):
    denied = _guard(request, "content:write")
    if denied:
        return denied
    field = _field_or_404(key)
    if not field:
        return _err("NOT_FOUND", "Texto não encontrado.", 404)
    actor = _actor(request)
    with transaction.atomic():
        block = _get_block_for_update(key)
        if block.draft_text is None:
            return Response({"success": True, "data": _item(field, block)})
        previous = block.draft_text
        block.draft_text = None
        block.draft_updated_at = None
        block.draft_updated_by = None
        block.updated_at = timezone.now()
        block.save()
        _log(block, "DISCARD", previous, None, actor)
    return Response({"success": True, "data": _item(field, block)})


@api_view(["GET"])
@authentication_classes([AdminSessionAuthentication])
@permission_classes([IsAdminAuthenticated])
def admin_content_history(request, key):
    denied = _guard(request, "content:read")
    if denied:
        return denied
    field = _field_or_404(key)
    if not field:
        return _err("NOT_FOUND", "Texto não encontrado.", 404)
    revs = ContentRevision.objects.filter(block__key=key).order_by("-created_at")[:HISTORY_LIMIT]
    return Response({"success": True, "data": {"items": [
        {
            "id": str(r.id), "action": r.action, "previousText": r.previous_text, "newText": r.new_text,
            "actorName": r.actor_name, "createdAt": r.created_at.isoformat(),
        } for r in revs
    ]}})


@api_view(["POST"])
@authentication_classes([AdminSessionAuthentication])
@permission_classes([IsAdminAuthenticated])
def admin_content_restore(request, key):
    """Coloca uma versão antiga (ou o texto original) como rascunho, para revisar e publicar."""
    denied = _guard(request, "content:write")
    if denied:
        return denied
    field = _field_or_404(key)
    if not field:
        return _err("NOT_FOUND", "Texto não encontrado.", 404)
    body = request.data or {}
    if body.get("original") is True:
        text = field.default
    else:
        rev_id = str(body.get("revisionId") or "")
        rev = ContentRevision.objects.filter(id=rev_id, block__key=key).first() if re.fullmatch(r"[0-9a-fA-F-]{32,36}", rev_id) else None
        if not rev:
            return _err("NOT_FOUND", "Versão não encontrada.", 404)
        text = rev.new_text if rev.new_text is not None else rev.previous_text
    try:
        text = clean_text(field, text)
    except ValueError as e:
        return _err("INVALID_INPUT", str(e), 400)
    actor = _actor(request)
    with transaction.atomic():
        block = _get_block_for_update(key)
        previous = block.draft_text if block.draft_text is not None else (block.published_text or field.default)
        now = timezone.now()
        block.draft_text = text
        block.draft_updated_at = now
        block.draft_updated_by = actor
        block.updated_at = now
        block.save()
        _log(block, "RESTORE", previous, text, actor)
    return Response({"success": True, "data": _item(field, block)})


# ---------------------------------------------------------------- público

def _preview_allowed(request):
    """Prévia de rascunhos só para quem está logado no painel com content:read."""
    try:
        result = AdminSessionAuthentication().authenticate(request)
    except Exception:
        return False
    if not result:
        return False
    request.user = result[0]
    return _can(request, "content:read")


@api_view(["GET"])
@authentication_classes([])
@permission_classes([AllowAny])
def public_site_content(request):
    """Textos publicados (só os alterados). Com ?preview=1 e sessão do painel: inclui rascunhos."""
    try:
        preview = request.query_params.get("preview") == "1" and _preview_allowed(request)
        qs = ContentBlock.objects.filter(published_text__isnull=False)
        if preview:
            qs = qs | ContentBlock.objects.filter(draft_text__isnull=False)
        blocks = list(qs)
    except Exception:
        return _err("SERVICE_UNAVAILABLE", "Conteúdo indisponível.", 503)
    texts = {}
    for b in blocks:
        field = BY_KEY.get(b.key)
        if not field:
            continue
        value = b.draft_text if preview and b.draft_text is not None else b.published_text
        if value is not None and value != field.default:
            texts[b.key] = value
    resp = Response({"success": True, "data": {"texts": texts, "preview": bool(preview)}})
    if preview:
        resp["Cache-Control"] = "private, no-store"
        return resp
    etag = '"' + hashlib.sha256(repr(sorted(texts.items())).encode()).hexdigest()[:32] + '"'
    resp["ETag"] = etag
    # Sempre revalida: um texto publicado aparece na próxima visita, sem cache velho.
    resp["Cache-Control"] = "public, no-cache"
    if request.headers.get("If-None-Match") == etag:
        return Response(status=304, headers={"ETag": etag, "Cache-Control": "public, no-cache"})
    return resp
