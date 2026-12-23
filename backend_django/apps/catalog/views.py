from rest_framework.decorators import api_view, authentication_classes, permission_classes
from rest_framework.permissions import AllowAny
from rest_framework.response import Response
from django.db.models import Q, Count, Sum
from django.db import transaction
from apps.core.pagination import parse_page, pagination_payload
from django.utils import timezone
from apps.accounts.authentication import AdminSessionAuthentication
from apps.accounts.permissions import IsAdminAuthenticated
from apps.core.security import is_trusted_origin
from apps.inventory.sales import fill_missing_costs
from .models import Category, Product, ProductImage, Size, ProductVariant
from .sizes import canonical_size
from .slugify import generate_unique_slug
from django.db import IntegrityError


def _deny(request):
    if request.method in ("POST","PUT","PATCH","DELETE") and not is_trusted_origin(request):
        return Response({"success": False, "error": {"code": "FORBIDDEN", "message": "Invalid request origin."}}, status=403)
    return None

def _perm(request, key):
    from apps.accounts.permissions import ROLE_PERMISSIONS
    role = getattr(getattr(request,'user',None),'role',None)
    return bool(role and role in ROLE_PERMISSIONS.get(key, []))

def _forbidden(key):
    return Response({"success": False, "error": {"code":"FORBIDDEN","message":f"Permission denied: '{key}' requires appropriate role."}}, status=403)


PUBLIC_SORTS = {
    "recent": ("-created_at",),
    "price_asc": ("price_pix_cents", "-created_at"),
    "price_desc": ("-price_pix_cents", "-created_at"),
    "name": ("name",),
}


def _public_queryset():
    from django.db.models import Prefetch

    return (
        Product.objects.filter(is_active=True)
        .select_related('category')
        .prefetch_related(
            Prefetch('images', queryset=ProductImage.objects.order_by('position', 'created_at')),
            'variants__size', 'variants__inventory',
        )
    )


def _public_product(p):
    images = list(p.images.all())  # já ordenadas pelo Prefetch (sem consulta extra por produto)
    return {
        "id": str(p.id), "externalKey": p.external_key, "name": p.name, "slug": p.slug,
        "section": p.section, "description": p.description,
        "pricePixCents": p.price_pix_cents, "priceNormalCents": p.price_normal_cents,
        "category": {"id": str(p.category_id), "name": p.category.name, "slug": p.category.slug} if p.category_id else None,
        "images": [{"id": str(i.id), "url": i.url, "altText": i.alt_text, "position": i.position, "isPrimary": i.is_primary} for i in images],
        "variants": _public_variants(p),
    }


def _cents_param(value):
    try:
        v = int(str(value).strip())
        return v if v >= 0 else None
    except (TypeError, ValueError):
        return None


@api_view(["GET"])
@authentication_classes([])
@permission_classes([AllowAny])
def public_products(request):
    """Vitrine pública. Sem ``page`` devolve tudo (compatível com a loja atual).

    Filtros opcionais: q, section, category, size, minPrice/maxPrice (centavos, preço PIX),
    available=1 (só com estoque), sort=recent|price_asc|price_desc|name, page/pageSize.
    """
    params = request.query_params
    qs = _public_queryset()
    q = (params.get('q') or '').strip()[:80]
    section = (params.get('section') or '').strip()
    category = (params.get('category') or '').strip()
    size = (params.get('size') or '').strip()[:50]
    if q:
        for term in q.split()[:5]:
            qs = qs.filter(Q(name__icontains=term) | Q(category__name__icontains=term)
                           | Q(description__icontains=term) | Q(external_key__icontains=term))
    if section: qs = qs.filter(section=section)
    if category:
        import uuid as _uuid
        cat_q = Q(category__slug=category)
        try:
            cat_q |= Q(category__id=_uuid.UUID(category))
        except ValueError:
            pass
        qs = qs.filter(cat_q)
    if size:
        qs = qs.filter(variants__is_active=True, variants__size__label=size).distinct()
    min_price = _cents_param(params.get('minPrice'))
    max_price = _cents_param(params.get('maxPrice'))
    if min_price is not None: qs = qs.filter(price_pix_cents__gte=min_price)
    if max_price is not None: qs = qs.filter(price_pix_cents__lte=max_price)
    qs = qs.order_by(*PUBLIC_SORTS.get(params.get('sort') or 'recent', PUBLIC_SORTS['recent']))

    items = [_public_product(p) for p in qs]
    if params.get('available') in ('1', 'true'):
        items = [i for i in items if any(v["inStock"] for v in i["variants"])]
    if params.get('page') is None:
        return Response({"success": True, "data": {"items": items}})
    page, page_size = parse_page(request, default_size=24, max_size=60)
    total = len(items)
    return Response({"success": True, "data": {
        "items": items[(page - 1) * page_size: page * page_size],
        "pagination": pagination_payload(page, page_size, total),
    }})


