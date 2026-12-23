"""Galeria de vídeos: leitura dos links, cadastro no painel e leitura pública."""
import json
from io import StringIO
from unittest import mock

from django.conf import settings
from django.core.management import call_command
from django.test import Client, SimpleTestCase, TestCase, override_settings
from django.utils import timezone

from apps.accounts.models import AdminUser
from apps.accounts.security import create_admin_session_token
from apps.catalog.models import Product, ProductImage

from . import gallery_links
from .gallery_links import LinkError, parse_link
from .models import GalleryVideo

SAME = {"HTTP_SEC_FETCH_SITE": "same-origin"}
# Endereços de exemplo: números e códigos inventados só para os testes.
TIKTOK = "https://www.tiktok.com/@loja.teste/video/7000000000000000001"
OTHER = "https://www.tiktok.com/@loja.teste/video/7000000000000000002"
REEL = "https://www.instagram.com/reel/CodigoTeste1/"


class ParseLinkTests(SimpleTestCase):
    def test_tiktok_formats(self):
        for link in (TIKTOK, TIKTOK + "?is_from_webapp=1&sender_device=pc", "tiktok.com/@loja.teste/video/7000000000000000001/",
                     "Olha esse vestido! " + TIKTOK + " #moda"):
            self.assertEqual(parse_link(link), ("TIKTOK", "7000000000000000001", TIKTOK), link)
        self.assertEqual(parse_link("https://m.tiktok.com/v/7000000000000000001.html")[1], "7000000000000000001")

    def test_instagram_is_refused_with_the_reason(self):
        with mock.patch.object(gallery_links, "_next_address", side_effect=AssertionError("não pode acessar a internet")):
            for link in (REEL, REEL + "?igsh=abc", "https://instagram.com/p/CodigoTeste1", "https://www.instagram.com/share/reel/BAabc/"):
                with self.assertRaisesMessage(LinkError, gallery_links.INSTAGRAM_HELP):
                    parse_link(link)

    def test_refuses_anything_else_without_network(self):
        with mock.patch.object(gallery_links, "_next_address", side_effect=AssertionError("não pode acessar a internet")):
            for link in ("", "vestido", "https://youtube.com/watch?v=1", "https://tiktok.com.golpe.com/@a/video/7000000000000000001",
                         "https://golpe.com/?u=" + TIKTOK, "https://user:x@www.tiktok.com/@a/video/7000000000000000001", "http://127.0.0.1/t/abc",
                         "https://www.tiktok.com:8443/@a/video/7000000000000000001", "https://www.tiktok.com/@loja.teste", "https://www.tiktok.com/@loja.teste/photo/7000000000000000001", "javascript:alert(1)"):
                with self.assertRaises(LinkError, msg=link):
                    parse_link(link)

    def test_short_links_follow_only_the_platforms(self):
        with mock.patch.object(gallery_links, "_next_address", return_value=TIKTOK + "?_r=1") as step:
            self.assertEqual(parse_link("https://vm.tiktok.com/ZMabc/")[1], "7000000000000000001")
            step.assert_called_once_with("https://vm.tiktok.com/ZMabc/")
        for target in (REEL, "http://169.254.169.254/latest", "https://golpe.com/", None, "https://vm.tiktok.com/ZMabc/"):
            with mock.patch.object(gallery_links, "_next_address", return_value=target) as step, self.assertRaises(LinkError):
                parse_link("https://vm.tiktok.com/ZMabc/")
            self.assertLessEqual(step.call_count, gallery_links.MAX_HOPS)
        with mock.patch.object(gallery_links, "_next_address", side_effect=TimeoutError), self.assertRaises(LinkError):
            parse_link("https://vm.tiktok.com/ZMabc/")


