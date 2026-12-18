"""Blob da Cube: testes sem rede (urlopen simulado). Nenhuma chave real é usada."""
import io
import json
import urllib.error
from unittest import mock

from django.test import SimpleTestCase, override_settings

from apps.core import storage
from apps.core.storage import CubeBlobError, CubeBlobProductImageStorage

FAKE_KEY = "test-only-not-a-real-key"
OBJ_ID = "01MA3ABCDEFGHJKMNPQRSTVWXY"
PUBLIC = f"https://cdn.cubehost.dev/{OBJ_ID}/foto.jpg"
UPLOAD_URL = "https://upload.example.test/signed?sig=abc"


class _Resp:
    def __init__(self, status=200, payload=None):
        self.status = status
        self._raw = json.dumps(payload).encode() if payload is not None else b""

    def read(self):
        return self._raw

    def __enter__(self):
        return self

    def __exit__(self, *a):
        return False


def _http_error(code, payload):
    return urllib.error.HTTPError("https://x", code, "err", {}, io.BytesIO(json.dumps(payload).encode()))


@override_settings(PRODUCT_IMAGE_STORAGE_BACKEND="cube_blob", CUBE_BLOB_API_KEY=FAKE_KEY,
                   CUBE_BLOB_API_BASE_URL="https://app.cubehosting.com.br/api", CUBE_BLOB_PREFIX="myller/product-images")
class CubeBlobStorageTests(SimpleTestCase):
    def _flow(self, calls, complete_payload=None):
        def fake(req, timeout=None):
            calls.append(req)
            url = req.full_url
            if req.get_method() == "POST" and url.endswith("/blob/objects"):
                return _Resp(201, {"object": {"id": OBJ_ID, "status": "pending", "publicUrl": None},
                                   "upload": {"type": "single", "url": UPLOAD_URL, "method": "PUT",
                                              "headers": {"content-type": "image/jpeg"}}})
            if url == UPLOAD_URL:
                return _Resp(200)
            if url.endswith("/complete"):
                return _Resp(200, complete_payload or {"object": {"id": OBJ_ID, "status": "ready", "publicUrl": PUBLIC}})
            if req.get_method() == "DELETE":
                return _Resp(204)
            raise AssertionError(url)
        return fake

    def test_factory_picks_blob(self):
        self.assertIsInstance(storage.get_product_image_storage(), CubeBlobProductImageStorage)

    def test_save_three_steps_public_and_key_only_on_api(self):
        calls = []
        with mock.patch("urllib.request.urlopen", side_effect=self._flow(calls)):
            stored = CubeBlobProductImageStorage().save(content=b"\xff\xd8jpeg", content_type="image/jpeg", filename="a.jpg")
        self.assertEqual(stored.url, PUBLIC)
        self.assertEqual(stored.storage_key, OBJ_ID)
        self.assertIsNone(stored.local_path)
        create, put, complete = calls
        body = json.loads(create.data)
        self.assertEqual(body["visibility"], "public")
        self.assertEqual(body["sizeBytes"], 6)
        self.assertEqual(body["contentType"], "image/jpeg")
        self.assertTrue(body["path"].startswith("myller/product-images/") and body["path"].endswith(".jpg"))
        self.assertFalse(body["shouldOverwrite"])
        self.assertEqual(create.get_header("Authorization"), f"Bearer {FAKE_KEY}")
        # O link assinado nunca recebe a chave.
        self.assertEqual(put.get_method(), "PUT")
        self.assertIsNone(put.get_header("Authorization"))
        self.assertEqual(put.data, b"\xff\xd8jpeg")
        self.assertTrue(complete.full_url.endswith(f"/blob/objects/{OBJ_ID}/complete"))

    def test_failed_complete_cleans_up_and_hides_key(self):
        calls = []
        base = self._flow(calls)

        def fake(req, timeout=None):
            if req.full_url.endswith("/complete"):
                calls.append(req)
                raise _http_error(413, {"code": "blob_quota_exceeded"})
            return base(req, timeout)
        with mock.patch("urllib.request.urlopen", side_effect=fake):
            with self.assertRaises(CubeBlobError) as ctx:
                CubeBlobProductImageStorage().save(content=b"x", content_type="image/png", filename="a.png")
        self.assertIn("413", str(ctx.exception))
        self.assertNotIn(FAKE_KEY, str(ctx.exception))
        self.assertEqual(calls[-1].get_method(), "DELETE")

    def test_rejects_non_cdn_public_url(self):
        calls = []
        bad = {"object": {"id": OBJ_ID, "status": "ready", "publicUrl": "https://evil.test/x.jpg"}}
        with mock.patch("urllib.request.urlopen", side_effect=self._flow(calls, bad)):
            with self.assertRaises(CubeBlobError):
                CubeBlobProductImageStorage().save(content=b"x", content_type="image/png", filename="a.png")
        self.assertEqual(calls[-1].get_method(), "DELETE")

    def test_missing_key_fails_without_network(self):
        with override_settings(CUBE_BLOB_API_KEY=""), mock.patch("urllib.request.urlopen") as m:
            with self.assertRaises(CubeBlobError):
                CubeBlobProductImageStorage().save(content=b"x", content_type="image/png", filename="a.png")
        m.assert_not_called()

    def test_delete_by_public_url_finds_id_by_name(self):
        calls = []
        listing = {"objects": [
            {"id": "01OTHEROTHEROTHEROTHEROTHE", "path": "myller/product-images/outro.jpg", "publicUrl": "https://cdn.cubehost.dev/zzz/outro.jpg"},
            {"id": OBJ_ID, "path": "myller/product-images/foto.jpg", "publicUrl": PUBLIC},
        ], "nextCursor": None}

        def fake(req, timeout=None):
            calls.append(req)
            if req.get_method() == "GET":
                return _Resp(200, listing)
            return _Resp(204)
        with mock.patch("urllib.request.urlopen", side_effect=fake):
            CubeBlobProductImageStorage().delete(local_path=None, url=PUBLIC)
        get, delete = calls
        self.assertIn("search=foto.jpg", get.full_url)
        self.assertIn("prefix=myller%2Fproduct-images%2F", get.full_url)
        self.assertEqual(delete.get_method(), "DELETE")
        self.assertTrue(delete.full_url.endswith(f"/blob/objects/{OBJ_ID}"))

    def test_delete_with_known_id_skips_search(self):
        calls = []
        with mock.patch("urllib.request.urlopen", side_effect=self._flow(calls)):
            CubeBlobProductImageStorage().delete(storage_key=OBJ_ID, local_path=None, url=PUBLIC)
        self.assertEqual([c.get_method() for c in calls], ["DELETE"])

    def test_delete_not_found_does_nothing(self):
        calls = []

        def fake(req, timeout=None):
            calls.append(req)
            return _Resp(200, {"objects": [], "nextCursor": None})
        with mock.patch("urllib.request.urlopen", side_effect=fake):
            CubeBlobProductImageStorage().delete(local_path=None, url=PUBLIC)
        self.assertEqual([c.get_method() for c in calls], ["GET"])

    def test_delete_old_local_photo_does_not_call_blob(self):
        with mock.patch("urllib.request.urlopen") as m, \
                mock.patch.object(storage.LocalProductImageStorage, "delete") as local_delete:
            CubeBlobProductImageStorage().delete(local_path=None, url="/uploads/product-images/abc.jpg")
            CubeBlobProductImageStorage().delete(local_path=None, url="https://outro.site/foto.jpg")
        m.assert_not_called()
        local_delete.assert_called_once()


