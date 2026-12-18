import uuid
from django.db import models


class Customer(models.Model):
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    full_name = models.TextField()
    email = models.CharField(max_length=254, unique=True, null=True, blank=True)
    phone = models.CharField(max_length=64, null=True, blank=True)
    is_active = models.BooleanField(default=True)
    created_at = models.DateTimeField()
    updated_at = models.DateTimeField()

    class Meta:
        managed = True
        db_table = "customers"
        indexes = [
            models.Index(fields=["phone"], name="customers_phone_idx"),
        ]


class CustomerCredential(models.Model):
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    customer = models.OneToOneField(
        Customer,
        db_column="customer_id",
        on_delete=models.CASCADE,
        related_name="credential",
    )
    password_hash = models.TextField()
    is_active = models.BooleanField(default=True)
    password_updated_at = models.DateTimeField()
    last_login_at = models.DateTimeField(null=True, blank=True)
    failed_login_count = models.IntegerField(default=0)
    locked_until = models.DateTimeField(null=True, blank=True)
    created_at = models.DateTimeField()
    updated_at = models.DateTimeField()

    class Meta:
        managed = True
        db_table = "customer_credentials"


class CustomerSession(models.Model):
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    customer = models.ForeignKey(
        Customer,
        db_column="customer_id",
        on_delete=models.CASCADE,
        related_name="sessions",
    )
    expires_at = models.DateTimeField()
    revoked_at = models.DateTimeField(null=True, blank=True)
    last_seen_at = models.DateTimeField(null=True, blank=True)
    ip_address = models.CharField(max_length=64, null=True, blank=True)
    user_agent = models.TextField(null=True, blank=True)
    created_at = models.DateTimeField()
    updated_at = models.DateTimeField()

    class Meta:
        managed = True
        db_table = "customer_sessions"
        indexes = [
            models.Index(fields=["customer", "expires_at"], name="customer_sessions_cust_exp_idx"),
        ]


class Address(models.Model):
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    customer = models.ForeignKey(Customer, db_column="customer_id", on_delete=models.CASCADE, related_name="addresses")
    label = models.TextField(null=True, blank=True)
    recipient_name = models.TextField(null=True, blank=True)
    phone = models.TextField(null=True, blank=True)
    cep = models.TextField()
    street = models.TextField()
    number = models.TextField()
    complement = models.TextField(null=True, blank=True)
    district = models.TextField()
    city = models.TextField()
    state = models.TextField()
    country = models.CharField(max_length=8, default="BR")
    is_default = models.BooleanField(default=False)
    created_at = models.DateTimeField()
    updated_at = models.DateTimeField()

    class Meta:
        managed = True
        db_table = "addresses"
        indexes = [
            models.Index(fields=["customer", "is_default"], name="addresses_cust_default_idx"),
        ]


class Favorite(models.Model):
    """Peça favoritada pela cliente (lista de desejos)."""
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    customer = models.ForeignKey(Customer, db_column="customer_id", on_delete=models.CASCADE, related_name="favorites")
    product = models.ForeignKey("catalog.Product", db_column="product_id", on_delete=models.CASCADE, related_name="favorited_by")
    created_at = models.DateTimeField()

    class Meta:
        managed = True
        db_table = "customer_favorites"
        constraints = [
            models.UniqueConstraint(fields=["customer", "product"], name="uq_customer_favorite"),
        ]
