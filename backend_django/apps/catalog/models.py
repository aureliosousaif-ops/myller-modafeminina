import uuid
from django.db import models


class ProductSection(models.TextChoices):
    DROP = "DROP", "DROP"
    COLECAO = "COLECAO", "COLECAO"
    ESTOQUE = "ESTOQUE", "ESTOQUE"  # sem destaque: só em "Todas as peças"


class Category(models.Model):
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    name = models.CharField(max_length=255, unique=True)
    slug = models.CharField(max_length=255, unique=True)
    sort_order = models.IntegerField(default=0)
    is_active = models.BooleanField(default=True)
    created_at = models.DateTimeField()
    updated_at = models.DateTimeField()

    class Meta:
        managed = True
        db_table = "categories"

    def __str__(self):
        return self.name


class Product(models.Model):
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    external_key = models.CharField(max_length=255, unique=True)
    name = models.TextField()
    slug = models.CharField(max_length=255, unique=True)
    category = models.ForeignKey(Category, db_column="category_id", on_delete=models.PROTECT, related_name="products")
    description = models.TextField(null=True, blank=True)
    section = models.CharField(max_length=32, choices=ProductSection.choices)
    price_pix_cents = models.IntegerField()
    price_normal_cents = models.IntegerField(null=True, blank=True)
    # Custo de aquisição, só para o lucro no painel. Nunca sai na API pública.
    cost_cents = models.PositiveIntegerField(null=True, blank=True)
    is_active = models.BooleanField(default=True)
    # Medidas da peça embalada, usadas na cotação de frete. Vazias = frete cotado à mão.
    weight_grams = models.PositiveIntegerField(null=True, blank=True)
    length_cm = models.PositiveSmallIntegerField(null=True, blank=True)
    width_cm = models.PositiveSmallIntegerField(null=True, blank=True)
    height_cm = models.PositiveSmallIntegerField(null=True, blank=True)
    created_at = models.DateTimeField()
    updated_at = models.DateTimeField()

    class Meta:
        managed = True
        db_table = "products"
        indexes = [
            models.Index(fields=["section"], name="products_section_idx"),
        ]
        constraints = [
            models.CheckConstraint(condition=models.Q(section__in=[c[0] for c in ProductSection.choices]), name="chk_products_section"),
            models.CheckConstraint(condition=models.Q(price_pix_cents__gte=0), name="chk_products_price_pix"),
        ]


class ProductImage(models.Model):
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    product = models.ForeignKey(Product, db_column="product_id", on_delete=models.CASCADE, related_name="images")
    url = models.TextField()
    local_path = models.TextField(null=True, blank=True)
    srcset = models.TextField(null=True, blank=True)
    alt_text = models.TextField(null=True, blank=True)
    position = models.IntegerField(default=0)
    is_primary = models.BooleanField(default=False)
    created_at = models.DateTimeField()
    updated_at = models.DateTimeField()

    class Meta:
        managed = True
        db_table = "product_images"
        indexes = [
            models.Index(fields=["product", "is_primary"], name="product_images_primary_idx"),
        ]


class Size(models.Model):
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    label = models.CharField(max_length=50, unique=True)
    sort_order = models.IntegerField(default=0)
    created_at = models.DateTimeField()
    updated_at = models.DateTimeField()

    class Meta:
        managed = True
        db_table = "sizes"


class ProductVariant(models.Model):
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    product = models.ForeignKey(Product, db_column="product_id", on_delete=models.CASCADE, related_name="variants")
    size = models.ForeignKey(Size, db_column="size_id", on_delete=models.PROTECT, related_name="variants")
    is_active = models.BooleanField(default=True)
    created_at = models.DateTimeField()
    updated_at = models.DateTimeField()

    class Meta:
        managed = True
        db_table = "product_variants"
        constraints = [
            models.UniqueConstraint(fields=["product", "size"], name="product_variants_product_size_key"),
        ]
