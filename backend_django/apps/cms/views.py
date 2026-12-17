from django.utils import timezone
from rest_framework.decorators import api_view, authentication_classes, permission_classes
from rest_framework.response import Response
from apps.accounts.authentication import AdminSessionAuthentication
from apps.accounts.permissions import IsAdminAuthenticated, HasAdminPermission
from apps.core.security import is_trusted_origin
from .models import SiteSetting, HomeBanner, CmsPage


def _deny_origin(request):
    if request.method in ("POST", "PUT", "PATCH", "DELETE") and not is_trusted_origin(request):
        return Response({"success": False, "error": {"code": "FORBIDDEN", "message": "Invalid request origin."}}, status=403)
    return None


def _setting_dict(s):
    if not s:
        return None
    return {
        "id": str(s.id), "key": s.key, "brandName": s.brand_name, "logoUrl": s.logo_url, "faviconUrl": s.favicon_url,
        "primaryColor": s.primary_color, "secondaryColor": s.secondary_color, "accentColor": s.accent_color,
        "instagramUrl": s.instagram_url, "whatsappUrl": s.whatsapp_url, "contactEmail": s.contact_email,
        "footerText": s.footer_text, "announcementText": s.announcement_text,
        "updatedAt": s.updated_at.isoformat() if s.updated_at else None, "createdAt": s.created_at.isoformat() if s.created_at else None,
    }


def _banner_dict(b):
    return {
        "id": str(b.id), "title": b.title, "subtitle": b.subtitle, "imageUrl": b.image_url, "linkUrl": b.link_url,
        "buttonLabel": b.button_label, "position": b.position, "isActive": b.is_active,
        "publishedAt": b.published_at.isoformat() if b.published_at else None,
        "createdAt": b.created_at.isoformat() if b.created_at else None, "updatedAt": b.updated_at.isoformat() if b.updated_at else None,
    }


def _page_dict(p):
    return {
        "id": str(p.id), "slug": p.slug, "title": p.title, "content": p.content,
        "isPublished": p.is_published, "publishedAt": p.published_at.isoformat() if p.published_at else None,
        "createdAt": p.created_at.isoformat() if p.created_at else None, "updatedAt": p.updated_at.isoformat() if p.updated_at else None,
    }


@api_view(["GET", "PUT"])
@authentication_classes([AdminSessionAuthentication])
@permission_classes([IsAdminAuthenticated, HasAdminPermission])
def admin_cms_settings(request):
    denied = _deny_origin(request)
    if denied: return denied
    if request.method == "GET":
        admin_cms_settings.required_permission = "categories:read"
        # permission already checked by DRF? HasAdminPermission reads view.required_permission at check time; but we set after - workaround:
        if not _has_perm(request, "categories:read"):
            return _forbidden("categories:read")
        try:
            s = SiteSetting.objects.filter(key="default").first()
        except Exception:
            return _migration_pending()
        return Response({"success": True, "data": _setting_dict(s)})
    # PUT
    if not _has_perm(request, "categories:write"):
        return _forbidden("categories:write")
    data = request.data if isinstance(request.data, dict) else {}
    try:
        s, _ = SiteSetting.objects.get_or_create(key="default", defaults={"created_at": timezone.now(), "updated_at": timezone.now()})
        for field, key in [("brand_name","brandName"),("logo_url","logoUrl"),("favicon_url","faviconUrl"),("primary_color","primaryColor"),("secondary_color","secondaryColor"),("accent_color","accentColor"),("instagram_url","instagramUrl"),("whatsapp_url","whatsappUrl"),("contact_email","contactEmail"),("footer_text","footerText"),("announcement_text","announcementText")]:
            if key in data:
                setattr(s, field, data.get(key) or None)
        s.updated_at = timezone.now()
        if not s.created_at:
            s.created_at = timezone.now()
        s.save()
    except Exception as e:
        if "no such table" in str(e).lower() or "relation" in str(e).lower():
            return _migration_pending()
        raise
    return Response({"success": True, "data": _setting_dict(s)})


@api_view(["GET", "POST"])
@authentication_classes([AdminSessionAuthentication])
@permission_classes([IsAdminAuthenticated, HasAdminPermission])
def admin_cms_banners(request):
    denied = _deny_origin(request)
    if denied: return denied
    if request.method == "GET":
        if not _has_perm(request, "categories:read"): return _forbidden("categories:read")
        try:
            items = HomeBanner.objects.all().order_by("position", "-created_at")
        except Exception:
            return _migration_pending()
        return Response({"success": True, "data": {"items": [_banner_dict(b) for b in items]}})
    if not _has_perm(request, "categories:write"): return _forbidden("categories:write")
    data = request.data if isinstance(request.data, dict) else {}
    image_url = (data.get("imageUrl") or "").strip()
    if not image_url:
        return Response({"success": False, "error": {"code": "INVALID_INPUT", "message": "imageUrl é obrigatório."}}, status=400)
    publish = bool(data.get("publish")) or bool(data.get("isActive") and data.get("publish"))
    now = timezone.now()
    try:
        b = HomeBanner.objects.create(
            title=data.get("title") or None, subtitle=data.get("subtitle") or None, image_url=image_url,
            link_url=data.get("linkUrl") or None, button_label=data.get("buttonLabel") or None,
            position=int(data.get("position") or 0), is_active=bool(data.get("isActive", True)),
            published_at=now if publish else None, created_at=now, updated_at=now,
        )
    except Exception:
        return _migration_pending()
    return Response({"success": True, "data": _banner_dict(b)}, status=201)


