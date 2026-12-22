"""Frete: cotações guardadas, envio do pedido e tokens das integrações (cifrados)."""
import uuid

from django.db import models


class ShippingQuote(models.Model):
    """Cotação feita pelo servidor. O checkout só aceita opções que estão aqui."""

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    customer = models.ForeignKey("customers.Customer", db_column="customer_id", on_delete=models.CASCADE, related_name="+")
    destination_cep = models.CharField(max_length=8)
    items_hash = models.CharField(max_length=64)
    items = models.JSONField(default=list)  # produtos, quantidades, medidas e valores usados
    options = models.JSONField(default=list)  # opções válidas devolvidas pelos fornecedores
    providers = models.JSONField(default=dict)  # situação de cada integração na cotação
    created_at = models.DateTimeField()
    expires_at = models.DateTimeField()

    class Meta:
        managed = True
        db_table = "shipping_quotes"
        indexes = [models.Index(fields=["customer", "created_at"], name="idx_shipping_quotes_customer")]


class Shipment(models.Model):
    """Frete escolhido no pedido e a etiqueta. Um envio por pedido."""

    PROVIDERS = ("SUPERFRETE", "MELHOR_ENVIO", "CORREIOS", "MANUAL")  # MELHOR_ENVIO/CORREIOS: só histórico
    LABEL_STATUS = ("NONE", "IN_CART", "PURCHASED", "GENERATED", "CANCELED")

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    order = models.OneToOneField("orders.Order", db_column="order_id", on_delete=models.CASCADE, related_name="shipment")
    quote = models.ForeignKey(ShippingQuote, db_column="quote_id", null=True, blank=True, on_delete=models.SET_NULL, related_name="+")
    provider = models.CharField(max_length=16)
    service_id = models.CharField(max_length=32)
    carrier_name = models.CharField(max_length=60)
    service_name = models.CharField(max_length=60)
    price_cents = models.IntegerField()
    delivery_days_min = models.PositiveSmallIntegerField(null=True, blank=True)
    delivery_days_max = models.PositiveSmallIntegerField(null=True, blank=True)
    package = models.JSONField(default=dict)  # peso e medidas usados na cotação
    label_status = models.CharField(max_length=16, default="NONE")
    provider_order_id = models.CharField(max_length=64, null=True, blank=True)  # id da etiqueta no fornecedor (SuperFrete)
    provider_protocol = models.CharField(max_length=64, null=True, blank=True)
    label_price_cents = models.IntegerField(null=True, blank=True)
    label_purchased_at = models.DateTimeField(null=True, blank=True)
    label_generated_at = models.DateTimeField(null=True, blank=True)
    tracking_synced_at = models.DateTimeField(null=True, blank=True)
    tracking_url = models.CharField(max_length=300, null=True, blank=True)  # link oficial enviado pelo fornecedor
    last_error = models.CharField(max_length=300, null=True, blank=True)
    created_at = models.DateTimeField()
    updated_at = models.DateTimeField()

    class Meta:
        managed = True
        db_table = "shipments"
        constraints = [
            models.UniqueConstraint(fields=["provider_order_id"], name="uniq_shipments_provider_order"),
        ]


class IntegrationToken(models.Model):
    """Tokens OAuth do Melhor Envio, cifrados com a mesma chave das credenciais de pagamento."""

    provider = models.CharField(max_length=32, primary_key=True)
    environment = models.CharField(max_length=16)
    access_token_enc = models.TextField()
    refresh_token_enc = models.TextField(null=True, blank=True)
    expires_at = models.DateTimeField(null=True, blank=True)
    connected_by_name = models.CharField(max_length=191, blank=True, default="")
    connected_at = models.DateTimeField()
    updated_at = models.DateTimeField()

    class Meta:
        managed = True
        db_table = "shipping_integration_tokens"


class ShippingSetting(models.Model):
    """Configurações de frete feitas pelo painel: uma linha para a loja e uma por integração.

    `values` guarda só dados não secretos; `secrets_enc` guarda credenciais cifradas (Fernet,
    MYLLER_SETTINGS_ENCRYPTION_KEY), que nunca voltam ao navegador.
    """

    scope = models.CharField(primary_key=True, max_length=20)  # STORE | SUPERFRETE | MELHOR_ENVIO | CORREIOS
    enabled = models.BooleanField(default=True)
    values = models.JSONField(default=dict, blank=True)
    secrets_enc = models.JSONField(default=dict, blank=True)
    last_check_at = models.DateTimeField(null=True, blank=True)
    last_check_ok = models.BooleanField(null=True, blank=True)
    last_check_message = models.CharField(max_length=300, blank=True, default="")
    updated_by_name = models.CharField(max_length=120, blank=True, default="")
    updated_at = models.DateTimeField()

    class Meta:
        managed = True
        db_table = "shipping_settings"


class ShippingWebhookEvent(models.Model):
    """Registro dos webhooks de frete recebidos (sem dados pessoais). `dedupe_key` garante idempotência."""

    id = models.BigAutoField(primary_key=True)
    provider = models.CharField(max_length=16)
    event = models.CharField(max_length=40)
    provider_order_id = models.CharField(max_length=64)
    dedupe_key = models.CharField(max_length=120, unique=True)
    data = models.JSONField(default=dict, blank=True)  # situação, rastreio e datas; nada de endereço ou documento
    result = models.CharField(max_length=20, default="received")  # processed | unknown_order | received
    received_at = models.DateTimeField()

    class Meta:
        managed = True
        db_table = "shipping_webhook_events"
        indexes = [models.Index(fields=["provider_order_id", "received_at"], name="idx_ship_webhook_order")]