def _public_variants(product):
    """Tamanhos ativos com disponibilidade (físico menos reservado). Não expõe a contagem exata."""
    out = []
    variants = [v for v in product.variants.all() if v.is_active]
    variants.sort(key=lambda v: (v.size.sort_order if v.size_id else 999, v.size.label if v.size_id else ''))
    for v in variants:
        inv = getattr(v, 'inventory', None)
        available = max(0, (inv.quantity_on_hand - inv.quantity_reserved)) if inv else 0
        out.append({"id": str(v.id), "size": v.size.label if v.size_id else None, "isActive": True,
                    "inStock": available > 0, "maxQuantity": min(available, 10)})
    return out


@api_view(["GET"])
@authentication_classes([])
@permission_classes([AllowAny])
def public_product_detail(request, external_key):
    p = _public_queryset().filter(external_key=external_key).first()
    if not p: return Response({"success": False, "error": {"code":"NOT_FOUND","message":"Product not found."}}, status=404)
    # Mesmo formato da vitrine: disponibilidade sem expor a contagem exata do estoque.
    return Response({"success": True, "data": {"product": _public_product(p)}})


@api_view(["GET", "POST"])
@authentication_classes([AdminSessionAuthentication])
@permission_classes([IsAdminAuthenticated])
def admin_products(request):
    denied=_deny(request)
    if denied: return denied
    if request.method == 'GET':
        if not _perm(request,'products:read'): return _forbidden('products:read')
        qs = Product.objects.select_related('category').prefetch_related('images').annotate(
            items_count=Count('variants', distinct=True),
            stock_on_hand=Sum('variants__inventory__quantity_on_hand'),
            stock_reserved=Sum('variants__inventory__quantity_reserved'),
        )
        q=(request.query_params.get('name') or '').strip()
        category_id=request.query_params.get('categoryId')
        section=request.query_params.get('section')
        is_active=request.query_params.get('isActive')
        if q: qs = qs.filter(Q(name__icontains=q)|Q(slug__icontains=q))
        if category_id: qs = qs.filter(category_id=category_id)
        if section: qs = qs.filter(section=section)
        if is_active in ('true','false'): qs = qs.filter(is_active=(is_active=='true'))
        page, page_size = parse_page(request, default_size=20, max_size=50)
        total=qs.count()
        items=[]
        for p in qs.order_by('-created_at')[(page-1)*page_size:page*page_size]:
            primary = next((im for im in p.images.all() if im.is_primary), None) or (list(p.images.all())[:1] or [None])[0]
            items.append({"id":str(p.id),"externalKey":p.external_key,"name":p.name,"slug":p.slug,"section":p.section,"pricePixCents":p.price_pix_cents,"priceNormalCents":p.price_normal_cents,"isActive":p.is_active,"category":({"id":str(p.category.id),"name":p.category.name,"slug":p.category.slug} if p.category_id else None),"primaryImage": ( {"url":primary.url} if primary else None),"primaryImageUrl": (primary.url if primary else None),"variantsCount":getattr(p,'items_count',0),"stockOnHand":int(getattr(p,'stock_on_hand',None) or 0),"stockAvailable":int((getattr(p,'stock_on_hand',None) or 0)-(getattr(p,'stock_reserved',None) or 0)),"createdAt":p.created_at.isoformat() if p.created_at else None})
        return Response({"success":True,"data":{"items":items,"pagination":pagination_payload(page,page_size,total)}})
    # POST create
    if not _perm(request,'products:create'): return _forbidden('products:create')
    data=request.data if isinstance(request.data,dict) else {}
    name=(data.get('name') or '').strip(); category_id=data.get('categoryId')
    if not name or not category_id or data.get('pricePixCents') is None:
        return Response({"success":False,"error":{"code":"INVALID_INPUT","message":"Campos obrigatórios faltando (nome, categoria, preço Pix)."}}, status=400)
    if not Category.objects.filter(id=category_id).exists():
        return Response({"success":False,"error":{"code":"INVALID_CATEGORY","message":"Categoria inválida."}}, status=400)
    prices, price_error = _clean_prices(data, require_pix=True)
    if price_error: return price_error
    section_error = _clean_section(data)
    if section_error: return section_error
    measures, measures_error = _clean_measures(data)
    if measures_error: return measures_error
    # Slug gerado automaticamente no backend (sem preenchimento manual). Colisão tratada com sufixo.
    now=timezone.now()
    p=None
    with transaction.atomic():
        p = _create_product_with_children(data, name, category_id, prices, now)
        if p is not None and measures:
            Product.objects.filter(id=p.id).update(**measures)
    if p is None:
        return Response({"success":False,"error":{"code":"CONFLICT","message":"Não foi possível gerar um slug único para o produto."}}, status=409)
    return Response({"success":True,"data":{"id":str(p.id)}}, status=201)


