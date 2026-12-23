"""Tamanho único: junção dos cadastros repetidos e bloqueio de novas grafias."""
import importlib
import json
import uuid

from django.apps import apps as django_apps
from django.conf import settings
from django.test import Client, TestCase
from django.utils import timezone

from apps.accounts.models import AdminUser
from apps.accounts.security import create_admin_session_token, hash_password
from apps.catalog.models import Category, Product, ProductVariant, Size
from apps.catalog.sizes import canonical_size
from apps.inventory.models import Inventory, InventoryMovement
from apps.orders.models import Order, OrderItem

mig = importlib.import_module("apps.inventory.migrations.0004_merge_one_size")
SAME = {"HTTP_SEC_FETCH_SITE": "same-origin"}


class OneSizeTests(TestCase):
    def setUp(self):
        self.now = timezone.now()
        self.cat = Category.objects.create(name="Vestidos", slug="vestidos", sort_order=0, is_active=True, created_at=self.now, updated_at=self.now)

    def _size(self, label, order=0):
        return Size.objects.create(label=label, sort_order=order, created_at=self.now, updated_at=self.now)

    def _product(self, slug):
        return Product.objects.create(external_key=slug, name=slug, slug=slug, category=self.cat, section="COLECAO", price_pix_cents=1000, is_active=True, created_at=self.now, updated_at=self.now)

    def _variant(self, product, size, stock=None, active=True):
        v = ProductVariant.objects.create(product=product, size=size, is_active=active, created_at=self.now, updated_at=self.now)
        if stock is not None:
            Inventory.objects.create(variant=v, quantity_on_hand=stock, quantity_reserved=0, min_stock=0, created_at=self.now, updated_at=self.now)
        return v

    def _run(self):
        mig.forwards(django_apps, None)

    def test_merges_stock_history_and_orders(self):
        unico, tam, veste, m = self._size("Único", 6), self._size("Tamanho único"), self._size("Veste do 36-42"), self._size("M", 2)
        # preso: saldo no tamanho desativado, como o Vestido Pérola branco
        preso = self._product("preso"); self._variant(preso, unico, 1, active=False); self._variant(preso, tam)
        # dobrado: a mesma peça contada nos dois, como o Vestido Mily
        dobrado = self._product("dobrado"); d_old = self._variant(dobrado, unico, 1, active=False); d_new = self._variant(dobrado, tam, 1)
        so_unico = self._product("so-unico"); solo = self._variant(so_unico, unico, 3)
        outro = self._product("outro"); grade = self._variant(outro, m, 5); self._variant(outro, veste, 0)
        pay = uuid.uuid4()
        mv = InventoryMovement.objects.create(variant=d_old, type="OUT", quantity=1, reason="Venda", idempotency_key=f"sale:{pay}:{d_old.id}", created_at=self.now)
        order = Order.objects.create(code="P-9", status="PAID", channel="WEB", subtotal_cents=1, total_cents=1, payment_status="PAID", created_at=self.now, updated_at=self.now)
        item = OrderItem.objects.create(order=order, product=dobrado, variant=d_old, product_name_snapshot="x", size_snapshot="Único", unit_price_cents=1, quantity=1, line_total_cents=1, created_at=self.now, updated_at=self.now)

        self._run()
        self.assertEqual(sorted(Size.objects.values_list("label", flat=True)), ["M", "Tamanho único"])
        self.assertEqual(Size.objects.get(label="Tamanho único").sort_order, 6)
        stock = {v.product.slug: (v.is_active, v.inventory.quantity_on_hand) for v in ProductVariant.objects.filter(size__label="Tamanho único").select_related("product", "inventory")}
        self.assertEqual(stock, {"preso": (True, 1), "dobrado": (True, 1), "so-unico": (True, 3), "outro": (True, 0)})
        self.assertEqual(ProductVariant.objects.get(id=solo.id).size_id, tam.id)  # sacolas salvas continuam valendo
        self.assertEqual(grade.inventory.quantity_on_hand, 5)
        mv.refresh_from_db(); item.refresh_from_db()
        self.assertEqual((mv.variant_id, mv.created_at, mv.reason, mv.idempotency_key), (d_new.id, self.now, "Venda", f"sale:{pay}:{d_new.id}"))
        self.assertEqual((item.variant_id, item.size_snapshot), (d_new.id, "Único"))
        fix = InventoryMovement.objects.get(type="ADJUSTMENT_OUT")
        self.assertEqual((fix.variant_id, fix.quantity), (d_new.id, 1))

        before = (Size.objects.count(), InventoryMovement.objects.count())
        self._run()
        self.assertEqual((Size.objects.count(), InventoryMovement.objects.count()), before)

    def test_renames_when_only_unico_exists(self):
        size = self._size("Único")
        self._run()
        size.refresh_from_db()
        self.assertEqual(size.label, "Tamanho único")

    def test_panel_never_creates_a_second_one_size(self):
        self.assertEqual({canonical_size(x) for x in ("U", "único", "TAMANHO UNICO", "Veste do 36-42", " Unico ")}, {"Tamanho único"})
        self.assertEqual([canonical_size(x) for x in ("M", "36", "38-40", "")], ["M", "36", "38-40", ""])
        admin = AdminUser.objects.create(name="Dona", email="dona@teste.local", password_hash=hash_password("Senha12345678"), role="ADMIN", is_active=True, created_at=self.now, updated_at=self.now)
        c = Client(HTTP_HOST="localhost")
        c.cookies[settings.ADMIN_SESSION_COOKIE] = create_admin_session_token(admin)
        for label in ("Único", "Tamanho Único", "Veste do 36-42"):
            self.assertEqual(c.post("/api/v1/admin/sizes", data=json.dumps({"label": label}), content_type="application/json", **SAME).status_code, 201)
        self.assertEqual(list(Size.objects.values_list("label", flat=True)), ["Tamanho único"])
        p = self._product("peca")
        body = {"variants": [{"sizeLabel": "Tamanho único", "isActive": True}, {"sizeLabel": "Único", "isActive": False}]}
        self.assertEqual(c.patch(f"/api/v1/admin/products/{p.id}", data=json.dumps(body), content_type="application/json", **SAME).status_code, 200)
        self.assertEqual(list(p.variants.values_list("size__label", "is_active")), [("Tamanho único", True)])
