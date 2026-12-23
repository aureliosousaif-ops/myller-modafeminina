from datetime import datetime, time, timedelta
from django.utils import timezone
from django.db.models import Sum, Count, Q, F
from rest_framework.decorators import api_view, authentication_classes, permission_classes
from rest_framework.response import Response
from apps.accounts.authentication import AdminSessionAuthentication
from apps.accounts.permissions import IsAdminAuthenticated
from apps.catalog.models import Product
from apps.customers.models import Customer
from apps.orders.models import Order
from apps.inventory.models import Inventory, ManualSale
from apps.inventory.sales import page_with_sales, sale_as_order


def _check(request, key):
    role = getattr(getattr(request, 'user', None), 'role', None)
    from apps.accounts.permissions import ROLE_PERMISSIONS
    if not role or role not in ROLE_PERMISSIONS.get(key, []):
        return Response({"success": False, "error": {"code": "FORBIDDEN", "message": f"Permission denied: '{key}' requires appropriate role."}}, status=403)
    return None


def _low_stock_count():
    """Mesma regra da tela de Estoque: disponível (físico - reservado) <= mínimo.

    Variantes ativas de produtos ativos; variante sem registro de estoque conta como baixa.
    """
    from apps.catalog.models import ProductVariant
    qs = ProductVariant.objects.filter(is_active=True, product__is_active=True)
    return qs.filter(
        Q(inventory__isnull=True)
        | Q(inventory__quantity_on_hand__lte=F('inventory__quantity_reserved') + F('inventory__min_stock'))
    ).count()


def _orders_by_day(days):
    """Série diária no fuso da loja, agregada em Python (não depende das tabelas de fuso do MySQL)."""
    tz = timezone.get_current_timezone()
    today = timezone.localdate()
    start_day = today - timedelta(days=days - 1)
    start = timezone.make_aware(datetime.combine(start_day, time.min), tz)
    buckets = {start_day + timedelta(days=i): {"orders": 0, "paidRevenueCents": 0} for i in range(days)}
    rows = Order.objects.filter(created_at__gte=start).values_list('created_at', 'payment_status', 'total_cents')
    for created_at, payment_status, total_cents in rows.iterator():
        day = timezone.localtime(created_at, tz).date()
        if day in buckets:
            buckets[day]["orders"] += 1
            if payment_status == 'PAID' and total_cents:
                buckets[day]["paidRevenueCents"] += int(total_cents)
    # Cada baixa paga da loja é uma venda, no dia em que a peça saiu.
    for sold_at, revenue in ManualSale.objects.filter(sold_at__gte=start).values_list('sold_at', 'revenue_cents').iterator():
        day = timezone.localtime(sold_at, tz).date()
        if day in buckets:
            buckets[day]["orders"] += 1
            buckets[day]["paidRevenueCents"] += int(revenue)
    return [{"date": d.isoformat(), **v} for d, v in sorted(buckets.items())]


@api_view(["GET"])
@authentication_classes([AdminSessionAuthentication])
@permission_classes([IsAdminAuthenticated])
def summary(request):
    denied = _check(request, "dashboard:view")
    if denied: return denied
    now = timezone.now()
    seven_days_ago = now - timedelta(days=7)
    try:
        days = int(request.query_params.get("days", "30"))
    except (TypeError, ValueError):
        days = 30
    if days not in (7, 30, 90):
        days = 30
    paid_revenue = Order.objects.filter(payment_status='PAID', total_cents__isnull=False).aggregate(s=Sum('total_cents'))['s'] or 0
    manual = ManualSale.objects.aggregate(
        revenue=Sum('revenue_cents'), pieces=Sum('quantity'), sales=Count('id'),
        recent=Count('id', filter=Q(sold_at__gte=seven_days_ago)))
    series = _orders_by_day(days)
    data = {
        "totalProducts": Product.objects.count(),
        "activeProducts": Product.objects.filter(is_active=True).count(),
        "totalOrders": Order.objects.count() + manual["sales"],
        "pendingPaymentOrders": Order.objects.filter(payment_status='PENDING').exclude(status__in=['CANCELED', 'AWAITING_SHIPPING']).count(),
        "awaitingShippingOrders": Order.objects.filter(status='AWAITING_SHIPPING').count(),
        "paidOrders": Order.objects.filter(payment_status='PAID').count() + manual["sales"],
        "shippedOrders": Order.objects.filter(status='SHIPPED').count(),
        "canceledOrders": Order.objects.filter(status='CANCELED').count(),
        "paidRevenueCents": int(paid_revenue) + int(manual["revenue"] or 0),
        "manualSalesCents": int(manual["revenue"] or 0),
        "manualSoldItems": int(manual["pieces"] or 0),
        "manualSales": manual["sales"],
        "recentOrdersCount": Order.objects.filter(created_at__gte=seven_days_ago).count() + manual["recent"],
        "totalCustomers": Customer.objects.count(),
        "lowStockCount": _low_stock_count(),
        "periodDays": days,
        "periodOrders": sum(d["orders"] for d in series),
        "periodPaidRevenueCents": sum(d["paidRevenueCents"] for d in series),
        "ordersByDay": series,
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
    rows, total = page_with_sales(Order.objects.annotate(items_count=Count('items')), ManualSale.objects.all(), page, page_size)
    items = []
    for o in rows:
        if isinstance(o, ManualSale):
            items.append(sale_as_order(o))
            continue
        items.append({
            "id": str(o.id), "code": o.code, "status": o.status, "paymentStatus": o.payment_status,
            "channel": o.channel, "currency": o.currency, "totalCents": o.total_cents,
            "itemsCount": getattr(o, 'items_count', 0),
            "createdAt": o.created_at.isoformat() if o.created_at else None,
        })
    return Response({"success": True, "data": {"items": items, "pagination": {"page": page, "pageSize": page_size, "total": total, "totalPages": max(1, (total + page_size - 1)//page_size)}}})