def _create_product_with_children(data, name, category_id, prices, now):
    p=None
    for _ in range(20):
        slug = generate_unique_slug(Product, name)
        external_key=(data.get('externalKey') or slug).strip() or slug
        if Product.objects.filter(external_key=external_key).exclude(slug=slug).exists():
            external_key = slug
        try:
            with transaction.atomic():
                p=Product.objects.create(external_key=external_key,name=name,slug=slug,category_id=category_id,description=data.get('description'),section=data.get('section') or 'COLECAO',price_pix_cents=prices['pricePixCents'],price_normal_cents=prices.get('priceNormalCents'),cost_cents=prices.get('costCents'),is_active=bool(data.get('isActive',True)),created_at=now,updated_at=now)
            break
        except IntegrityError:
            p=None
            continue
    if p is None:
        return None
    for idx,img in enumerate(data.get('images') or []):
        if isinstance(img,dict) and img.get('url'):
            ProductImage.objects.create(product=p,url=img['url'],local_path=img.get('localPath'),srcset=img.get('srcset'),alt_text=img.get('altText'),position=_safe_int(img.get('position'),idx),is_primary=bool(img.get('isPrimary', idx==0)),created_at=now,updated_at=now)
    for v in (data.get('variants') or []):
        label=canonical_size(v.get('sizeLabel'))
        if not label: continue
        size,_=Size.objects.get_or_create(label=label, defaults={'sort_order':0,'created_at':now,'updated_at':now})
        ProductVariant.objects.get_or_create(product=p,size=size, defaults={'is_active':bool(v.get('isActive',True)),'created_at':now,'updated_at':now})
    return p


def _safe_int(value, default):
    try:
        return int(value)
    except (TypeError, ValueError):
        return default


def _invalid(message, code="INVALID_INPUT"):
    return Response({"success":False,"error":{"code":code,"message":message}}, status=400)


def _parse_cents(value):
    if isinstance(value, bool):
        raise ValueError
    if isinstance(value, float):
        if value != int(value):
            raise ValueError
        value = int(value)
    cents = int(str(value).strip())
    if cents < 0 or cents > 100_000_000:
        raise ValueError
    return cents


def _clean_prices(data, require_pix=False):
    out = {}
    if 'pricePixCents' in data or require_pix:
        try:
            out['pricePixCents'] = _parse_cents(data.get('pricePixCents'))
        except (TypeError, ValueError):
            return None, _invalid("Preço Pix inválido. Informe um valor em centavos maior ou igual a zero.")
    if 'priceNormalCents' in data:
        raw = data.get('priceNormalCents')
        if raw is None or raw == '':
            out['priceNormalCents'] = None
        else:
            try:
                out['priceNormalCents'] = _parse_cents(raw)
            except (TypeError, ValueError):
                return None, _invalid("Preço normal inválido.")
    if 'costCents' in data:
        raw = data.get('costCents')
        if raw is None or raw == '':
            out['costCents'] = None
        else:
            try:
                out['costCents'] = _parse_cents(raw)
            except (TypeError, ValueError):
                return None, _invalid("Custo inválido.")
    return out, None


MEASURE_FIELDS = {"weightGrams": ("weight_grams", 1, 30000, "Peso"), "lengthCm": ("length_cm", 1, 200, "Comprimento"),
                  "widthCm": ("width_cm", 1, 200, "Largura"), "heightCm": ("height_cm", 1, 200, "Altura")}


def _clean_measures(data):
    """Peso (g) e medidas (cm) da peça embalada. Vazio limpa o campo (frete volta a ser cotado à mão)."""
    out = {}
    for key, (column, low, high, label) in MEASURE_FIELDS.items():
        if key not in data:
            continue
        raw = data.get(key)
        if raw in (None, ""):
            out[column] = None
            continue
        try:
            value = int(raw)
        except (TypeError, ValueError):
            value = None
        if value is None or isinstance(raw, bool) or not (low <= value <= high):
            unit = "g" if key == "weightGrams" else "cm"
            return None, _invalid(f"{label} inválido: use um número inteiro de {low} a {high} {unit}.")
        out[column] = value
    return out, None


def _clean_section(data):
    from .models import ProductSection
    if 'section' in data and data.get('section') and data.get('section') not in [c[0] for c in ProductSection.choices]:
        return _invalid("Seção inválida.")
    return None


