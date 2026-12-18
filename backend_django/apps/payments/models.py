import uuid
from django.db import models
from apps.orders.models import Order, PaymentMethod, PaymentStatus


class Payment(models.Model):
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    order = models.ForeignKey(Order, db_column="order_id", on_delete=models.CASCADE, related_name="payments")
    provider = models.CharField(max_length=32)
    method = models.CharField(max_length=32, choices=PaymentMethod.choices)
    status = models.CharField(max_length=32, choices=PaymentStatus.choices, default=PaymentStatus.PENDING)
    amount_cents = models.IntegerField()
    external_id = models.CharField(max_length=64, null=True, blank=True)
    idempotency_key = models.CharField(max_length=191, unique=True, null=True, blank=True)
    generated_at = models.DateTimeField()
    expires_at = models.DateTimeField()
    paid_at = models.DateTimeField(null=True, blank=True)
    metadata = models.JSONField(null=True, blank=True)
    created_at = models.DateTimeField()
    updated_at = models.DateTimeField()

    class Meta:
        managed = True
        db_table = "payments"
        indexes = [
            models.Index(fields=["status"], name="payments_status_idx"),
            models.Index(fields=["external_id"], name="payments_external_id_idx"),
            models.Index(fields=["status", "expires_at"], name="payments_status_expires_at_idx"),
        ]
        constraints = [
            # NULL nao conflita no MySQL: varios pagamentos sem external_id sao permitidos.
            models.UniqueConstraint(fields=["provider", "external_id"], name="payments_provider_external_id_key"),
            # CARD aceito para preservar historico; novas compras sao PIX (regra na view).
            models.CheckConstraint(condition=models.Q(method__in=[c[0] for c in PaymentMethod.choices]), name="chk_payments_method"),
            models.CheckConstraint(condition=models.Q(status__in=[c[0] for c in PaymentStatus.choices]), name="chk_payments_status"),
        ]
