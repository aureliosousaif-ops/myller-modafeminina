"""Relatórios de vendas do painel (somente leitura).

Período por data do pedido, no fuso da loja. Vendas = pedidos com pagamento PAID mais as baixas
pagas da loja (ManualSale), estas pela data original da baixa. Cada baixa conta como um pedido
feito, pago e entregue.
Agregação em Python para não depender das tabelas de fuso do MySQL.
"""
import csv
import io
from collections import defaultdict
from datetime import date, datetime, time, timedelta

from django.http import HttpResponse
from django.utils import timezone
from rest_framework.decorators import api_view, authentication_classes, permission_classes
from rest_framework.response import Response

from apps.accounts.authentication import AdminSessionAuthentication
from apps.accounts.permissions import IsAdminAuthenticated
from apps.customers.models import Customer
from apps.inventory.models import ManualSale
from apps.orders.models import CouponRedemption, Order, OrderItem

from .views import _check

MAX_DAYS = 366
TOP_LIMIT = 10
CHANNEL_LABELS = {"WEB": "Site", "WHATSAPP": "WhatsApp", "STORE": "Baixa no painel"}
STATUS_LABELS = {
    "DRAFT": "Rascunho", "AWAITING_SHIPPING": "Aguardando frete", "PENDING": "Aguardando pagamento",
    "CONFIRMED": "Confirmado", "PAID": "Pago", "PICKING": "Em separação", "SHIPPED": "Enviado",
    "DELIVERED": "Entregue", "CANCELED": "Cancelado", "PAYMENT_REVIEW": "Pagamento em análise",
}


class PeriodError(ValueError):
    pass


def parse_period(params):
    """Lê ?from=AAAA-MM-DD&to=AAAA-MM-DD (padrão: últimos 30 dias até hoje)."""
    today = timezone.localdate()

    def _day(name):
        raw = (params.get(name) or "").strip()
        if not raw:
            return None
        try:
            return date.fromisoformat(raw)
        except ValueError:
            raise PeriodError("Data inválida: use o formato AAAA-MM-DD.")

    end = _day("to") or today
    start = _day("from") or (end - timedelta(days=29))
    if end > today:
        end = today
    if start > end:
        raise PeriodError("A data inicial precisa ser antes da final.")
    if (end - start).days + 1 > MAX_DAYS:
        raise PeriodError("Escolha um período de até 366 dias.")
    return start, end


def _bounds(start, end):
    tz = timezone.get_current_timezone()
    return (timezone.make_aware(datetime.combine(start, time.min), tz),
            timezone.make_aware(datetime.combine(end + timedelta(days=1), time.min), tz))


def _orders(start, end):
    lo, hi = _bounds(start, end)
    return Order.objects.filter(created_at__gte=lo, created_at__lt=hi)


def _manual_sales(start, end):
    lo, hi = _bounds(start, end)
    return list(ManualSale.objects.filter(sold_at__gte=lo, sold_at__lt=hi)
                .select_related("movement__variant__product__category", "movement__variant__size")
                .order_by("sold_at", "id"))


def _totals(orders, sales):
    paid = [o for o in orders if o.payment_status == "PAID"]
    revenue = sum(int(o.total_cents or 0) for o in paid)
    manual = sum(s.revenue_cents for s in sales)
    created, paid_count = len(orders) + len(sales), len(paid) + len(sales)
    return {
        "ordersCreated": created,
        "paidOrders": paid_count,
        "revenueCents": revenue + manual,
        "manualSalesCents": manual,
        "manualSales": len(sales),
        "manualSoldItems": sum(s.quantity for s in sales),
        "avgTicketCents": round((revenue + manual) / paid_count) if paid_count else 0,
        "discountCents": sum(int(o.discount_cents or 0) for o in paid),
        "shippingCents": sum(int(o.shipping_cents or 0) for o in paid),
        "canceledOrders": sum(1 for o in orders if o.status == "CANCELED"),
        "conversionPct": round(paid_count * 100 / created, 1) if created else 0.0,
    }


def _change(current, previous):
    if not previous:
        return None
    return round((current - previous) * 100 / previous, 1)


