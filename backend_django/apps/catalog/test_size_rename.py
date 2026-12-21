"""Migração 0003: o tamanho "U" vira "Único"."""
import importlib
import uuid

from django.apps import apps as django_apps
from django.test import TestCase
from django.utils import timezone

from apps.catalog.models import Category, Product, ProductVariant, Size

mig = importlib.import_module("apps.catalog.migrations.0003_rename_size_u_to_unico")


class SizeRenameTests(TestCase):
    def _product(self, slug):
        now = timezone.now()
        cat, _ = Category.objects.get_or_create(slug="vestidos", defaults={"id": uuid.uuid4(), "name": "Vestidos", "created_at": now, "updated_at": now})
        return Product.objects.create(id=uuid.uuid4(), name=slug, slug=slug, external_key=slug, category=cat, price_pix_cents=1000, section="COLECAO", is_active=True, created_at=now, updated_at=now)

    def _size(self, label):
        now = timezone.now()
        return Size.objects.create(label=label, created_at=now, updated_at=now)

    def _variant(self, product, size):
        now = timezone.now()
        return ProductVariant.objects.create(product=product, size=size, is_active=True, created_at=now, updated_at=now)

    def test_renames_when_only_u_exists(self):
        u = self._size("U")
        mig.forwards(django_apps, None)
        u.refresh_from_db()
        self.assertEqual(u.label, "Único")

    def test_merges_into_existing_unico(self):
        u, unico = self._size("U"), self._size("Único")
        a, b = self._product("a"), self._product("b")
        va = self._variant(a, u)
        self._variant(b, u)
        self._variant(b, unico)
        mig.forwards(django_apps, None)
        va.refresh_from_db()
        self.assertEqual(va.size_id, unico.id)
        self.assertTrue(Size.objects.filter(label="U").exists())  # b ainda tem as duas