@override_settings(PRODUCT_IMAGE_STORAGE_BACKEND="local")
class DefaultBackendTests(SimpleTestCase):
    def test_local_stays_default_without_key(self):
        self.assertIsInstance(storage.get_product_image_storage(), storage.LocalProductImageStorage)


def _http_error_h(code, payload, headers=None):
    return urllib.error.HTTPError("https://x", code, "err", headers or {}, io.BytesIO(json.dumps(payload).encode()))


@override_settings(PRODUCT_IMAGE_STORAGE_BACKEND="cube_blob", CUBE_BLOB_API_KEY=FAKE_KEY,
                   CUBE_BLOB_API_BASE_URL="https://app.cubehosting.com.br/api", CUBE_BLOB_PREFIX="myller/product-images")
class CubeBlobErrorsAndRecoveryTests(SimpleTestCase):
    _flow = CubeBlobStorageTests._flow

    """403 de permissão, falhas passageiras, nome estável e reaproveitamento sem duplicar."""

    def setUp(self):
        patcher = mock.patch.object(storage, "_sleep")
        self.sleep = patcher.start()
        self.addCleanup(patcher.stop)

    def test_insufficient_scope_reports_required_permission_without_key(self):
        err = _http_error_h(403, {"code": "insufficient_scope", "message": "A chave não tem permissão", "requiredScope": "blob:write"})
        with mock.patch("urllib.request.urlopen", side_effect=err) as m:
            with self.assertRaises(CubeBlobError) as ctx:
                CubeBlobProductImageStorage().save(content=b"x", content_type="image/jpeg", filename="a.jpg")
        e = ctx.exception
        self.assertEqual((e.status, e.code, e.required_scope), (403, "insufficient_scope", "blob:write"))
        self.assertIn("blob:write", str(e))
        self.assertNotIn(FAKE_KEY, str(e))
        self.assertEqual(m.call_count, 1)  # erro de permissão não é repetido

    def test_invalid_key_is_not_retried(self):
        with mock.patch("urllib.request.urlopen", side_effect=_http_error_h(401, {"code": "invalid_api_key"})) as m:
            with self.assertRaises(CubeBlobError) as ctx:
                CubeBlobProductImageStorage().save(content=b"x", content_type="image/jpeg", filename="a.jpg")
        self.assertEqual(ctx.exception.code, "invalid_api_key")
        self.assertEqual(m.call_count, 1)

    def test_recovers_after_temporary_unavailability(self):
        calls = []
        flow = self._flow(calls)
        state = {"first": True}

        def fake(req, timeout=None):
            if state["first"]:
                state["first"] = False
                calls.append(req)
                raise _http_error_h(503, {"code": "blob_unavailable"}, {"Retry-After": "2"})
            return flow(req, timeout)

        with mock.patch("urllib.request.urlopen", side_effect=fake):
            stored = CubeBlobProductImageStorage().save(content=b"img", content_type="image/jpeg", filename="a.jpg")
        self.assertEqual(stored.url, PUBLIC)
        self.sleep.assert_called_once_with(2.0)

    def test_network_failure_on_create_is_not_blindly_retried(self):
        with mock.patch("urllib.request.urlopen", side_effect=OSError("conexão recusada")) as m:
            with self.assertRaises(CubeBlobError) as ctx:
                CubeBlobProductImageStorage().save(content=b"x", content_type="image/jpeg", filename="a.jpg")
        self.assertEqual(ctx.exception.code, "network")
        self.assertEqual(m.call_count, 1)

    def test_network_failure_on_upload_retries_once(self):
        calls = []
        flow = self._flow(calls)
        state = {"failed": False}

        def fake(req, timeout=None):
            if req.full_url == UPLOAD_URL and not state["failed"]:
                state["failed"] = True
                raise OSError("queda")
            return flow(req, timeout)

        with mock.patch("urllib.request.urlopen", side_effect=fake):
            stored = CubeBlobProductImageStorage().save(content=b"img", content_type="image/jpeg", filename="a.jpg")
        self.assertEqual(stored.url, PUBLIC)

    def test_stable_name_and_reuse_of_existing_object(self):
        calls = []
        with mock.patch("urllib.request.urlopen", side_effect=self._flow(calls)):
            CubeBlobProductImageStorage().save(content=b"img", content_type="image/jpeg", filename="a.jpg", stable_name="abcd1234-ff00")
        self.assertEqual(json.loads(calls[0].data)["path"], "myller/product-images/abcd1234-ff00.jpg")
        existing = f"https://cdn.cubehost.dev/{OBJ_ID}/abcd1234-ff00.jpg"

        def fake(req, timeout=None):
            if req.get_method() == "POST":
                raise _http_error_h(409, {"code": "object_exists"})
            if req.get_method() == "GET":
                return _Resp(200, {"objects": [{"id": OBJ_ID, "path": "myller/product-images/abcd1234-ff00.jpg", "publicUrl": existing}]})
            raise AssertionError(req.full_url)

        with mock.patch("urllib.request.urlopen", side_effect=fake) as m:
            stored = CubeBlobProductImageStorage().save(content=b"img", content_type="image/jpeg", filename="a.jpg", stable_name="abcd1234-ff00")
        self.assertEqual((stored.url, stored.storage_key), (existing, OBJ_ID))
        self.assertFalse(any(c.args[0].get_method() == "DELETE" for c in m.call_args_list))  # nada apagado


