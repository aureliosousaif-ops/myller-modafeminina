"""CMS de textos: permissões, rascunho, publicação, histórico, prévia e loja."""
import html
import re
from pathlib import Path

from django.conf import settings
from django.test import TestCase
from django.utils import timezone

from apps.accounts.models import AdminUser
from apps.accounts.security import create_admin_session_token
from apps.cms.content_registry import BY_KEY, FIELDS
from apps.cms.models import ContentBlock, ContentRevision

SAME = {"HTTP_SEC_FETCH_SITE": "same-origin"}
BASE = "/api/v1/admin/cms/content"
PUBLIC = "/api/v1/public/site-content"


def _admin(role):
    now = timezone.now()
    return AdminUser.objects.create(
        name=f"{role.title()} Teste", email=f"{role.lower()}@teste.local", password_hash="x",
        role=role, is_active=True, created_at=now, updated_at=now,
    )


class ContentApiTests(TestCase):
    def setUp(self):
        self.admin = _admin("ADMIN")
        self.manager = _admin("MANAGER")
        self.operator = _admin("OPERATOR")

    def login(self, user):
        self.client.cookies[settings.ADMIN_SESSION_COOKIE] = create_admin_session_token(user)

    def draft(self, key, text):
        return self.client.put(f"{BASE}/{key}/draft", {"text": text}, content_type="application/json", **SAME)

    def publish(self, key):
        return self.client.post(f"{BASE}/{key}/publish", **SAME)

    # --- permissões ----------------------------------------------------
    def test_anonymous_and_operator_blocked(self):
        self.assertIn(self.client.get(BASE).status_code, (401, 403))
        self.assertIn(self.draft("hero.subtitle", "Oi").status_code, (401, 403))
        self.login(self.operator)
        self.assertEqual(self.client.get(BASE).status_code, 403)
        self.assertEqual(self.draft("hero.subtitle", "Oi").status_code, 403)

    def test_manager_drafts_but_cannot_publish(self):
        self.login(self.manager)
        data = self.client.get(BASE).json()["data"]
        self.assertTrue(data["canWrite"])
        self.assertFalse(data["canPublish"])
        self.assertEqual(self.draft("hero.subtitle", "Frete grátis acima de R$ 300").status_code, 200)
        self.assertEqual(self.publish("hero.subtitle").status_code, 403)
        self.assertIsNone(ContentBlock.objects.get(key="hero.subtitle").published_text)

    def test_mutation_requires_same_origin(self):
        self.login(self.admin)
        r = self.client.put(f"{BASE}/hero.subtitle/draft", {"text": "X"}, content_type="application/json",
                            HTTP_SEC_FETCH_SITE="cross-site")
        self.assertEqual(r.status_code, 403)

    # --- listagem ------------------------------------------------------
    def test_list_has_every_registry_field_with_defaults(self):
        self.login(self.admin)
        items = self.client.get(BASE).json()["data"]["items"]
        self.assertEqual([i["key"] for i in items], [f.key for f in FIELDS])
        first = items[0]
        self.assertEqual(first["publishedText"], FIELDS[0].default)
        self.assertEqual(first["status"], "ORIGINAL")
        self.assertFalse(first["hasDraft"])

    # --- fluxo rascunho → publicação ------------------------------------
    def test_draft_not_public_until_published(self):
        self.login(self.admin)
        self.draft("hero.subtitle", "  Nova   frase  da loja ")
        self.client.cookies.clear()
        self.assertEqual(self.client.get(PUBLIC).json()["data"]["texts"], {})
        self.login(self.admin)
        r = self.publish("hero.subtitle")
        self.assertEqual(r.status_code, 200)
        self.assertEqual(r.json()["data"]["publishedText"], "Nova frase da loja")
        self.assertEqual(r.json()["data"]["publishedBy"], "Admin Teste")
        self.client.cookies.clear()
        self.assertEqual(self.client.get(PUBLIC).json()["data"]["texts"], {"hero.subtitle": "Nova frase da loja"})

    def test_publish_without_draft_conflicts(self):
        self.login(self.admin)
        self.assertEqual(self.publish("hero.subtitle").status_code, 409)

    def test_discard_keeps_published(self):
        self.login(self.admin)
        self.draft("hero.subtitle", "Primeira")
        self.publish("hero.subtitle")
        self.draft("hero.subtitle", "Segunda")
        self.assertEqual(self.client.post(f"{BASE}/hero.subtitle/discard", **SAME).status_code, 200)
        b = ContentBlock.objects.get(key="hero.subtitle")
        self.assertEqual(b.published_text, "Primeira")
        self.assertIsNone(b.draft_text)

    def test_history_and_restore_original(self):
        self.login(self.admin)
        self.draft("hero.subtitle", "Primeira")
        self.publish("hero.subtitle")
        hist = self.client.get(f"{BASE}/hero.subtitle/history").json()["data"]["items"]
        self.assertEqual([h["action"] for h in hist], ["PUBLISH", "DRAFT"])
        self.assertEqual(hist[0]["previousText"], BY_KEY["hero.subtitle"].default)
        self.assertEqual(hist[0]["actorName"], "Admin Teste")
        r = self.client.post(f"{BASE}/hero.subtitle/restore", {"original": True}, content_type="application/json", **SAME)
        self.assertEqual(r.json()["data"]["draftText"], BY_KEY["hero.subtitle"].default)
        self.publish("hero.subtitle")
        self.assertIsNone(ContentBlock.objects.get(key="hero.subtitle").published_text)
        self.client.cookies.clear()
        self.assertEqual(self.client.get(PUBLIC).json()["data"]["texts"], {})

    def test_restore_revision_from_other_key_is_rejected(self):
        self.login(self.admin)
        self.draft("hero.eyebrow", "Outro")
        rev = ContentRevision.objects.get(block__key="hero.eyebrow")
        r = self.client.post(f"{BASE}/hero.subtitle/restore", {"revisionId": str(rev.id)}, content_type="application/json", **SAME)
        self.assertEqual(r.status_code, 404)

    # --- validação -----------------------------------------------------
    def test_validation(self):
        self.login(self.admin)
        self.assertEqual(self.draft("hero.subtitle", "   ").status_code, 400)
        self.assertEqual(self.draft("hero.subtitle", "x" * 141).status_code, 400)
        self.assertEqual(self.draft("hero.subtitle", '<img src=x onerror="alert(1)">').status_code, 400)
        self.assertEqual(self.draft("hero.subtitle", "Oi</p><script>").status_code, 400)
        self.assertEqual(self.draft("nao.existe", "Oi").status_code, 404)
        ok = self.draft("hero.subtitle", "Linha\u0000 com\ncontrole")
        self.assertEqual(ok.json()["data"]["draftText"], "Linha com controle")

    def test_publish_rejects_changed_draft(self):
        self.login(self.admin)
        self.draft("hero.subtitle", "Versão vista")
        self.draft("hero.subtitle", "Versão trocada")
        r = self.client.post(f"{BASE}/hero.subtitle/publish", {"expectedText": "Versão vista"},
                             content_type="application/json", **SAME)
        self.assertEqual(r.status_code, 409)
        self.assertIsNone(ContentBlock.objects.get(key="hero.subtitle").published_text)

    def test_invisible_chars_removed_and_same_draft_not_logged(self):
        self.login(self.admin)
        r = self.draft("hero.subtitle", "Oi\u202e\u200b mundo")
        self.assertEqual(r.json()["data"]["draftText"], "Oi mundo")
        self.draft("hero.subtitle", "Oi mundo")
        self.assertEqual(ContentRevision.objects.filter(block__key="hero.subtitle").count(), 1)

    # --- prévia ----------------------------------------------------------
    def test_preview_only_for_logged_admin(self):
        self.login(self.admin)
        self.draft("hero.subtitle", "Rascunho secreto")
        r = self.client.get(PUBLIC + "?preview=1")
        self.assertEqual(r.json()["data"], {"texts": {"hero.subtitle": "Rascunho secreto"}, "preview": True})
        self.assertIn("no-store", r["Cache-Control"])
        self.client.cookies.clear()
        r = self.client.get(PUBLIC + "?preview=1")
        self.assertEqual(r.json()["data"], {"texts": {}, "preview": False})
        self.login(self.operator)
        self.assertEqual(self.client.get(PUBLIC + "?preview=1").json()["data"]["preview"], False)

    def test_public_etag_revalidation(self):
        r = self.client.get(PUBLIC)
        self.assertEqual(r["Cache-Control"], "public, no-cache")
        r2 = self.client.get(PUBLIC, HTTP_IF_NONE_MATCH=r["ETag"])
        self.assertEqual(r2.status_code, 304)


