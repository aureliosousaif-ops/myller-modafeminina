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


class Order(models.Model):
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
