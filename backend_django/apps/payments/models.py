import uuid
from django.db import models
from apps.orders.models import Order, PaymentMethod, PaymentStatus


class Payment(models.Model):
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    order = models.ForeignKey(Order, db_column="order_id", on_delete=models.CASCADE, related_name="payments")
    provider = models.TextField()
    method = models.TextField(choices=PaymentMethod.choices)
    status = models.TextField(choices=PaymentStatus.choices, default=PaymentStatus.PENDING)
    amount_cents = models.IntegerField()
    external_id = models.TextField(null=True, blank=True)
    idempotency_key = models.CharField(max_length=191, unique=True, null=True, blank=True)
    generated_at = models.DateTimeField()
    expires_at = models.DateTimeField()
    paid_at = models.DateTimeField(null=True, blank=True)
    metadata = models.JSONField(null=True, blank=True)
    created_at = models.DateTimeField()
    updated_at = models.DateTimeField()

    class Meta:
        managed = False
        db_table = "payments"
