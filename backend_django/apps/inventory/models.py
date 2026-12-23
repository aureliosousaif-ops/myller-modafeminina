import uuid
from django.db import models
from apps.catalog.models import ProductVariant
from apps.orders.models import Order
from apps.payments.models import Payment
from apps.accounts.models import AdminUser


class InventoryMovementType(models.TextChoices):
    IN = "IN", "IN"
    OUT = "OUT", "OUT"
    RESERVE = "RESERVE", "RESERVE"
    RELEASE = "RELEASE", "RELEASE"
    ADJUSTMENT_IN = "ADJUSTMENT_IN", "ADJUSTMENT_IN"
    ADJUSTMENT_OUT = "ADJUSTMENT_OUT", "ADJUSTMENT_OUT"


class Inventory(models.Model):
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    variant = models.OneToOneField(ProductVariant, db_column="variant_id", on_delete=models.CASCADE, related_name="inventory")
    quantity_on_hand = models.IntegerField(default=0)
    quantity_reserved = models.IntegerField(default=0)
    min_stock = models.IntegerField(default=0)
    created_at = models.DateTimeField()
    updated_at = models.DateTimeField()

    class Meta:
        managed = True
        db_table = "inventory"


class InventoryMovement(models.Model):
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    variant = models.ForeignKey(ProductVariant, db_column="variant_id", on_delete=models.PROTECT, related_name="inventory_movements")
    order = models.ForeignKey(Order, db_column="order_id", null=True, blank=True, on_delete=models.SET_NULL, related_name="inventory_movements")
    payment = models.ForeignKey(Payment, db_column="payment_id", null=True, blank=True, on_delete=models.SET_NULL, related_name="inventory_movements")
    type = models.CharField(max_length=32, choices=InventoryMovementType.choices)
    quantity = models.IntegerField()
    reason = models.TextField(null=True, blank=True)
    created_by_admin_user = models.ForeignKey(AdminUser, db_column="created_by_admin_user_id", null=True, blank=True, on_delete=models.SET_NULL, related_name="inventory_movements")
    idempotency_key = models.CharField(max_length=191, unique=True, null=True, blank=True)
    created_at = models.DateTimeField()

    class Meta:
        managed = True
        db_table = "inventory_movements"
        indexes = [
            models.Index(fields=["variant", "created_at"], name="inv_mov_variant_created_idx"),
            models.Index(fields=["type"], name="inv_mov_type_idx"),
            models.Index(fields=["created_at"], name="inv_mov_created_idx"),
        ]
        constraints = [
            models.CheckConstraint(condition=models.Q(type__in=[c[0] for c in InventoryMovementType.choices]), name="chk_inventory_movements_type"),
        ]


class ManualSale(models.Model):
    """Lançamento financeiro de uma baixa manual paga; no máximo um por movimentação."""
    AUTO = "AUTO"
    RETROACTIVE = "RETROACTIVE"

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    movement = models.OneToOneField(InventoryMovement, db_column="movement_id", on_delete=models.PROTECT, related_name="sale")
    quantity = models.PositiveIntegerField()
    unit_price_cents = models.PositiveIntegerField()
    revenue_cents = models.PositiveIntegerField()
    # Vazio = custo de aquisição ainda não cadastrado; o lucro só é calculado quando existir.
    unit_cost_cents = models.PositiveIntegerField(null=True, blank=True)
    # Data original da baixa; created_at guarda quando o lançamento foi feito.
    sold_at = models.DateTimeField()
    origin = models.CharField(max_length=16, choices=[(AUTO, AUTO), (RETROACTIVE, RETROACTIVE)])
    created_at = models.DateTimeField()

    class Meta:
        managed = True
        db_table = "manual_sales"
        indexes = [models.Index(fields=["sold_at"], name="manual_sales_sold_at_idx")]

    @property
    def cost_cents(self):
        return None if self.unit_cost_cents is None else self.unit_cost_cents * self.quantity


class WriteOffDismissal(models.Model):
    """Baixa que não foi venda (ex.: peça cadastrada em dobro): fica fora do financeiro."""
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    movement = models.OneToOneField(InventoryMovement, db_column="movement_id", on_delete=models.PROTECT, related_name="dismissal")
    dismissed_by = models.ForeignKey(AdminUser, db_column="dismissed_by_admin_user_id", null=True, blank=True, on_delete=models.SET_NULL, related_name="+")
    created_at = models.DateTimeField()

    class Meta:
        managed = True
        db_table = "write_off_dismissals"
