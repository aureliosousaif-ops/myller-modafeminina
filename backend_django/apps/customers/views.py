from django.db.models import Q, Count
from rest_framework.decorators import api_view, authentication_classes, permission_classes
from rest_framework.response import Response
from apps.accounts.authentication import AdminSessionAuthentication
from apps.accounts.permissions import IsAdminAuthenticated
from .models import Customer


def _perm(request,key):
    from apps.accounts.permissions import ROLE_PERMISSIONS
    role=getattr(getattr(request,'user',None),'role',None)
    return bool(role and role in ROLE_PERMISSIONS.get(key,[]))
def _forbidden(key):
    return Response({"success":False,"error":{"code":"FORBIDDEN","message":f"Permission denied: '{key}' requires appropriate role."}}, status=403)

@api_view(["GET"])
@authentication_classes([AdminSessionAuthentication])
@permission_classes([IsAdminAuthenticated])
def admin_customers(request):
    if not _perm(request,'customers:read'): return _forbidden('customers:read')
    q=(request.query_params.get('q') or '').strip()
    page=max(1,int(request.query_params.get('page','1') or 1)); page_size=min(100,max(1,int(request.query_params.get('pageSize','20') or 20)))
    qs=Customer.objects.all()
    if q: qs=qs.filter(Q(full_name__icontains=q)|Q(email__icontains=q)|Q(phone__icontains=q))
    total=qs.count()
    items=[]
    for c in qs.annotate(ordersCount=Count('orders'), addressesCount=Count('addresses')).order_by('-created_at')[(page-1)*page_size:page*page_size]:
        items.append({"id":str(c.id),"fullName":c.full_name,"email":c.email,"phone":c.phone,"isActive":c.is_active,"createdAt":c.created_at.isoformat() if c.created_at else None,"updatedAt":c.updated_at.isoformat() if c.updated_at else None,"ordersCount":getattr(c,'ordersCount',0),"addressesCount":getattr(c,'addressesCount',0)})
    return Response({"success":True,"data":{"items":items,"pagination":{"page":page,"pageSize":page_size,"total":total,"totalPages":max(1,(total+page_size-1)//page_size)}}})

@api_view(["GET"])
@authentication_classes([AdminSessionAuthentication])
@permission_classes([IsAdminAuthenticated])
def admin_customer_detail(request, customer_id):
    if not _perm(request,'customers:read'): return _forbidden('customers:read')
    c=Customer.objects.filter(id=customer_id).prefetch_related('addresses','orders').first()
    if not c: return Response({"success":False,"error":{"code":"NOT_FOUND","message":"Customer not found."}}, status=404)
    addresses=[{"id":str(a.id),"label":a.label,"recipientName":a.recipient_name,"phone":a.phone,"cep":a.cep,"street":a.street,"number":a.number,"complement":a.complement,"district":a.district,"city":a.city,"state":a.state,"country":a.country,"isDefault":a.is_default} for a in c.addresses.all()]
    orders=[{"id":str(o.id),"code":o.code,"status":o.status,"paymentStatus":o.payment_status,"totalCents":o.total_cents,"createdAt":o.created_at.isoformat() if o.created_at else None} for o in c.orders.all().order_by('-created_at')[:20]]
    return Response({"success":True,"data":{"customer":{"id":str(c.id),"fullName":c.full_name,"email":c.email,"phone":c.phone,"isActive":c.is_active,"createdAt":c.created_at.isoformat() if c.created_at else None,"updatedAt":c.updated_at.isoformat() if c.updated_at else None,"addresses":addresses,"orders":orders,"_count":{"orders":c.orders.count(),"addresses":c.addresses.count()}}}})