@api_view(["GET","PATCH","DELETE"])
@authentication_classes([AdminSessionAuthentication])
@permission_classes([IsAdminAuthenticated])
def admin_product_detail(request, product_id):
    denied=_deny(request)
    if denied: return denied
    p=Product.objects.filter(id=product_id).select_related('category').prefetch_related('images','variants__size','variants__inventory').first()
    if not p: return Response({"success":False,"error":{"code":"NOT_FOUND","message":"Product not found."}}, status=404)
    if request.method=='GET':
        if not _perm(request,'products:read'): return _forbidden('products:read')
        return Response({"success":True,"data":{"product":{
            "id":str(p.id),"externalKey":p.external_key,"name":p.name,"slug":p.slug,"categoryId":str(p.category_id),"description":p.description,"section":p.section,
            "pricePixCents":p.price_pix_cents,"priceNormalCents":p.price_normal_cents,"isActive":p.is_active,
            # Custo só para quem edita produto.
            **({"costCents":p.cost_cents} if _perm(request,'products:update') else {}),
            "weightGrams":p.weight_grams,"lengthCm":p.length_cm,"widthCm":p.width_cm,"heightCm":p.height_cm,
            "category":{"id":str(p.category.id),"name":p.category.name,"slug":p.category.slug} if p.category_id else None,
            "images":[{"id":str(i.id),"url":i.url,"localPath":i.local_path,"altText":i.alt_text,"position":i.position,"isPrimary":i.is_primary} for i in p.images.all().order_by('position','created_at')],
            "variants":[{"id":str(v.id),"isActive":v.is_active,"size":{"id":str(v.size.id),"label":v.size.label},"inventory":({"quantityOnHand":v.inventory.quantity_on_hand,"quantityReserved":v.inventory.quantity_reserved,"minStock":v.inventory.min_stock} if hasattr(v,'inventory') and v.inventory else None)} for v in p.variants.all().order_by('size__sort_order','size__label')],
        }}})
    if request.method=='DELETE':
        if not _perm(request,'products:delete'): return _forbidden('products:delete')
        Product.objects.filter(id=p.id).update(is_active=False, updated_at=timezone.now())
        return Response({"success":True,"data":{"id":str(p.id),"isActive":False}})
    # PATCH
    if not _perm(request,'products:update'): return _forbidden('products:update')
    data=request.data if isinstance(request.data,dict) else {}
    if 'name' in data and not (data.get('name') or '').strip():
        return _invalid("Nome do produto é obrigatório.")
    prices, price_error = _clean_prices(data)
    if price_error: return price_error
    section_error = _clean_section(data)
    if section_error: return section_error
    if 'categoryId' in data and not Category.objects.filter(id=data.get('categoryId')).exists():
        return Response({"success":False,"error":{"code":"INVALID_CATEGORY","message":"Categoria inválida."}}, status=400)
    measures, measures_error = _clean_measures(data)
    if measures_error: return measures_error
    with transaction.atomic():
        _apply_product_patch(p, data, prices)
        if prices.get('costCents') is not None:
            fill_missing_costs(p.id, prices['costCents'])
        if measures:
            Product.objects.filter(id=p.id).update(**measures)
    return Response({"success":True,"data":{"id":str(p.id)}})


def _apply_product_patch(p, data, prices):
    if 'name' in data: p.name=(data.get('name') or '').strip()
    # Slug preservado (não alterado em edição) para manter URLs históricas.
    if 'externalKey' in data:
        ext=(data.get('externalKey') or '').strip()
        if ext:
            p.external_key = ext
    if 'categoryId' in data:
        p.category_id=data['categoryId']
    if 'description' in data: p.description=data.get('description')
    if 'section' in data: p.section=data.get('section') or p.section
    if 'pricePixCents' in prices: p.price_pix_cents=prices['pricePixCents']
    if 'priceNormalCents' in prices: p.price_normal_cents=prices['priceNormalCents']
    if 'costCents' in prices: p.cost_cents=prices['costCents']
    if 'isActive' in data: p.is_active=bool(data['isActive'])
    p.updated_at=timezone.now(); p.save()
    if 'images' in data:
        ProductImage.objects.filter(product=p).delete()
        now=timezone.now()
        for idx,img in enumerate(data.get('images') or []):
            if isinstance(img,dict) and img.get('url'):
                ProductImage.objects.create(product=p,url=img['url'],local_path=img.get('localPath'),srcset=img.get('srcset'),alt_text=img.get('altText'),position=_safe_int(img.get('position'),idx),is_primary=bool(img.get('isPrimary', idx==0)),created_at=now,updated_at=now)
    if 'variants' in data:
        # replace variants (simple approach)
        now=timezone.now()
        keep_ids=[]
        wanted={}  # Grafias do mesmo tamanho contam uma vez; vale "ativo" se alguma estiver ativa.
        for v in (data.get('variants') or []):
            label=canonical_size(v.get('sizeLabel'))
            if label: wanted[label]=wanted.get(label,False) or bool(v.get('isActive',True))
        for label, active in wanted.items():
            size,_=Size.objects.get_or_create(label=label, defaults={'sort_order':0,'created_at':now,'updated_at':now})
            obj, _ = ProductVariant.objects.get_or_create(product=p,size=size, defaults={'is_active':active,'created_at':now,'updated_at':now})
            obj.is_active=active; obj.updated_at=now; obj.save(update_fields=['is_active','updated_at'])
            keep_ids.append(obj.id)
        # Variantes fora da lista são DESATIVADAS, nunca apagadas: apagar removeria o
        # estoque (CASCADE) e falharia/perderia vínculo com movimentações e pedidos.
        if keep_ids:
            ProductVariant.objects.filter(product=p, is_active=True).exclude(id__in=keep_ids).update(is_active=False, updated_at=now)


