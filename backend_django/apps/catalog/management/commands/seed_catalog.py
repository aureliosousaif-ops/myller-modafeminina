"""Carga inicial do catálogo a partir de apps/catalog/seed_data.json.

O JSON é gerado de frontend/js/data/products.js (a vitrine estática), para que o
externalKey enviado pelo checkout exista no banco.

Idempotente: pode rodar várias vezes. Produtos/categorias/tamanhos existentes NÃO
são sobrescritos (edições feitas no painel admin são preservadas).

Estoque: por padrão NÃO cria estoque. Use --stock N para criar o estoque inicial
das variantes que ainda não têm registro de estoque (registra movimento IN).

    python manage.py seed_catalog --dry-run
    python manage.py seed_catalog --stock 5
"""
import json
from pathlib import Path

from django.core.management.base import BaseCommand, CommandError
from django.db import transaction
from django.utils import timezone

from apps.catalog.models import Category, Product, ProductImage, ProductSection, ProductVariant, Size
from apps.catalog.sizes import canonical_size
from apps.catalog.slugify import generate_unique_slug
from apps.inventory.models import Inventory, InventoryMovement

SEED_FILE = Path(__file__).resolve().parents[2] / "seed_data.json"
SIZE_ORDER = {"PP": 0, "P": 1, "M": 2, "G": 3, "GG": 4, "U": 5, "Tamanho único": 5}


class DryRun(Exception):
    pass


class Command(BaseCommand):
    help = "Cadastra categorias, tamanhos, produtos e variantes da vitrine (idempotente)."

    def add_arguments(self, parser):
        parser.add_argument("--stock", type=int, default=None, help="Estoque inicial por variante (só onde não houver estoque).")
        parser.add_argument("--dry-run", action="store_true", help="Mostra o que seria feito e desfaz tudo.")
        parser.add_argument("--file", default=str(SEED_FILE))

    def handle(self, *args, **opts):
        stock = opts["stock"]
        if stock is not None and not (0 <= stock <= 10000):
            raise CommandError("--stock deve estar entre 0 e 10000.")
        try:
            data = json.loads(Path(opts["file"]).read_text(encoding="utf-8"))
        except (OSError, ValueError) as e:
            raise CommandError(f"Não foi possível ler o arquivo de seed: {e}") from e

        valid_sections = {c[0] for c in ProductSection.choices}
        stats = {"categorias": 0, "tamanhos": 0, "produtos": 0, "variantes": 0, "imagens": 0, "estoques": 0}
        now = timezone.now()
        try:
            with transaction.atomic():
                for order, item in enumerate(data.get("products", [])):
                    section = str(item["section"]).upper()
                    if section not in valid_sections:
                        raise CommandError(f"Seção inválida em {item['externalKey']}: {section}")

                    category = Category.objects.filter(name=item["category"]).first()
                    if not category:
                        category = Category.objects.create(
                            name=item["category"], slug=generate_unique_slug(Category, item["category"]),
                            sort_order=Category.objects.count(), is_active=True, created_at=now, updated_at=now,
                        )
                        stats["categorias"] += 1

                    product = Product.objects.filter(external_key=item["externalKey"]).first()
                    if not product:
                        product = Product.objects.create(
                            external_key=item["externalKey"], name=item["name"],
                            slug=generate_unique_slug(Product, item["externalKey"]), category=category,
                            description=item.get("description"), section=section,
                            price_pix_cents=int(item["pricePixCents"]), price_normal_cents=item.get("priceNormalCents"),
                            is_active=True, created_at=now, updated_at=now,
                        )
                        stats["produtos"] += 1
                        image = item.get("image") or {}
                        if image.get("url"):
                            ProductImage.objects.create(
                                product=product, url=image["url"], local_path=None, srcset=image.get("srcset"),
                                alt_text=image.get("altText"), position=0, is_primary=True, created_at=now, updated_at=now,
                            )
                            stats["imagens"] += 1

                    for label in map(canonical_size, item.get("sizes", [])):
                        size = Size.objects.filter(label=label).first()
                        if not size:
                            size = Size.objects.create(label=label, sort_order=SIZE_ORDER.get(label, 99), created_at=now, updated_at=now)
                            stats["tamanhos"] += 1
                        variant = ProductVariant.objects.filter(product=product, size=size).first()
                        if not variant:
                            variant = ProductVariant.objects.create(product=product, size=size, is_active=True, created_at=now, updated_at=now)
                            stats["variantes"] += 1
                        if stock is not None and not Inventory.objects.filter(variant=variant).exists():
                            Inventory.objects.create(
                                variant=variant, quantity_on_hand=stock, quantity_reserved=0, min_stock=0,
                                created_at=now, updated_at=now,
                            )
                            if stock > 0:
                                InventoryMovement.objects.create(
                                    variant=variant, type="IN", quantity=stock, reason="Estoque inicial (seed_catalog)",
                                    idempotency_key=f"seed:{variant.id}", created_at=now,
                                )
                            stats["estoques"] += 1
                if opts["dry_run"]:
                    raise DryRun()
        except DryRun:
            self.stdout.write(self.style.WARNING("DRY-RUN: nada foi gravado."))
        resumo = ", ".join(f"{k}={v}" for k, v in stats.items())
        prefixo = "Seriam criados" if opts["dry_run"] else "Criados"
        self.stdout.write(self.style.SUCCESS(f"{prefixo}: {resumo}"))