@override_settings(SECURE_SSL_REDIRECT=False)
class GalleryApiTests(TestCase):
    URL = "/api/v1/admin/cms/gallery"

    def setUp(self):
        call_command("seed_catalog", "--stock", "1", stdout=StringIO())
        self.product = Product.objects.get(external_key="vestido-lua")
        self.admin = self._client("ADMIN")

    def _client(self, role=None):
        client = Client(HTTP_HOST="localhost")
        if role:
            now = timezone.now()
            user = AdminUser.objects.create(name=role, email=f"{role}@test.com".lower(), password_hash="x", role=role, is_active=True, created_at=now, updated_at=now)
            client.cookies[settings.ADMIN_SESSION_COOKIE] = create_admin_session_token(user)
        return client

    def _send(self, method, path="", body=None, client=None, **headers):
        return getattr(client or self.admin, method)(self.URL + path, data=json.dumps(body or {}), content_type="application/json", **(headers or SAME))

    def _add(self, url=TIKTOK, title="Vestido Lua", **extra):
        res = self._send("post", body={"url": url, "title": title, **extra})
        self.assertEqual(res.status_code, 201, res.content)
        return res.json()["data"]["video"]

    def _public(self):
        return self._client().get("/api/v1/public/gallery").json()["data"]["items"]

    def test_video_appears_to_every_visitor(self):
        self.assertEqual(self._public(), [])
        now = timezone.now()
        ProductImage.objects.filter(product=self.product).delete()
        ProductImage.objects.create(product=self.product, url="/uploads/b.jpg", position=0, is_primary=False, created_at=now, updated_at=now)
        ProductImage.objects.create(product=self.product, url="/uploads/a.jpg", position=1, is_primary=True, created_at=now, updated_at=now)
        self._add(description="  Caimento   leve ", productId=str(self.product.id))
        item = self._public()[0]
        self.assertEqual((item["platform"], item["externalId"], item["title"], item["description"]), ("TIKTOK", "7000000000000000001", "Vestido Lua", "Caimento leve"))
        self.assertEqual((item["product"]["externalKey"], item["product"]["imageUrl"]), ("vestido-lua", "/uploads/a.jpg"))
        self.assertNotIn("isActive", item)

    def test_hidden_video_and_inactive_product_stay_private(self):
        video = self._add(productId=str(self.product.id))
        Product.objects.filter(id=self.product.id).update(is_active=False)
        self.assertIsNone(self._public()[0]["product"])
        self.assertEqual(self._send("patch", f"/{video['id']}", {"isActive": False}).status_code, 200)
        self.assertEqual(self._public(), [])

    def test_edit_order_and_remove(self):
        first, second = self._add(), self._add(OTHER, "Vestido Sol")
        self.assertEqual([v["title"] for v in self._public()], ["Vestido Sol", "Vestido Lua"])  # o mais novo primeiro
        self.assertEqual(self._send("post", "/order", {"ids": [first["id"], second["id"]]}).status_code, 200)
        self.assertEqual([v["title"] for v in self._public()], ["Vestido Lua", "Vestido Sol"])
        self.assertEqual(self._send("post", "/order", {"ids": [first["id"]]}).status_code, 409)
        res = self._send("patch", f"/{first['id']}", {"title": "Vestido Lua Azul", "url": TIKTOK, "productId": None})
        self.assertEqual((res.status_code, res.json()["data"]["video"]["title"]), (200, "Vestido Lua Azul"))
        self.assertEqual(self._send("patch", f"/{first['id']}", {"url": OTHER}).status_code, 400)  # já existe
        self.assertEqual(self._send("delete", f"/{second['id']}").status_code, 200)
        self.assertEqual([v["title"] for v in self._public()], ["Vestido Lua Azul"])
        self.assertEqual(self._send("delete", f"/{second['id']}").status_code, 404)
        self.assertEqual(self._send("patch", "/nao-e-uuid", {}).status_code, 404)

    def test_old_instagram_video_stays_out_until_the_link_is_replaced(self):
        now = timezone.now()
        old = GalleryVideo.objects.create(platform="INSTAGRAM", external_id="CodigoTeste1", url=REEL, title="Vestido Mar", is_active=True, position=0, created_at=now, updated_at=now)
        self.assertEqual(self._public(), [])
        self.assertEqual(self._send("patch", f"/{old.id}", {"url": REEL, "title": "Vestido Mar", "isActive": True}).status_code, 400)
        self.assertEqual(self._send("patch", f"/{old.id}", {"url": REEL, "title": "Vestido Mar Azul", "isActive": False}).status_code, 200)
        self.assertEqual(self._send("patch", f"/{old.id}", {"url": TIKTOK, "title": "Vestido Mar Azul", "isActive": True}).status_code, 200)
        self.assertEqual([(v["platform"], v["title"]) for v in self._public()], [("TIKTOK", "Vestido Mar Azul")])

    def test_invalid_data_is_refused_with_a_clear_message(self):
        self._add()
        for body in ({"url": TIKTOK, "title": "Repetido"}, {"url": OTHER, "title": " "}, {"url": OTHER, "title": "<b>oi</b>"}, {"url": OTHER, "title": "x" * 121},
                     {"url": "https://youtube.com/1", "title": "a"}, {"url": OTHER, "title": "a", "productId": "nada"}, {"url": OTHER, "title": "a", "isActive": "sim"},
                     {"url": REEL, "title": "a"}):
            res = self._send("post", body=body)
            self.assertEqual(res.status_code, 400, body)
            self.assertTrue(res.json()["error"]["message"])
        self.assertEqual(GalleryVideo.objects.count(), 1)

    def test_only_the_owner_changes_the_gallery(self):
        body = {"url": TIKTOK, "title": "a"}
        self.assertEqual(self._send("post", body=body, client=self._client()).status_code, 401)
        manager, operator = self._client("MANAGER"), self._client("OPERATOR")
        self.assertEqual(manager.get(self.URL).json()["data"]["canWrite"], False)
        self.assertEqual(self._send("post", body=body, client=manager).status_code, 403)
        self.assertEqual(operator.get(self.URL).status_code, 403)
        self.assertEqual(self._send("post", body=body, HTTP_SEC_FETCH_SITE="cross-site").status_code, 403)
        self.assertFalse(GalleryVideo.objects.exists())

    def test_public_answer_is_revalidated(self):
        client = self._client()
        etag = client.get("/api/v1/public/gallery")["ETag"]
        self.assertEqual(client.get("/api/v1/public/gallery", HTTP_IF_NONE_MATCH=etag).status_code, 304)
        self._add()
        self.assertEqual(client.get("/api/v1/public/gallery", HTTP_IF_NONE_MATCH=etag).status_code, 200)