@api_view(["PATCH"])
@authentication_classes([AdminSessionAuthentication])
@permission_classes([IsAdminAuthenticated])
def admin_product_toggle(request, product_id):
    denied=_deny(request)
    if denied: return denied
    if not _perm(request,'products:toggle'): return _forbidden('products:toggle')
    p=Product.objects.filter(id=product_id).first()
    if not p: return Response({"success":False,"error":{"code":"NOT_FOUND","message":"Product not found."}}, status=404)
    p.is_active = not p.is_active; p.updated_at=timezone.now(); p.save(update_fields=['is_active','updated_at'])
    return Response({"success":True,"data":{"id":str(p.id),"isActive":p.is_active}})


from django.http import JsonResponse
from django.views.decorators.csrf import csrf_exempt

def _authenticate_admin_request(request):
    from apps.accounts.authentication import AdminSessionAuthentication
    try:
        auth = AdminSessionAuthentication().authenticate(request)
    except Exception:
        return None, JsonResponse({"success": False, "error": {"code": "UNAUTHORIZED", "message": "Invalid or expired session."}}, status=401)
    if not auth:
        return None, JsonResponse({"success": False, "error": {"code": "UNAUTHORIZED", "message": "Authentication required."}}, status=401)
    request.user = auth[0]
    return auth[0], None

STORAGE_MESSAGES = {
    'insufficient_scope': ("A chave do Blob não tem permissão para enviar arquivos ({scope}). Ajuste as permissões da chave no painel da Cube.", 503),
    'invalid_api_key': ("A chave do Blob é inválida ou foi revogada. Atualize a chave no painel da Cube.", 503),
    'missing_key': ("O armazenamento de fotos não está configurado no servidor.", 503),
    'blob_not_in_plan': ("O plano da hospedagem não inclui o Blob.", 503),
    'blob_quota_exceeded': ("O espaço de armazenamento de fotos está cheio.", 507),
    'file_too_large': ("A foto passa do limite do armazenamento.", 413),
    'rate_limit_exceeded': ("Muitos envios seguidos. Aguarde um instante e envie de novo.", 429),
    'too_many_requests': ("Muitos envios seguidos. Aguarde um instante e envie de novo.", 429),
}


def _storage_error_message(exc):
    """Mensagem para o painel, sem chave nem detalhes internos. A foto não foi salva."""
    code = getattr(exc, 'code', '') or ''
    if code in STORAGE_MESSAGES:
        text, status = STORAGE_MESSAGES[code]
        return text.format(scope=getattr(exc, 'required_scope', '') or 'blob:write'), status
    if code == 'network' or getattr(exc, 'status', None) in (502, 503, 504):
        return "O armazenamento de fotos está indisponível agora. Nada foi alterado; envie a foto de novo em instantes.", 503
    return "Falha ao armazenar imagem. Nada foi alterado; tente de novo.", 500


