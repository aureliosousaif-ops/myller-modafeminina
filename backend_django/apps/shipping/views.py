from django.utils import timezone
from rest_framework.decorators import api_view, authentication_classes, permission_classes
from rest_framework.response import Response
from apps.accounts.authentication import AdminSessionAuthentication
from apps.accounts.permissions import IsAdminAuthenticated
from apps.core.security import is_trusted_origin
from apps.orders.models import Order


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
def admin_orders_awaiting_shipping(request):
    if not _perm(request,'orders:read:awaiting-shipping'): return _forbidden('orders:read:awaiting-shipping')
    items=[]
    for o in Order.objects.filter(status='AWAITING_SHIPPING').order_by('created_at'):
        items.append({"id":str(o.id),"code":o.code,"status":o.status,"subtotalCents":o.subtotal_cents,"shippingCents":o.shipping_cents,"totalCents":o.total_cents,"createdAt":o.created_at.isoformat() if o.created_at else None,"shippingCity":o.shipping_city,"shippingState":o.shipping_state,"shippingCep":o.shipping_cep})
    return Response({"success":True,"data":{"items":items}})


@api_view(["PATCH"])
@authentication_classes([AdminSessionAuthentication])
@permission_classes([IsAdminAuthenticated])
def admin_order_shipping(request, order_id):
    denied=_deny(request)
    if denied: return denied
    if not _perm(request,'shipping:quote'): return _forbidden('shipping:quote')
    data=request.data if isinstance(request.data,dict) else {}
    try:
        shipping_cents=int(data.get('shippingCents'))
    except Exception:
        return Response({"success":False,"error":{"code":"INVALID_INPUT","message":"shippingCents inválido."}}, status=400)
    if shipping_cents < 0 or shipping_cents > 1000000:
        return Response({"success":False,"error":{"code":"INVALID_INPUT","message":"shippingCents inválido."}}, status=400)
    o=Order.objects.filter(id=order_id).first()
    if not o: return Response({"success":False,"error":{"code":"NOT_FOUND","message":"Order not found."}}, status=404)
    if o.status != 'AWAITING_SHIPPING':
        return Response({"success":False,"error":{"code":"INVALID_STATE","message":"Order is not awaiting shipping quote."}}, status=409)
    o.shipping_cents = shipping_cents
    o.total_cents = int(o.subtotal_cents) - int(o.discount_cents or 0) + shipping_cents
    o.status = 'PENDING'
    o.admin_note = f"Frete cotado manualmente: R$ {(shipping_cents/100):.2f}".replace('.',',')
    o.updated_at = timezone.now()
    o.save()
    return Response({"success":True,"data":{"order":{"id":str(o.id),"code":o.code,"status":o.status,"shippingCents":o.shipping_cents,"totalCents":o.total_cents,"subtotalCents":o.subtotal_cents}}})