def build_report(start, end):
    fields = ("id", "code", "status", "payment_status", "channel", "total_cents", "discount_cents",
              "shipping_cents", "subtotal_cents", "created_at")
    orders = list(_orders(start, end).only(*fields))
    sales = _manual_sales(start, end)
    totals = _totals(orders, sales)

    days = (end - start).days + 1
    prev_end = start - timedelta(days=1)
    prev_start = prev_end - timedelta(days=days - 1)
    prev = _totals(list(_orders(prev_start, prev_end).only(*fields)), _manual_sales(prev_start, prev_end))
    comparison = {k: _change(totals[k], prev[k]) for k in ("revenueCents", "paidOrders", "avgTicketCents", "ordersCreated")}

    tz = timezone.get_current_timezone()
    series = {start + timedelta(days=i): {"orders": 0, "paidOrders": 0, "revenueCents": 0} for i in range(days)}
    channels = defaultdict(lambda: {"paidOrders": 0, "revenueCents": 0})
    statuses = defaultdict(int)
    for o in orders:
        statuses[o.status] += 1
        day = timezone.localtime(o.created_at, tz).date()
        bucket = series.get(day)
        if bucket is not None:
            bucket["orders"] += 1
        if o.payment_status == "PAID":
            if bucket is not None:
                bucket["paidOrders"] += 1
                bucket["revenueCents"] += int(o.total_cents or 0)
            channels[o.channel]["paidOrders"] += 1
            channels[o.channel]["revenueCents"] += int(o.total_cents or 0)

    for s in sales:
        bucket = series.get(timezone.localtime(s.sold_at, tz).date())
        if bucket is not None:
            bucket["orders"] += 1
            bucket["paidOrders"] += 1
            bucket["revenueCents"] += s.revenue_cents
        statuses["DELIVERED"] += 1
        channels["STORE"]["paidOrders"] += 1
        channels["STORE"]["revenueCents"] += s.revenue_cents

    paid_ids = [o.id for o in orders if o.payment_status == "PAID"]
    products, categories, sizes = {}, defaultdict(lambda: {"quantity": 0, "revenueCents": 0}), defaultdict(int)
    items_sold = cost = profit = without_cost = 0
    discounts = {o.id: (int(o.discount_cents or 0), int(o.subtotal_cents or 0)) for o in orders}
    rows = (OrderItem.objects.filter(order_id__in=paid_ids)
            .values("product_id", "product_name_snapshot", "size_snapshot", "quantity", "line_total_cents",
                    "product__category__name", "order_id", "product__cost_cents"))
    for r in rows.iterator():
        qty = int(r["quantity"] or 0)
        items_sold += qty
        key = str(r["product_id"] or r["product_name_snapshot"])
        p = products.setdefault(key, {"name": r["product_name_snapshot"], "quantity": 0, "revenueCents": 0})
        p["quantity"] += qty
        p["revenueCents"] += int(r["line_total_cents"] or 0)
        cat = categories[r["product__category__name"] or "Sem categoria"]
        cat["quantity"] += qty
        cat["revenueCents"] += int(r["line_total_cents"] or 0)
        sizes[(r["size_snapshot"] or "—").strip() or "—"] += qty
        # Lucro da peça = valor pago (com a parte dela no desconto, sem frete) menos o custo cadastrado.
        if r["product__cost_cents"] is None:
            without_cost += qty
        else:
            line = int(r["line_total_cents"] or 0)
            discount, subtotal = discounts[r["order_id"]]
            share = round(discount * line / subtotal) if subtotal else 0
            cost += r["product__cost_cents"] * qty
            profit += line - share - r["product__cost_cents"] * qty
    for s in sales:
        variant = s.movement.variant
        items_sold += s.quantity
        p = products.setdefault(str(variant.product_id), {"name": variant.product.name, "quantity": 0, "revenueCents": 0})
        p["quantity"] += s.quantity
        p["revenueCents"] += s.revenue_cents
        cat = categories[variant.product.category.name]
        cat["quantity"] += s.quantity
        cat["revenueCents"] += s.revenue_cents
        sizes[variant.size.label.strip() or "—"] += s.quantity
        if s.cost_cents is None:
            without_cost += s.quantity
        else:
            cost += s.cost_cents
            profit += s.revenue_cents - s.cost_cents

    coupons = defaultdict(lambda: {"uses": 0, "discountCents": 0})
    for r in CouponRedemption.objects.filter(order_id__in=paid_ids).values("code_snapshot", "discount_cents"):
        c = coupons[r["code_snapshot"]]
        c["uses"] += 1
        c["discountCents"] += int(r["discount_cents"] or 0)

    lo, hi = _bounds(start, end)
    new_customers = Customer.objects.filter(created_at__gte=lo, created_at__lt=hi).count()

    totals.update(itemsSold=items_sold, costCents=cost, profitCents=profit, itemsWithoutCost=without_cost)
    return {
        "period": {"from": start.isoformat(), "to": end.isoformat(), "days": days,
                   "previousFrom": prev_start.isoformat(), "previousTo": prev_end.isoformat()},
        "totals": totals,
        "previous": prev,
        "comparison": comparison,
        "byDay": [{"date": d.isoformat(), **v} for d, v in sorted(series.items())],
        "byChannel": [{"channel": k, "label": CHANNEL_LABELS.get(k, k), **v} for k, v in sorted(channels.items())],
        "byStatus": [{"status": k, "label": STATUS_LABELS.get(k, k), "count": v}
                     for k, v in sorted(statuses.items(), key=lambda kv: -kv[1])],
        "topProducts": sorted(products.values(), key=lambda p: (-p["quantity"], -p["revenueCents"]))[:TOP_LIMIT],
        "byCategory": sorted(({"name": k, **v} for k, v in categories.items()), key=lambda c: -c["revenueCents"]),
        "bySize": sorted(({"size": k, "quantity": v} for k, v in sizes.items()), key=lambda s: -s["quantity"]),
        "coupons": sorted(({"code": k, **v} for k, v in coupons.items()), key=lambda c: -c["uses"]),
        "newCustomers": new_customers,
    }