@csrf_exempt
def admin_product_image_upload(request, product_id):
    if request.method != 'POST':
        return JsonResponse({"success": False, "error": {"code": "METHOD_NOT_ALLOWED", "message": "Method not allowed."}}, status=405)
    denied=_deny(request)
    if denied:
        return JsonResponse(denied.data, status=denied.status_code)
    user, err = _authenticate_admin_request(request)
    if err: return err
    if not _perm(request,'products:update'):
        r=_forbidden('products:update'); return JsonResponse(r.data, status=r.status_code)
    p=Product.objects.filter(id=product_id).first()
    if not p: return JsonResponse({"success":False,"error":{"code":"NOT_FOUND","message":"Product not found."}}, status=404)

    import os
    from django.conf import settings
    from apps.core.storage import get_product_image_storage

    # Compatibility: frontend sends raw binary body (image/*) like Express express.raw().
    content_type = (request.content_type or '').split(';')[0].strip().lower()
    raw = b''
    filename = 'upload.bin'
    if content_type in ('image/jpeg','image/png','image/webp'):
        raw = request.body or b''
        ext = { 'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp' }.get(content_type, '.bin')
        filename = f"upload{ext}"
    else:
        f = request.FILES.get('file') or request.FILES.get('image')
        if not f:
            return JsonResponse({"success":False,"error":{"code":"UNSUPPORTED_MEDIA_TYPE","message":"Tipo de arquivo não suportado. Use image/jpeg, image/png ou image/webp."}}, status=415)
        filename = f.name or filename
        content_type = (getattr(f, 'content_type', '') or '').lower()
        if content_type not in ('image/jpeg','image/png','image/webp'):
            return JsonResponse({"success":False,"error":{"code":"UNSUPPORTED_MEDIA_TYPE","message":"Tipo de arquivo não suportado. Use image/jpeg, image/png ou image/webp."}}, status=415)
        raw = b''.join(chunk for chunk in f.chunks())

    max_bytes = int(getattr(settings, 'PRODUCT_IMAGE_MAX_BYTES', 5*1024*1024))
    max_count = int(getattr(settings, 'PRODUCT_IMAGE_MAX_COUNT', 8))
    if not raw:
        return JsonResponse({"success":False,"error":{"code":"INVALID_INPUT","message":"Arquivo vazio."}}, status=400)
    if len(raw) > max_bytes:
        return JsonResponse({"success":False,"error":{"code":"PAYLOAD_TOO_LARGE","message":"Arquivo excede o limite de 5MB."}}, status=413)

    count = ProductImage.objects.filter(product=p).count()
    if count >= max_count:
        return JsonResponse({"success":False,"error":{"code":"LIMIT_REACHED","message":f"Limite de {max_count} imagens por produto."}}, status=409)

    # Nome estável pelo conteúdo: a mesma foto no mesmo produto não vira dois arquivos.
    import hashlib
    stable_name = f"{str(p.id).replace('-', '')[:8]}-{hashlib.sha256(raw).hexdigest()[:32]}"
    if ProductImage.objects.filter(product=p, url__contains=stable_name).exists():
        return JsonResponse({"success":False,"error":{"code":"DUPLICATE_IMAGE","message":"Esta foto já está neste produto."}}, status=409)

    # Save to configured storage backend (local dev / persistent mounted volume / S3-compatible).
    try:
        stored = get_product_image_storage().save(content=raw, content_type=content_type, filename=filename, stable_name=stable_name)
    except Exception as exc:
        # Só o tipo e a mensagem (CubeBlobError nunca inclui a chave).
        import logging
        logging.getLogger('myller.storage').warning('Falha ao armazenar imagem: %s: %s', type(exc).__name__, exc)
        message, status = _storage_error_message(exc)
        return JsonResponse({"success":False,"error":{"code":"STORAGE_ERROR","reason":getattr(exc, 'code', '') or None,"message":message}}, status=status)

    now=timezone.now()
    try:
        img = ProductImage.objects.create(product=p,url=stored.url,local_path=stored.local_path,srcset=None,alt_text=None,position=count,is_primary=(count==0),created_at=now,updated_at=now)
    except Exception:
        # DB failed after storage write; best-effort cleanup of orphan file/object.
        try:
            get_product_image_storage().delete(storage_key=stored.storage_key, local_path=stored.local_path, url=stored.url)
        except Exception:
            pass
        return JsonResponse({"success":False,"error":{"code":"DB_ERROR","message":"Falha ao salvar metadados da imagem."}}, status=500)

    return JsonResponse({"success":True,"data":{"id":str(img.id),"productId":str(p.id),"url":img.url,"localPath":img.local_path,"srcset":img.srcset,"altText":img.alt_text,"position":img.position,"isPrimary":img.is_primary,"createdAt":img.created_at.isoformat() if img.created_at else None,"updatedAt":img.updated_at.isoformat() if img.updated_at else None}}, status=201)


@api_view(["DELETE"])
@authentication_classes([AdminSessionAuthentication])
@permission_classes([IsAdminAuthenticated])
def admin_product_image_delete(request, product_id, image_id):
    denied=_deny(request)
    if denied: return denied
    if not _perm(request,'products:update'): return _forbidden('products:update')
    img = ProductImage.objects.filter(id=image_id, product_id=product_id).first()
    if not img: return Response({"success":False,"error":{"code":"NOT_FOUND","message":"Image not found."}}, status=404)
    # DB-first: confirm DB deletion before physical/object cleanup.
    url, local_path = img.url, img.local_path
    img.delete()
    try:
        from apps.core.storage import get_product_image_storage
        get_product_image_storage().delete(local_path=local_path, url=url)
    except Exception:
        # Orphan cleanup failure should not make DB deletion look failed.
        pass
    return Response({"success":True,"data":{"deleted":True}})


