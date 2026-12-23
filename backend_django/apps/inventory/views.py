import uuid
from django.utils import timezone
from apps.core.pagination import parse_page
from django.db import transaction
from django.db.models import Q
from rest_framework.decorators import api_view, authentication_classes, permission_classes
from rest_framework.response import Response
from apps.accounts.authentication import AdminSessionAuthentication
from apps.accounts.permissions import IsAdminAuthenticated
from apps.core.security import is_trusted_origin
from apps.catalog.models import ProductVariant
from .models import Inventory, InventoryMovement
from .sales import SalesSelectionError, audit, dismiss, record_sale_for, regularize, restore


def _deny(request):
    if request.method in ("POST","PUT","PATCH","DELETE") and not is_trusted_origin(request):
        return Response({"success": False, "error": {"code": "FORBIDDEN", "message": "Invalid request origin."}}, status=403)
    return None

def _perm(request,key):
    from apps.accounts.permissions import ROLE_PERMISSIONS
    role=getattr(getattr(request,'user',None),'role',None)
    return bool(role and role in ROLE_PERMISSIONS.get(key,[]))
def _forbidden(key):
    return Response({"success":False,"error":{"code":"FORBIDDEN","message":f"Permission denied: '{key}' requires appropriate role."}}, status=403)


@api_view(["GET"])
@authentication_classes([AdminSessionAuthentication])
@permission_classes([IsAdminAuthenticated])
def admin_inventory(request):
    if not _perm(request,'inventory:read'): return _forbidden('inventory:read')
    q=(request.query_params.get('q') or '').strip()
    low_stock = (request.query_params.get('lowStock') or '').lower() == 'true'
    page, page_size = parse_page(request, default_size=20, max_size=100)
    qs=ProductVariant.objects.select_related('product','size','inventory').all()
    if q:
        qs=qs.filter(Q(product__name__icontains=q)|Q(product__slug__icontains=q)|Q(size__label__icontains=q))
    rows=[]
    for v in qs.order_by('product__name','size__sort_order'):
        inv = getattr(v,'inventory',None)
        on_hand = inv.quantity_on_hand if inv else 0
        reserved = inv.quantity_reserved if inv else 0
        min_stock = inv.min_stock if inv else 0
        available = on_hand - reserved
        is_low = available <= min_stock
        if low_stock and not is_low: continue
        rows.append({"variantId":str(v.id),"productId":str(v.product_id),"productName":v.product.name,"productSlug":v.product.slug,"sizeId":str(v.size_id),"sizeLabel":v.size.label,"quantityOnHand":on_hand,"quantityReserved":reserved,"quantityAvailable":available,"minStock":min_stock,"lowStock":is_low})
    total=len(rows)
    paged=rows[(page-1)*page_size:page*page_size]
    return Response({"success":True,"data":{"items":paged,"pagination":{"page":page,"pageSize":page_size,"total":total,"totalPages":max(1,(total+page_size-1)//page_size)}}})


@api_view(["GET","POST"])
@authentication_classes([AdminSessionAuthentication])
@permission_classes([IsAdminAuthenticated])
def admin_inventory_movements(request):
    denied=_deny(request)
    if denied: return denied
    if request.method=='GET':
        if not _perm(request,'inventory:read'): return _forbidden('inventory:read')
        variant_id=request.query_params.get('variantId')
        page, page_size = parse_page(request, default_size=20, max_size=100)
        qs=InventoryMovement.objects.select_related('variant__product','variant__size','created_by_admin_user').all().order_by('-created_at')
        if variant_id: qs=qs.filter(variant_id=variant_id)
        total=qs.count(); items=[]
        for m in qs[(page-1)*page_size:page*page_size]:
            items.append({"id":str(m.id),"type":m.type,"quantity":m.quantity,"reason":m.reason,"createdAt":m.created_at.isoformat() if m.created_at else None,
                          "variant":{"id":str(m.variant_id),"sizeLabel":m.variant.size.label if m.variant and m.variant.size_id else None,"product":{"id":str(m.variant.product_id),"name":m.variant.product.name,"slug":m.variant.product.slug} if m.variant else None},
                          "createdByAdmin":{"id":str(m.created_by_admin_user_id),"name":m.created_by_admin_user.name} if m.created_by_admin_user_id else None})
        return Response({"success":True,"data":{"items":items,"pagination":{"page":page,"pageSize":page_size,"total":total,"totalPages":max(1,(total+page_size-1)//page_size)}}})
    # POST
    if not _perm(request,'inventory:write'): return _forbidden('inventory:write')
    data=request.data if isinstance(request.data,dict) else {}
    variant_id=data.get('variantId'); mtype=data.get('type'); reason=(data.get('reason') or '').strip() or None
    try: qty=int(data.get('quantity'))
    except Exception: qty=0
    if not variant_id or mtype not in ('IN','OUT','ADJUSTMENT_IN','ADJUSTMENT_OUT') or qty <= 0:
        return Response({"success":False,"error":{"code":"INVALID_INPUT","message":"Dados inválidos."}}, status=400)
    if mtype in ('ADJUSTMENT_IN','ADJUSTMENT_OUT') and not reason:
        return Response({"success":False,"error":{"code":"INVALID_INPUT","message":"Motivo é obrigatório para ajustes."}}, status=400)
    variant=ProductVariant.objects.filter(id=variant_id).select_related('product').first()
    if not variant: return Response({"success":False,"error":{"code":"NOT_FOUND","message":"Variant not found."}}, status=404)
    # Chave opcional enviada pelo painel: o mesmo envio repetido (clique duplo, reenvio após
    # falha de rede) não baixa o estoque duas vezes.
    raw_key=str(data.get('idempotencyKey') or '').strip()
    idem_key=None
    if raw_key:
        if not (8 <= len(raw_key) <= 120):
            return Response({"success":False,"error":{"code":"INVALID_INPUT","message":"Chave de idempotência inválida."}}, status=400)
        idem_key=f"admin:{raw_key}"
        previous=InventoryMovement.objects.filter(idempotency_key=idem_key).first()
        if previous:
            if str(previous.variant_id)!=str(variant.id) or previous.type!=mtype or previous.quantity!=qty:
                return Response({"success":False,"error":{"code":"IDEMPOTENCY_CONFLICT","message":"Esta movimentação já foi registrada com outros dados."}}, status=409)
            cur=Inventory.objects.filter(variant=variant).first()
            return Response({"success":True,"data":{"idempotent":True,"movement":{"id":str(previous.id),"type":previous.type,"quantity":previous.quantity},"inventory":{"variantId":str(variant.id),"quantityOnHand":cur.quantity_on_hand,"quantityReserved":cur.quantity_reserved,"quantityAvailable":cur.quantity_on_hand-cur.quantity_reserved,"minStock":cur.min_stock}}}, status=200)
    with transaction.atomic():
        inv, _ = Inventory.objects.select_for_update().get_or_create(variant=variant, defaults={'quantity_on_hand':0,'quantity_reserved':0,'min_stock':int(data.get('minStock') or 0),'created_at':timezone.now(),'updated_at':timezone.now()})
        if data.get('minStock') is not None:
            inv.min_stock=int(data.get('minStock') or 0)
        delta = qty if mtype in ('IN','ADJUSTMENT_IN') else -qty
        new_on_hand = inv.quantity_on_hand + delta
        if new_on_hand < 0:
            return Response({"success":False,"error":{"code":"NEGATIVE_STOCK","message":"Movimento resultaria em estoque negativo."}}, status=409)
        if new_on_hand < inv.quantity_reserved:
            return Response({"success":False,"error":{"code":"BELOW_RESERVED","message":"Movimento deixaria estoque abaixo do reservado."}}, status=409)
        inv.quantity_on_hand = new_on_hand; inv.updated_at=timezone.now(); inv.save()
        mv=InventoryMovement.objects.create(variant=variant, order=None, payment=None, type=mtype, quantity=qty, reason=reason, created_by_admin_user_id=getattr(request.user,'id',None), idempotency_key=idem_key, created_at=timezone.now())
        sale=record_sale_for(mv, request.user)
    return Response({"success":True,"data":{"movement":{"id":str(mv.id),"type":mv.type,"quantity":mv.quantity},"sale":({"revenueCents":sale.revenue_cents} if sale else None),"inventory":{"variantId":str(variant.id),"quantityOnHand":inv.quantity_on_hand,"quantityReserved":inv.quantity_reserved,"quantityAvailable":inv.quantity_on_hand-inv.quantity_reserved,"minStock":inv.min_stock}}}, status=201)


@api_view(["GET", "POST"])
@authentication_classes([AdminSessionAuthentication])
@permission_classes([IsAdminAuthenticated])
def admin_sales_audit(request):
    """GET audita (só leitura); POST lança as baixas escolhidas ou marca/desmarca "não é venda"."""
    denied = _deny(request)
    if denied: return denied
    if not _perm(request, "finance:regularize"): return _forbidden("finance:regularize")
    result = None
    if request.method == "POST":
        data = request.data if isinstance(request.data, dict) else {}
        ids, action = data.get("movementIds"), data.get("action", "record")
        if action not in ("record", "dismiss", "restore"):
            return Response({"success": False, "error": {"code": "INVALID_INPUT", "message": "Ação inválida."}}, status=400)
        try:
            if not isinstance(ids, list) or not 0 < len(ids) <= 5000:
                raise ValueError
            ids = {str(uuid.UUID(str(i))) for i in ids}
        except ValueError:
            return Response({"success": False, "error": {"code": "INVALID_INPUT", "message": "Selecione ao menos uma baixa."}}, status=400)
        try:
            if action == "dismiss":
                dismiss(ids, request.user)
            elif action == "restore":
                restore(ids)
            else:
                result = regularize(ids)
        except SalesSelectionError as exc:
            return Response({"success": False, "error": {"code": "INVALID_SELECTION", "message": str(exc)}}, status=409)
    response = Response({"success": True, "data": {"result": result, "audit": audit()}})
    response["Cache-Control"] = "no-store"
    return response
