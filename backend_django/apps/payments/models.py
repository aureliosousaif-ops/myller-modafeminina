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


class PaymentProviderSetting(models.Model):
    """Credenciais do provedor guardadas pelo painel (cifradas com Fernet).

    Só valem para os pagamentos depois de um teste de conexão bem-sucedido
    (``validated_at``); qualquer troca de credencial zera a validação e o
    sistema volta a usar as variáveis de ambiente até um novo teste.
    """

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    provider = models.CharField(max_length=32, unique=True)
    environment = models.CharField(max_length=16, default="sandbox")
    # Liga/desliga a opção no checkout. Desligar não afeta cobranças já criadas (webhook segue valendo).
    enabled = models.BooleanField(default=True)
    access_token_enc = models.TextField(null=True, blank=True)
    access_token_hint = models.CharField(max_length=32, blank=True, default="")
    public_key_enc = models.TextField(null=True, blank=True)
    public_key_hint = models.CharField(max_length=32, blank=True, default="")
    webhook_secret_enc = models.TextField(null=True, blank=True)
    webhook_secret_hint = models.CharField(max_length=32, blank=True, default="")
    validated_at = models.DateTimeField(null=True, blank=True)
    last_test_at = models.DateTimeField(null=True, blank=True)
    last_test_result = models.CharField(max_length=32, blank=True, default="")
    updated_by = models.ForeignKey(
        "accounts.AdminUser", db_column="updated_by_id", null=True, blank=True,
        on_delete=models.SET_NULL, related_name="+",
    )
    created_at = models.DateTimeField()
    updated_at = models.DateTimeField()

    class Meta:
        managed = True
        db_table = "payment_provider_settings"


class PaymentSettingAudit(models.Model):
    """Quem mexeu na configuração e o quê. Nunca guarda valores de credenciais."""

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    provider = models.CharField(max_length=32)
    action = models.CharField(max_length=32)
    detail = models.CharField(max_length=200, blank=True, default="")
    actor = models.ForeignKey(
        "accounts.AdminUser", db_column="actor_id", null=True, blank=True,
        on_delete=models.SET_NULL, related_name="+",
    )
    actor_name = models.CharField(max_length=191, blank=True, default="")
    created_at = models.DateTimeField()

    class Meta:
        managed = True
        db_table = "payment_setting_audits"
        indexes = [models.Index(fields=["provider", "-created_at"], name="pay_set_audit_prov_idx")]


class PaymentEvent(models.Model):
    """Histórico do que aconteceu com os pagamentos (webhooks, consultas, falhas).

    ``(provider, event_id)`` é único: a mesma notificação reenviada pelo provedor não gera
    outra linha. Não guarda corpo de webhook, CPF nem credenciais.
    """

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    provider = models.CharField(max_length=32)
    event_id = models.CharField(max_length=160)
    event_type = models.CharField(max_length=64, blank=True, default="")
    source = models.CharField(max_length=16, default="webhook")  # webhook | consulta | sistema
    payment = models.ForeignKey(Payment, db_column="payment_id", null=True, blank=True, on_delete=models.CASCADE, related_name="events")
    external_id = models.CharField(max_length=64, blank=True, default="")
    result = models.CharField(max_length=40, blank=True, default="")
    detail = models.CharField(max_length=200, blank=True, default="")
    attempts = models.IntegerField(default=1)
    created_at = models.DateTimeField()
    processed_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        managed = True
        db_table = "payment_events"
        constraints = [models.UniqueConstraint(fields=["provider", "event_id"], name="payment_events_provider_event_key")]
        indexes = [models.Index(fields=["payment", "created_at"], name="payment_events_pay_idx")]