@api_view(["GET","POST"])
@authentication_classes([AdminSessionAuthentication])
@permission_classes([IsAdminAuthenticated])
def admin_categories(request):
    denied=_deny(request)
    if denied: return denied
    if request.method=='GET':
        if not _perm(request,'categories:read'): return _forbidden('categories:read')
        items=[]
        for c in Category.objects.annotate(productsCount=Count('products')).order_by('sort_order','name'):
            items.append({"id":str(c.id),"name":c.name,"slug":c.slug,"sortOrder":c.sort_order,"isActive":c.is_active,"_count":{"products":getattr(c,'productsCount',0)}})
        return Response({"success":True,"data":{"items":items}})
    if not _perm(request,'categories:write'): return _forbidden('categories:write')
    data=request.data if isinstance(request.data,dict) else {}
    name=(data.get('name') or '').strip()
    if not name: return Response({"success":False,"error":{"code":"INVALID_INPUT","message":"Nome da categoria é obrigatório."}}, status=400)
    if Category.objects.filter(name=name).exists(): return Response({"success":False,"error":{"code":"CONFLICT","message":"Categoria já existe."}}, status=400)
    now=timezone.now()
    c=None
    for _ in range(20):
        slug = generate_unique_slug(Category, name)
        try:
            c=Category.objects.create(name=name,slug=slug,sort_order=int(data.get('sortOrder') or 0),is_active=bool(data.get('isActive',True)),created_at=now,updated_at=now)
            break
        except IntegrityError:
            c=None
            continue
    if c is None:
        return Response({"success":False,"error":{"code":"CONFLICT","message":"Não foi possível gerar um slug único para a categoria."}}, status=409)
    return Response({"success":True,"data":{"id":str(c.id),"name":c.name,"slug":c.slug,"sortOrder":c.sort_order,"isActive":c.is_active}}, status=201)


@api_view(["PATCH"])
@authentication_classes([AdminSessionAuthentication])
@permission_classes([IsAdminAuthenticated])
def admin_category_detail(request, category_id):
    denied=_deny(request)
    if denied: return denied
    if not _perm(request,'categories:write'): return _forbidden('categories:write')
    c=Category.objects.filter(id=category_id).first()
    if not c: return Response({"success":False,"error":{"code":"NOT_FOUND","message":"Category not found."}}, status=404)
    data=request.data if isinstance(request.data,dict) else {}
    if 'name' in data: c.name=(data.get('name') or '').strip()
    # Slug preservado para não quebrar URLs históricas.
    if 'sortOrder' in data: c.sort_order=int(data.get('sortOrder') or 0)
    if 'isActive' in data: c.is_active=bool(data.get('isActive'))
    c.updated_at=timezone.now(); c.save()
    return Response({"success":True,"data":{"id":str(c.id),"name":c.name,"slug":c.slug,"sortOrder":c.sort_order,"isActive":c.is_active}})


@api_view(["GET","POST"])
@authentication_classes([AdminSessionAuthentication])
@permission_classes([IsAdminAuthenticated])
def admin_sizes(request):
    denied=_deny(request)
    if denied: return denied
    if request.method=='GET':
        if not _perm(request,'categories:read'): return _forbidden('categories:read')
        items=[{"id":str(s.id),"label":s.label,"sortOrder":s.sort_order,"_count":{"variants":s.variants.count()}} for s in Size.objects.all().order_by('sort_order','label')]
        return Response({"success":True,"data":{"items":items}})
    if not _perm(request,'categories:write'): return _forbidden('categories:write')
    data=request.data if isinstance(request.data,dict) else {}
    label=canonical_size(data.get('label'))
    if not label: return Response({"success":False,"error":{"code":"INVALID_INPUT","message":"label é obrigatório."}}, status=400)
    now=timezone.now(); s,_=Size.objects.get_or_create(label=label, defaults={'sort_order':int(data.get('sortOrder') or 0),'created_at':now,'updated_at':now})
    return Response({"success":True,"data":{"id":str(s.id),"label":s.label,"sortOrder":s.sort_order}}, status=201)


# ---------------------------------------------------------------- importação de várias peças
from django.http import HttpResponse
from rest_framework.decorators import parser_classes
from rest_framework.parsers import JSONParser, MultiPartParser
from . import bulk_import


def _import_context(create_categories):
    categories = {bulk_import._plain(c.name): c.name for c in Category.objects.all()}
    existing = set()
    for n, c, k in Product.objects.values_list('name', 'category__name', 'external_key'):
        base = (bulk_import._plain(n), bulk_import._plain(c))
        existing.add(base)
        existing.add(base + ((k or '').lower(),))
    return dict(categories=categories, existing=existing, create_categories=create_categories)


def _import_summary(rows, images=None):
    ok = sum(1 for r in rows if not r['errors'])
    out = {"rows": rows, "total": len(rows), "valid": ok, "invalid": len(rows) - ok,
           "photos": sum(len(r.get('images') or []) for r in rows)}
    if images is not None:
        # Miniaturas para a prévia: a foto vai inteira (já é o arquivo do PDF), até um teto total.
        import base64
        budget = 12 * 1024 * 1024
        for r in rows:
            thumbs = []
            for ref in r.get('images') or []:
                img = images.get(ref)
                if not img:
                    continue
                src = None
                if len(img['data']) <= 600 * 1024 and budget > 0:
                    budget -= len(img['data'])
                    src = f"data:{img['contentType']};base64," + base64.b64encode(img['data']).decode()
                thumbs.append({"ref": ref, "src": src, "width": img['width'], "height": img['height']})
            r['photos'] = thumbs
    return out


