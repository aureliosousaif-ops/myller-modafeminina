"""API da galeria de vídeos: leitura pública e cadastro no painel."""
import hashlib
import uuid

from django.db import IntegrityError, transaction
from django.db.models import Min
from django.utils import timezone
from rest_framework.decorators import api_view, authentication_classes, permission_classes
from rest_framework.permissions import AllowAny
from rest_framework.response import Response

from apps.accounts.authentication import AdminSessionAuthentication
from apps.accounts.permissions import IsAdminAuthenticated
from apps.catalog.models import Product, ProductImage

from .content_registry import ContentField
from .content_views import _can, _err, _guard, clean_text
from .gallery_links import INSTAGRAM_HELP, LinkError, parse_link
from .models import GalleryVideo

READ, WRITE = "content:read", "content:publish"  # como nos textos do site: só a proprietária publica
MAX_VIDEOS = 200


def _videos(qs):
    return list(qs.select_related("product").order_by("position", "-created_at"))


def _covers(videos):
    """Foto principal de cada peça ligada a um vídeo (uma consulta só)."""
    photos = {}
    ids = {v.product_id for v in videos if v.product_id}
    for image in ProductImage.objects.filter(product_id__in=ids).order_by("-is_primary", "position"):
        photos.setdefault(image.product_id, image.url)
    return photos


def _payload(video, photos, admin=False):
    product = video.product
    data = {
        "id": str(video.id), "platform": video.platform, "externalId": video.external_id, "url": video.url,
        "title": video.title, "description": video.description, "product": None,
    }
    if product and (admin or product.is_active):
        data["product"] = {
            "id": str(product.id), "externalKey": product.external_key, "name": product.name,
            "imageUrl": photos.get(product.id), "pricePixCents": product.price_pix_cents,
        }
        if admin:
            data["product"]["isActive"] = product.is_active
    if admin:
        data.update({"isActive": video.is_active, "createdAt": video.created_at.isoformat(), "updatedAt": video.updated_at.isoformat()})
    return data


@api_view(["GET"])
@authentication_classes([])
@permission_classes([AllowAny])
def public_gallery(request):
    videos = _videos(GalleryVideo.objects.filter(is_active=True, platform=GalleryVideo.TIKTOK))
    photos = _covers(videos)
    items = [_payload(v, photos) for v in videos]
    etag = '"' + hashlib.sha256(repr(items).encode()).hexdigest()[:32] + '"'
    # Sempre revalida: um vídeo novo aparece na próxima visita.
    headers = {"ETag": etag, "Cache-Control": "public, no-cache"}
    if request.headers.get("If-None-Match") == etag:
        return Response(status=304, headers=headers)
    return Response({"success": True, "data": {"items": items}}, headers=headers)


def _text(data, key, label, limit, required):
    value = data.get(key)
    if value is None or (isinstance(value, str) and not value.strip()):
        if required:
            raise ValueError(f"Informe {label}.")
        return ""
    return clean_text(ContentField(key="", page="", section="", label=label, default="", max_length=limit), value)


def _clean(data, video=None):
    """Valida só o que veio no pedido. Devolve os campos prontos para gravar."""
    fields = {}
    if video is None or "url" in data:
        # Editar sem trocar o link não consulta a internet de novo.
        if video is None or str(data.get("url") or "").strip() != video.url:
            fields["platform"], fields["external_id"], fields["url"] = parse_link(data.get("url"))
            twin = GalleryVideo.objects.filter(platform=fields["platform"], external_id=fields["external_id"])
            if (twin.exclude(id=video.id) if video else twin).exists():
                raise ValueError("Este vídeo já está na galeria.")
    if video is None or "title" in data:
        fields["title"] = _text(data, "title", "o nome do vestido", 120, True)
    if video is None or "description" in data:
        fields["description"] = _text(data, "description", "a descrição", 400, False)
    if "productId" in data:
        product = None
        if data["productId"]:
            try:
                product = Product.objects.filter(id=uuid.UUID(str(data["productId"]))).first()
            except ValueError:
                product = None
            if product is None:
                raise ValueError("Peça não encontrada no catálogo. Escolha outra.")
        fields["product"] = product
    if "isActive" in data:
        if not isinstance(data["isActive"], bool):
            raise ValueError("Situação inválida.")
        # Link antigo do Instagram: pode ficar guardado, mas não volta para a página.
        platform = fields.get("platform") or video.platform
        if data["isActive"] and platform != GalleryVideo.TIKTOK:
            raise ValueError(INSTAGRAM_HELP)
        fields["is_active"] = data["isActive"]
    return fields