@api_view(["PATCH"])
@authentication_classes([AdminSessionAuthentication])
@permission_classes([IsAdminAuthenticated, HasAdminPermission])
def admin_cms_banner_detail(request, banner_id):
    denied = _deny_origin(request)
    if denied: return denied
    if not _has_perm(request, "categories:write"): return _forbidden("categories:write")
    b = HomeBanner.objects.filter(id=banner_id).first()
    if not b: return Response({"success": False, "error": {"code": "NOT_FOUND", "message": "Banner not found."}}, status=404)
    data = request.data if isinstance(request.data, dict) else {}
    for field, key in [("title","title"),("subtitle","subtitle"),("image_url","imageUrl"),("link_url","linkUrl"),("button_label","buttonLabel")]:
        if key in data: setattr(b, field, data.get(key) or None)
    if "position" in data: b.position = int(data.get("position") or 0)
    if "isActive" in data: b.is_active = bool(data.get("isActive"))
    if data.get("publish"): b.is_active = True; b.published_at = timezone.now()
    if data.get("unpublish"): b.is_active = False; b.published_at = None
    b.updated_at = timezone.now()
    b.save()
    return Response({"success": True, "data": _banner_dict(b)})


@api_view(["GET", "POST"])
@authentication_classes([AdminSessionAuthentication])
@permission_classes([IsAdminAuthenticated, HasAdminPermission])
def admin_cms_pages(request):
    denied = _deny_origin(request)
    if denied: return denied
    if request.method == "GET":
        if not _has_perm(request, "categories:read"): return _forbidden("categories:read")
        try:
            items = CmsPage.objects.all().order_by("-updated_at")
        except Exception:
            return _migration_pending()
        return Response({"success": True, "data": {"items": [_page_dict(p) for p in items]}})
    if not _has_perm(request, "categories:write"): return _forbidden("categories:write")
    data = request.data if isinstance(request.data, dict) else {}
    slug = (data.get("slug") or "").strip()
    title = (data.get("title") or "").strip()
    content = str(data.get("content") or "")
    if not slug or not title or not content:
        return Response({"success": False, "error": {"code": "INVALID_INPUT", "message": "slug, title e content são obrigatórios."}}, status=400)
    if CmsPage.objects.filter(slug=slug).exists():
        return Response({"success": False, "error": {"code": "CONFLICT", "message": "Slug já existe."}}, status=400)
    now = timezone.now()
    publish = bool(data.get("publish"))
    p = CmsPage.objects.create(slug=slug, title=title, content=content, is_published=publish, published_at=now if publish else None, created_at=now, updated_at=now)
    return Response({"success": True, "data": _page_dict(p)}, status=201)


@api_view(["PATCH"])
@authentication_classes([AdminSessionAuthentication])
@permission_classes([IsAdminAuthenticated, HasAdminPermission])
def admin_cms_page_detail(request, page_id):
    denied = _deny_origin(request)
    if denied: return denied
    if not _has_perm(request, "categories:write"): return _forbidden("categories:write")
    p = CmsPage.objects.filter(id=page_id).first()
    if not p: return Response({"success": False, "error": {"code": "NOT_FOUND", "message": "Page not found."}}, status=404)
    data = request.data if isinstance(request.data, dict) else {}
    if "slug" in data:
        slug = (data.get("slug") or "").strip()
        if not slug: return Response({"success": False, "error": {"code": "INVALID_INPUT", "message": "slug inválido."}}, status=400)
        if CmsPage.objects.filter(slug=slug).exclude(id=p.id).exists():
            return Response({"success": False, "error": {"code": "CONFLICT", "message": "Slug já existe."}}, status=400)
        p.slug = slug
    if "title" in data: p.title = (data.get("title") or "").strip()
    if "content" in data: p.content = str(data.get("content") or "")
    if data.get("publish"): p.is_published = True; p.published_at = timezone.now()
    if data.get("unpublish"): p.is_published = False; p.published_at = None
    if "isPublished" in data and not data.get("publish") and not data.get("unpublish"):
        p.is_published = bool(data.get("isPublished"))
        if p.is_published and not p.published_at: p.published_at = timezone.now()
    p.updated_at = timezone.now()
    p.save()
    return Response({"success": True, "data": _page_dict(p)})


# Public CMS content endpoint (frontend may consume /api/v1/public/content)
from rest_framework.decorators import api_view as _api_view, authentication_classes as _ac, permission_classes as _pc
from rest_framework.permissions import AllowAny as _AllowAny

@_api_view(["GET"])
@_ac([])
@_pc([_AllowAny])
def public_content(request):
    try:
        settings_obj = SiteSetting.objects.filter(key="default").first()
        banners = list(HomeBanner.objects.filter(is_active=True).order_by("position", "-created_at"))
        pages = list(CmsPage.objects.filter(is_published=True).order_by("-updated_at"))
    except Exception:
        return _migration_pending()
    return Response({"success": True, "data": {"settings": _setting_dict(settings_obj), "banners": [_banner_dict(b) for b in banners], "pages": [_page_dict(p) for p in pages]}})


def _has_perm(request, key):
    role = getattr(getattr(request, "user", None), "role", None)
    from apps.accounts.permissions import ROLE_PERMISSIONS
    return bool(role and role in ROLE_PERMISSIONS.get(key, []))


def _forbidden(key):
    return Response({"success": False, "error": {"code": "FORBIDDEN", "message": f"Permission denied: '{key}' requires appropriate role."}}, status=403)


def _migration_pending():
    return Response({"success": False, "error": {"code": "SERVICE_UNAVAILABLE", "message": "CMS storage not available (migration pending)."}}, status=503)