class StorefrontMarkupTests(TestCase):
    """Cada chave existe uma vez no HTML e o padrão do registro é o texto que está lá."""

    def _html(self):
        root = Path(settings.BASE_DIR)
        for candidate in (root.parent / "frontend" / "index.html", root / "frontend_dist" / "index.html"):
            if candidate.exists():
                return candidate.read_text(encoding="utf-8")
        self.skipTest("index.html não encontrado")

    def test_registry_matches_html(self):
        src = self._html()
        for field in FIELDS:
            if field.kind == "image":
                self.assertEqual(len(re.findall(rf'<img[^>]*\sdata-cms-img="{re.escape(field.key)}"', src)), 1, field.key)
                continue
            matches = re.findall(rf'<(\w+)[^>]*\sdata-cms="{re.escape(field.key)}"[^>]*>(.*?)</\1>', src, flags=re.S)
            self.assertEqual(len(matches), 1, field.key)
            text = html.unescape(re.sub(r"\s+", " ", re.sub(r"<[^>]+>", "", matches[0][1]))).strip()
            self.assertEqual(text, field.default, field.key)
            self.assertLessEqual(len(field.default), field.max_length, field.key)



class AboutPhotoTests(ContentApiTests):
    """Foto da seção Sobre: só fotos que já estão nas peças."""

    def test_only_existing_product_photo_is_accepted(self):
        import uuid
        from apps.catalog.models import Category, Product, ProductImage

        now = timezone.now()
        cat = Category.objects.create(id=uuid.uuid4(), name="Vestidos", slug="vestidos", created_at=now, updated_at=now)
        prod = Product.objects.create(
            id=uuid.uuid4(), name="Vestido", slug="vestido", category=cat, price_pix_cents=1000, section="COLECAO",
            is_active=True, created_at=now, updated_at=now,
        )
        ProductImage.objects.create(product=prod, url="/uploads/product-images/a.jpg", is_primary=True, created_at=now, updated_at=now)
        self.login(self.admin)
        self.assertEqual(self.draft("sobre.photo", "javascript:alert(1)").status_code, 400)
        self.assertEqual(self.draft("sobre.photo", "https://evil.example/x.jpg").status_code, 400)
        self.assertEqual(self.draft("sobre.photo", "/uploads/product-images/a.jpg").status_code, 200)
        self.assertEqual(self.publish("sobre.photo").status_code, 200)
        texts = self.client.get(PUBLIC).json()["data"]["texts"]
        self.assertEqual(texts["sobre.photo"], "/uploads/product-images/a.jpg")
        self.assertEqual(self.draft("sobre.photo", "").status_code, 200)
        self.assertEqual(self.publish("sobre.photo").status_code, 200)
        self.assertNotIn("sobre.photo", self.client.get(PUBLIC).json()["data"]["texts"])
