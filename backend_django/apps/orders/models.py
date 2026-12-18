import uuid
from django.db import models
from apps.catalog.models import Product, ProductVariant
from apps.customers.models import Customer, Address


class OrderStatus(models.TextChoices):
    DRAFT = "DRAFT", "DRAFT"
    AWAITING_SHIPPING = "AWAITING_SHIPPING", "AWAITING_SHIPPING"
    PENDING = "PENDING", "PENDING"
    CONFIRMED = "CONFIRMED", "CONFIRMED"
    PAID = "PAID", "PAID"
    PICKING = "PICKING", "PICKING"
    SHIPPED = "SHIPPED", "SHIPPED"
    DELIVERED = "DELIVERED", "DELIVERED"
    CANCELED = "CANCELED", "CANCELED"
    PAYMENT_REVIEW = "PAYMENT_REVIEW", "PAYMENT_REVIEW"


class OrderChannel(models.TextChoices):
    WHATSAPP = "WHATSAPP", "WHATSAPP"
    WEB = "WEB", "WEB"


class PaymentStatus(models.TextChoices):
    PENDING = "PENDING", "PENDING"
    PAID = "PAID", "PAID"
    FAILED = "FAILED", "FAILED"
    REFUNDED = "REFUNDED", "REFUNDED"
    CANCELED = "CANCELED", "CANCELED"
    EXPIRED = "EXPIRED", "EXPIRED"


class PaymentMethod(models.TextChoices):
    PIX = "PIX", "PIX"
    CARD = "CARD", "CARD"
    OTHER = "OTHER", "OTHER"


class OrderQuerySet(models.QuerySet):
    def update(self, **kwargs):
        """Toda mudança de status/pagamento feita por .update() entra no histórico do pedido."""
        if "status" not in kwargs and "payment_status" not in kwargs:
            return super().update(**kwargs)
        before = {row["id"]: (row["status"], row["payment_status"]) for row in self.values("id", "status", "payment_status")}
        count = super().update(**kwargs)
        if before:
            from .events import record_change
            for order_id, (old_status, old_pay) in before.items():
                record_change(order_id, (old_status, old_pay), (kwargs.get("status", old_status), kwargs.get("payment_status", old_pay)))
        return count


class Order(models.Model):
    objects = OrderQuerySet.as_manager()

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    code = models.CharField(max_length=64, unique=True)
    customer = models.ForeignKey(Customer, db_column="customer_id", null=True, blank=True, on_delete=models.SET_NULL, related_name="orders")
    status = models.CharField(max_length=32, choices=OrderStatus.choices, default=OrderStatus.PENDING)
    channel = models.CharField(max_length=32, choices=OrderChannel.choices, default=OrderChannel.WHATSAPP)
    currency = models.CharField(max_length=3, default="BRL")
    subtotal_cents = models.IntegerField()
    discount_cents = models.IntegerField(default=0)
    shipping_cents = models.IntegerField(null=True, blank=True)
    total_cents = models.IntegerField(null=True, blank=True)
    payment_method = models.CharField(max_length=32, choices=PaymentMethod.choices, null=True, blank=True)
    payment_status = models.CharField(max_length=32, choices=PaymentStatus.choices, default=PaymentStatus.PENDING)
    customer_note = models.TextField(null=True, blank=True)
    admin_note = models.TextField(null=True, blank=True)
    tracking_code = models.CharField(max_length=40, null=True, blank=True)
    # Entrega (Etapa 1 de frete: preenchida pelo painel; integração com transportadora depois)
    carrier = models.CharField(max_length=32, null=True, blank=True)
    carrier_name = models.CharField(max_length=60, null=True, blank=True)
    shipping_service = models.CharField(max_length=60, null=True, blank=True)
    delivery_status = models.CharField(max_length=32, null=True, blank=True)
    posted_at = models.DateTimeField(null=True, blank=True)
    estimated_delivery_date = models.DateField(null=True, blank=True)
    delivered_at = models.DateTimeField(null=True, blank=True)
    idempotency_key = models.CharField(max_length=191, unique=True, null=True, blank=True)

    shipping_address = models.ForeignKey(Address, db_column="shipping_address_id", null=True, blank=True, on_delete=models.SET_NULL, related_name="shipping_orders")
    shipping_recipient_name = models.TextField(null=True, blank=True)
    shipping_phone = models.TextField(null=True, blank=True)
    shipping_cep = models.TextField(null=True, blank=True)
    shipping_street = models.TextField(null=True, blank=True)
    shipping_number = models.TextField(null=True, blank=True)
    shipping_complement = models.TextField(null=True, blank=True)
    shipping_district = models.TextField(null=True, blank=True)
    shipping_city = models.TextField(null=True, blank=True)
    shipping_state = models.TextField(null=True, blank=True)
    shipping_country = models.CharField(max_length=8, null=True, blank=True, default="BR")

    created_at = models.DateTimeField()
    updated_at = models.DateTimeField()

    class Meta:
        managed = True
        db_table = "orders"
        indexes = [
            models.Index(fields=["status"], name="orders_status_idx"),
            models.Index(fields=["payment_status"], name="orders_payment_status_idx"),
            models.Index(fields=["created_at"], name="orders_created_at_idx"),
        ]
        constraints = [
            models.CheckConstraint(condition=models.Q(status__in=[c[0] for c in OrderStatus.choices]), name="chk_orders_status"),
            models.CheckConstraint(condition=models.Q(channel__in=[c[0] for c in OrderChannel.choices]), name="chk_orders_channel"),
            # CARD continua aceito no banco para preservar historico; novas compras sao PIX (regra na view).
            models.CheckConstraint(condition=models.Q(payment_method__isnull=True) | models.Q(payment_method__in=[c[0] for c in PaymentMethod.choices]), name="chk_orders_payment_method"),
            models.CheckConstraint(condition=models.Q(payment_status__in=[c[0] for c in PaymentStatus.choices]), name="chk_orders_payment_status"),
        ]

    @classmethod
    def from_db(cls, db, field_names, values):
        instance = super().from_db(db, field_names, values)
        instance._tracked_state = (instance.__dict__.get("status"), instance.__dict__.get("payment_status"))
        return instance

    def save(self, *args, **kwargs):
        previous = getattr(self, "_tracked_state", None)
        super().save(*args, **kwargs)
        current = (self.status, self.payment_status)
        if previous != current:
            from .events import record_change
            record_change(self.id, previous, current)
            self._tracked_state = current