def _saved(video, status=200):
    return Response({"success": True, "data": {"video": _payload(video, _covers([video]), admin=True)}}, status=status)


def _find(video_id):
    try:
        return GalleryVideo.objects.select_related("product").filter(id=uuid.UUID(str(video_id))).first()
    except ValueError:
        return None


@api_view(["GET", "POST"])
@authentication_classes([AdminSessionAuthentication])
@permission_classes([IsAdminAuthenticated])
def admin_gallery(request):
    denied = _guard(request, READ if request.method == "GET" else WRITE)
    if denied:
        return denied
    if request.method == "GET":
        videos = _videos(GalleryVideo.objects.all())
        photos = _covers(videos)
        return Response({"success": True, "data": {"items": [_payload(v, photos, admin=True) for v in videos], "canWrite": _can(request, WRITE)}})
    if GalleryVideo.objects.count() >= MAX_VIDEOS:
        return _err("LIMIT_REACHED", f"A galeria aceita até {MAX_VIDEOS} vídeos. Remova algum para adicionar outro.", 409)
    now = timezone.now()
    try:
        fields = _clean(request.data if isinstance(request.data, dict) else {})
        # O mais novo entra em primeiro lugar.
        first = GalleryVideo.objects.aggregate(p=Min("position"))["p"]
        video = GalleryVideo.objects.create(**fields, position=(first or 0) - 1, created_at=now, updated_at=now)
    except LinkError as exc:
        return _err("INVALID_LINK", str(exc), 400)
    except ValueError as exc:
        return _err("INVALID_INPUT", str(exc), 400)
    except IntegrityError:
        return _err("INVALID_INPUT", "Este vídeo já está na galeria.", 400)
    return _saved(video, 201)


@api_view(["PATCH", "DELETE"])
@authentication_classes([AdminSessionAuthentication])
@permission_classes([IsAdminAuthenticated])
def admin_gallery_detail(request, video_id):
    denied = _guard(request, WRITE)
    if denied:
        return denied
    video = _find(video_id)
    if not video:
        return _err("NOT_FOUND", "Vídeo não encontrado. Atualize a página.", 404)
    if request.method == "DELETE":
        video.delete()
        return Response({"success": True, "data": {"deleted": True}})
    try:
        for name, value in _clean(request.data if isinstance(request.data, dict) else {}, video).items():
            setattr(video, name, value)
        video.updated_at = timezone.now()
        video.save()
    except LinkError as exc:
        return _err("INVALID_LINK", str(exc), 400)
    except ValueError as exc:
        return _err("INVALID_INPUT", str(exc), 400)
    except IntegrityError:
        return _err("INVALID_INPUT", "Este vídeo já está na galeria.", 400)
    return _saved(video)


@api_view(["POST"])
@authentication_classes([AdminSessionAuthentication])
@permission_classes([IsAdminAuthenticated])
def admin_gallery_order(request):
    """Recebe a lista inteira de ids na ordem desejada."""
    denied = _guard(request, WRITE)
    if denied:
        return denied
    ids = request.data.get("ids") if isinstance(request.data, dict) else None
    if not isinstance(ids, list) or not all(isinstance(i, str) for i in ids):
        return _err("INVALID_INPUT", "Ordem inválida.", 400)
    with transaction.atomic():
        videos = {str(v.id): v for v in GalleryVideo.objects.select_for_update()}
        if len(ids) != len(videos) or set(ids) != set(videos):
            return _err("STALE_ORDER", "A lista de vídeos mudou em outra tela. Atualize a página e ordene de novo.", 409)
        for position, video_id in enumerate(ids):
            if videos[video_id].position != position:
                GalleryVideo.objects.filter(id=video_id).update(position=position)
    return Response({"success": True, "data": {"ordered": len(ids)}})