def _read_upload(request):
    upload = request.FILES.get('file')
    if not upload:
        return None, None, _invalid("Escolha um arquivo .csv, .xlsx ou .pdf.")
    if upload.size > bulk_import.MAX_PDF_BYTES:
        return None, None, _invalid("O arquivo passa de 25 MB.", "FILE_TOO_LARGE")
    try:
        rows, images = bulk_import.read_file(upload.name, upload.read())
    except bulk_import.ImportFileError as exc:
        return None, None, _invalid(str(exc), "UNREADABLE_FILE")
    return rows, images, None


def _default_category(rows, value):
    value = str(value or '').strip()[:100]
    if value:
        for r in rows:
            if not str(r.get('category') or '').strip():
                r['category'] = value
    return rows


def _truthy(v):
    return v is True or str(v or '').lower() in ('1', 'true', 'on')


@api_view(["POST"])
@authentication_classes([AdminSessionAuthentication])
@permission_classes([IsAdminAuthenticated])
@parser_classes([MultiPartParser])
def admin_products_import_preview(request):
    """Lê o arquivo e devolve a prévia (com as fotos do PDF). Não grava nada."""
    denied = _deny(request)
    if denied: return denied
    if not _perm(request, 'products:create'): return _forbidden('products:create')
    raw, images, err = _read_upload(request)
    if err: return err
    _default_category(raw, request.data.get('defaultCategory'))
    rows = bulk_import.check_rows(raw, **_import_context(_truthy(request.data.get('createCategories'))))
    return Response({"success": True, "data": _import_summary(rows, images)})


@api_view(["POST"])
@authentication_classes([AdminSessionAuthentication])
@permission_classes([IsAdminAuthenticated])
@parser_classes([JSONParser, MultiPartParser])
def admin_products_import(request):
    """Grava as linhas confirmadas na prévia, validando tudo de novo no servidor.

    JSON: {rows, createCategories, dryRun}. Com fotos do PDF: multipart com o mesmo PDF em
    ``file`` e esse JSON em ``payload``; as fotos são lidas de novo do arquivo pelo servidor.
    """
    denied = _deny(request)
    if denied: return denied
    if not _perm(request, 'products:create'): return _forbidden('products:create')
    images = {}
    if request.content_type and request.content_type.startswith('multipart/'):
        import json as _json
        try:
            data = _json.loads(request.data.get('payload') or '{}')
        except ValueError:
            return _invalid("Dados da importação inválidos.")
        if request.FILES.get('file'):
            _raw, images, err = _read_upload(request)
            if err: return err
    else:
        data = request.data
    data = data if isinstance(data, dict) else {}
    items = data.get('rows')
    if not isinstance(items, list) or not items:
        return _invalid("Nenhuma peça para importar.")
    if len(items) > bulk_import.MAX_ROWS:
        return _invalid(f"No máximo {bulk_import.MAX_ROWS} peças por vez.")
    rows = bulk_import.check_rows(bulk_import.rows_from_preview(items), **_import_context(bool(data.get('createCategories'))))
    if data.get('dryRun') is True:
        return Response({"success": True, "data": _import_summary(rows)})
    if not any(not r['errors'] for r in rows):
        return Response({"success": False, "error": {"code": "NOTHING_VALID", "message": "Nenhuma peça está pronta para importar."}, "data": _import_summary(rows)}, status=400)
    now = timezone.now()
    with transaction.atomic():
        created = bulk_import.import_rows(rows, admin_user_id=getattr(request.user, 'id', None), now=now)
    # Fotos depois de gravar as peças: um envio que falhe não desfaz o cadastro.
    saved, failed = bulk_import.save_images(created, images, now=now) if images else (0, [])
    skipped = [{"line": r['line'], "name": r['name'], "errors": r['errors']} for r in rows if r['errors']]
    return Response({"success": True, "data": {"created": created, "skipped": skipped, "photosSaved": saved, "photosFailed": failed}}, status=201)


@api_view(["GET"])
@authentication_classes([AdminSessionAuthentication])
@permission_classes([IsAdminAuthenticated])
def admin_products_import_template(request):
    if not _perm(request, 'products:create'): return _forbidden('products:create')
    resp = HttpResponse("\ufeff" + bulk_import.TEMPLATE_CSV, content_type="text/csv; charset=utf-8")
    resp["Content-Disposition"] = 'attachment; filename="modelo-importacao-pecas.csv"'
    return resp