class OrderItem(models.Model):
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    order = models.ForeignKey(Order, db_column="order_id", on_delete=models.CASCADE, related_name="items")
    product = models.ForeignKey(Product, db_column="product_id", null=True, blank=True, on_delete=models.SET_NULL, related_name="order_items")
    variant = models.ForeignKey(ProductVariant, db_column="variant_id", null=True, blank=True, on_delete=models.SET_NULL, related_name="order_items")
    product_name_snapshot = models.TextField()
    sku_snapshot = models.TextField(null=True, blank=True)
    size_snapshot = models.TextField(null=True, blank=True)
    color_snapshot = models.TextField(null=True, blank=True)
    unit_price_cents = models.IntegerField()
    quantity = models.IntegerField()
    line_total_cents = models.IntegerField()
    created_at = models.DateTimeField()
    updated_at = models.DateTimeField()

    class Meta:
        managed = True
        db_table = "order_items"
        constraints = [
            models.CheckConstraint(condition=models.Q(quantity__gt=0), name="chk_order_items_quantity"),
        ]


class CouponKind(models.TextChoices):
    PERCENT = "PERCENT", "PERCENT"
    FIXED = "FIXED", "FIXED"


class Coupon(models.Model):
    """Cupom de desconto sobre o subtotal das peças (não sobre o frete)."""

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    code = models.CharField(max_length=32, unique=True)
    kind = models.CharField(max_length=16, choices=CouponKind.choices)
    # PERCENT: 1 a 90 (%). FIXED: valor em centavos.
    value = models.IntegerField()
    min_subtotal_cents = models.IntegerField(default=0)
    starts_at = models.DateTimeField(null=True, blank=True)
    ends_at = models.DateTimeField(null=True, blank=True)
    max_uses = models.IntegerField(null=True, blank=True)
    max_uses_per_customer = models.IntegerField(default=1)
    is_active = models.BooleanField(default=True)
    description = models.CharField(max_length=140, blank=True, default="")
    created_by = models.CharField(max_length=191, blank=True, default="")
    created_at = models.DateTimeField()
    updated_at = models.DateTimeField()

    class Meta:
        managed = True
        db_table = "coupons"
        constraints = [
            models.CheckConstraint(condition=models.Q(value__gt=0), name="chk_coupons_value_positive"),
        ]


class CouponRedemption(models.Model):
    """Uso de um cupom por um pedido. Pedidos cancelados não contam no limite."""

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    coupon = models.ForeignKey(Coupon, db_column="coupon_id", on_delete=models.PROTECT, related_name="redemptions")
    order = models.OneToOneField(Order, db_column="order_id", on_delete=models.CASCADE, related_name="coupon_redemption")
    customer = models.ForeignKey(Customer, db_column="customer_id", null=True, blank=True, on_delete=models.SET_NULL, related_name="coupon_redemptions")
    code_snapshot = models.CharField(max_length=32)
    discount_cents = models.IntegerField()
    created_at = models.DateTimeField()

    class Meta:
        managed = True
        db_table = "coupon_redemptions"
        indexes = [models.Index(fields=["coupon", "customer"], name="idx_coupon_red_cust")]


class OrderEvent(models.Model):
    """Histórico do pedido: uma linha por mudança de status ou de pagamento."""
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    order = models.ForeignKey(Order, db_column="order_id", on_delete=models.CASCADE, related_name="events")
    status = models.CharField(max_length=32)
    payment_status = models.CharField(max_length=32, null=True, blank=True)
    previous_status = models.CharField(max_length=32, null=True, blank=True)
    previous_payment_status = models.CharField(max_length=32, null=True, blank=True)
    created_at = models.DateTimeField()

    class Meta:
        managed = True
        db_table = "order_events"
        indexes = [models.Index(fields=["order", "created_at"], name="idx_order_events_order")]


class DeliveryEvent(models.Model):
    """Movimentação da entrega (informada no painel ou, no futuro, pela transportadora)."""
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    order = models.ForeignKey(Order, db_column="order_id", on_delete=models.CASCADE, related_name="delivery_events")
    status = models.CharField(max_length=32)
    description = models.CharField(max_length=200, null=True, blank=True)
    location = models.CharField(max_length=120, null=True, blank=True)
    occurred_at = models.DateTimeField()
    source = models.CharField(max_length=16, default="MANUAL")
    external_id = models.CharField(max_length=80, null=True, blank=True)  # evento do fornecedor (não repete)
    created_by_name = models.CharField(max_length=120, null=True, blank=True)
    created_at = models.DateTimeField()

    class Meta:
        managed = True
        db_table = "delivery_events"
        indexes = [models.Index(fields=["order", "occurred_at"], name="idx_delivery_events_order")]