class LocalStableNameTests(SimpleTestCase):
    def test_local_storage_keeps_working_with_stable_name(self):
        import tempfile

        with tempfile.TemporaryDirectory() as tmp, override_settings(PRODUCT_IMAGE_LOCAL_DIR=tmp):
            stored = storage.LocalProductImageStorage().save(content=b"img", content_type="image/png", filename="a.png", stable_name="p1-hash")
            self.assertTrue(stored.url.endswith("/p1-hash.png"))
            with open(stored.local_path, "rb") as fh:
                self.assertEqual(fh.read(), b"img")
            storage.LocalProductImageStorage().delete(local_path=stored.local_path)  # exclusão controlada do arquivo de teste
            import os

            self.assertFalse(os.path.exists(stored.local_path))


from django.test import TestCase  # noqa: E402


@override_settings(SECURE_SSL_REDIRECT=False)
class ImageUploadViewTests(TestCase):
    """Envio pelo painel: foto repetida, erro de permissão da chave e Blob fora do ar (sem perder nada)."""

    def setUp(self):
        import tempfile

        from django.conf import settings as dj
        from django.core.management import call_command
        from django.test import Client
        from django.utils import timezone

        from apps.accounts.models import AdminUser
        from apps.accounts.security import create_admin_session_token, hash_password
        from apps.catalog.models import Product

        call_command("seed_catalog", "--stock", "1")
        self.product = Product.objects.get(external_key="vestido-lua")
        now = timezone.now()
        admin = AdminUser.objects.create(email="foto@f.com", name="Foto", role="ADMIN", password_hash=hash_password("x" * 12), is_active=True, created_at=now, updated_at=now)
        self.client = Client(HTTP_HOST="localhost")
        self.client.cookies[dj.ADMIN_SESSION_COOKIE] = create_admin_session_token(admin)
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)

    def upload(self, body=b"\x89PNG-foto"):
        return self.client.post(f"/api/v1/admin/products/{self.product.id}/images/upload", data=body, content_type="image/png", HTTP_SEC_FETCH_SITE="same-origin")

    def test_same_photo_is_not_duplicated_locally(self):
        before = self.product.images.count()
        with override_settings(PRODUCT_IMAGE_STORAGE_BACKEND="local", PRODUCT_IMAGE_LOCAL_DIR=self.tmp.name):
            first = self.upload()
            self.assertEqual(first.status_code, 201, first.content)
            second = self.upload()
        self.assertEqual(second.status_code, 409)
        self.assertEqual(second.json()["error"]["code"], "DUPLICATE_IMAGE")
        self.assertEqual(self.product.images.count(), before + 1)

    def test_blob_errors_keep_existing_images_and_hide_key(self):
        from apps.catalog.models import ProductImage

        before = ProductImage.objects.filter(product=self.product).count()
        cases = [
            (_http_error_h(403, {"code": "insufficient_scope", "requiredScope": "blob:write"}), 503, "blob:write"),
            (_http_error_h(401, {"code": "invalid_api_key"}), 503, "inválida"),
            (OSError("sem rede"), 503, "indisponível"),
        ]
        with override_settings(PRODUCT_IMAGE_STORAGE_BACKEND="cube_blob", CUBE_BLOB_API_KEY=FAKE_KEY), mock.patch.object(storage, "_sleep"):
            for err, status, text in cases:
                with mock.patch("urllib.request.urlopen", side_effect=err):
                    res = self.upload()
                self.assertEqual(res.status_code, status, res.content)
                self.assertIn(text, res.json()["error"]["message"])
                self.assertNotIn(FAKE_KEY, res.content.decode())
        self.assertEqual(ProductImage.objects.filter(product=self.product).count(), before)