def _bad_period(exc):
    return Response({"success": False, "error": {"code": "INVALID_PERIOD", "message": str(exc)}}, status=400)


@api_view(["GET"])
@authentication_classes([AdminSessionAuthentication])
@permission_classes([IsAdminAuthenticated])
def reports(request):
    denied = _check(request, "reports:read")
    if denied:
        return denied
    try:
        start, end = parse_period(request.query_params)
    except PeriodError as exc:
        return _bad_period(exc)
    response = Response({"success": True, "data": build_report(start, end)})
    response["Cache-Control"] = "no-store"
    return response


def _cell(value):
    """Evita fórmulas no Excel/Planilhas (injeção de CSV)."""
    text = "" if value is None else str(value)
    return "'" + text if text[:1] in ("=", "+", "-", "@", "\t", "\r") else text


def _money(cents):
    return f"{int(cents or 0) / 100:.2f}".replace(".", ",")


@api_view(["GET"])
@authentication_classes([AdminSessionAuthentication])
@permission_classes([IsAdminAuthenticated])
def sales_csv(request):
    denied = _check(request, "reports:export")
    if denied:
        return denied
    try:
        start, end = parse_period(request.query_params)
    except PeriodError as exc:
        return _bad_period(exc)
    orders = (_orders(start, end).filter(payment_status="PAID").select_related("customer")
              .prefetch_related("items").order_by("created_at"))
    codes = dict(CouponRedemption.objects.filter(order__in=orders).values_list("order_id", "code_snapshot"))
    buf = io.StringIO()
    writer = csv.writer(buf, delimiter=";")
    writer.writerow(["Pedido", "Data", "Canal", "Cliente", "Peças", "Itens", "Subtotal", "Desconto", "Frete",
                     "Total", "Cupom", "Situação"])
    tz = timezone.get_current_timezone()
    for o in orders:
        items = list(o.items.all())
        writer.writerow([_cell(c) for c in [
            o.code,
            timezone.localtime(o.created_at, tz).strftime("%d/%m/%Y %H:%M"),
            CHANNEL_LABELS.get(o.channel, o.channel),
            o.customer.full_name if o.customer_id else "",
            sum(int(i.quantity) for i in items),
            ", ".join(f"{i.product_name_snapshot} ({i.size_snapshot or '-'}) x{i.quantity}" for i in items),
            _money(o.subtotal_cents), _money(o.discount_cents), _money(o.shipping_cents), _money(o.total_cents),
            codes.get(o.id, ""),
            STATUS_LABELS.get(o.status, o.status),
        ]])
    for s in _manual_sales(start, end):
        variant = s.movement.variant
        writer.writerow([_cell(c) for c in [
            "Baixa", timezone.localtime(s.sold_at, tz).strftime("%d/%m/%Y %H:%M"), CHANNEL_LABELS["STORE"], "",
            s.quantity, f"{variant.product.name} ({variant.size.label}) x{s.quantity}",
            _money(s.revenue_cents), _money(0), _money(0), _money(s.revenue_cents), "", STATUS_LABELS["PAID"],
        ]])
    response = HttpResponse("\ufeff" + buf.getvalue(), content_type="text/csv; charset=utf-8")
    response["Content-Disposition"] = f'attachment; filename="vendas-myller-{start.isoformat()}-a-{end.isoformat()}.csv"'
    response["Cache-Control"] = "no-store"
    return response
