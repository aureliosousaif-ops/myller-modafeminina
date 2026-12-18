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
