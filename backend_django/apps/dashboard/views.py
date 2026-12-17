from datetime import timedelta
from django.utils import timezone
from django.db.models import Sum, Count, Q
from rest_framework.decorators import api_view, authentication_classes, permission_classes
from rest_framework.response import Response
from apps.accounts.authentication import AdminSessionAuthentication
from apps.accounts.permissions import IsAdminAuthenticated
from apps.catalog.models import Product
from apps.customers.models import Customer
from apps.orders.models import Order
from apps.inventory.models import Inventory


def _check(request, key):
    role = getattr(getattr(request, 'user', None), 'role', None)
    from apps.accounts.permissions import ROLE_PERMISSIONS
    if not role or role not in ROLE_PERMISSIONS.get(key, []):
        return Response({"success": False, "error": {"code": "FORBIDDEN", "message": f"Permission denied: '{key}' requires appropriate role."}}, status=403)
    return None


@api_view(["GET"])
@authentication_classes([AdminSessionAuthentication])
@permission_classes([IsAdminAuthenticated])
def summary(request):
    denied = _check(request, "dashboard:view")
    if denied: return denied
    now = timezone.now()
    seven_days_ago = now - timedelta(days=7)
    paid_revenue = Order.objects.filter(payment_status='PAID', total_cents__isnull=False).aggregate(s=Sum('total_cents'))['s'] or 0
    data = {
        "totalProducts": Product.objects.count(),
        "activeProducts": Product.objects.filter(is_active=True).count(),
        "totalOrders": Order.objects.count(),
        "pendingPaymentOrders": Order.objects.filter(payment_status='PENDING').count(),
        "paidOrders": Order.objects.filter(payment_status='PAID').count(),
        "shippedOrders": Order.objects.filter(status='SHIPPED').count(),
        "canceledOrders": Order.objects.filter(status='CANCELED').count(),
        "paidRevenueCents": int(paid_revenue),
        "recentOrdersCount": Order.objects.filter(created_at__gte=seven_days_ago).count(),
        "totalCustomers": Customer.objects.count(),
        "lowStockCount": Inventory.objects.filter(quantity_on_hand__lte=5).count(),
    }
    return Response({"success": True, "data": data})


@api_view(["GET"])
@authentication_classes([AdminSessionAuthentication])
@permission_classes([IsAdminAuthenticated])
def recent_orders(request):
    denied = _check(request, "orders:read:recent")
    if denied: return denied
    try:
        page = max(1, int(request.query_params.get("page", "1")))
        page_size = min(50, max(1, int(request.query_params.get("pageSize", "10"))))
    except ValueError:
        page, page_size = 1, 10
    qs = Order.objects.all().order_by('-created_at')
    total = qs.count()
    items = []
    for o in qs[(page-1)*page_size: page*page_size].annotate(items_count=Count('items')):
        items.append({
            "id": str(o.id), "code": o.code, "status": o.status, "paymentStatus": o.payment_status,
            "channel": o.channel, "currency": o.currency, "totalCents": o.total_cents,
            "itemsCount": getattr(o, 'items_count', 0),
            "createdAt": o.created_at.isoformat() if o.created_at else None,
        })
    return Response({"success": True, "data": {"items": items, "pagination": {"page": page, "pageSize": page_size, "total": total, "totalPages": max(1, (total + page_size - 1)//page_size)}}})