@override_settings(PRODUCT_IMAGE_STORAGE_BACKEND="cube_blob", CUBE_BLOB_API_KEY=FAKE_KEY,
                   CUBE_BLOB_API_BASE_URL="https://app.cubehosting.com.br/api", CUBE_BLOB_PREFIX="myller/product-images")
class BlobCheckCommandTests(SimpleTestCase):
    def test_read_only_by_default_and_write_test_deletes_only_its_file(self):
        from django.core.management import call_command

        out = io.StringIO()
        with mock.patch("urllib.request.urlopen", return_value=_Resp(200, {"objects": []})) as m:
            call_command("blob_check", stdout=out)
        self.assertEqual([c.args[0].get_method() for c in m.call_args_list], ["GET"])
        self.assertNotIn(FAKE_KEY, out.getvalue())

        calls = []
        flow = CubeBlobStorageTests._flow(None, calls)

        def fake(req, timeout=None):
            if req.get_method() in ("GET", "HEAD"):
                calls.append(req)
                return _Resp(200, {"objects": []})
            return flow(req, timeout)

        out = io.StringIO()
        with mock.patch("urllib.request.urlopen", side_effect=fake):
            call_command("blob_check", "--write-test", stdout=out)
        created = json.loads(next(c for c in calls if c.get_method() == "POST" and c.full_url.endswith("/blob/objects")).data)
        self.assertTrue(created["path"].startswith("myller/product-images/_verificacao/teste-"))
        deletes = [c.full_url for c in calls if c.get_method() == "DELETE"]
        self.assertEqual(deletes, [f"https://app.cubehosting.com.br/api/blob/objects/{OBJ_ID}"])
        self.assertIn("Arquivo de teste apagado", out.getvalue())
