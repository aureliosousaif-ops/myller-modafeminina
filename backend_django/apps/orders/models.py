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
    status = models.TextField(choices=OrderStatus.choices, default=OrderStatus.PENDING)
    channel = models.TextField(choices=OrderChannel.choices, default=OrderChannel.WHATSAPP)
    currency = models.TextField(default="BRL")
    subtotal_cents = models.IntegerField()
    discount_cents = models.IntegerField(default=0)
    shipping_cents = models.IntegerField(null=True, blank=True)
    total_cents = models.IntegerField(null=True, blank=True)
    payment_method = models.TextField(choices=PaymentMethod.choices, null=True, blank=True)
    payment_status = models.TextField(choices=PaymentStatus.choices, default=PaymentStatus.PENDING)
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
    shipping_country = models.TextField(null=True, blank=True, default="BR")

    created_at = models.DateTimeField()
    updated_at = models.DateTimeField()

    class Meta:
        managed = False
        db_table = "orders"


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
        managed = False
        db_table = "order_items"
