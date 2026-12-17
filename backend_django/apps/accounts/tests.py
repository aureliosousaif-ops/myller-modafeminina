from django.test import SimpleTestCase, RequestFactory
from apps.accounts.security import hash_password, verify_password, validate_password_strength, create_admin_session_token, verify_admin_session_token
from apps.core.security import is_trusted_origin


class DummyAdmin:
    id = '11111111-1111-1111-1111-111111111111'
    email = 'admin@myller.com'
    role = 'ADMIN'
    name = 'Admin'


class SecurityTests(SimpleTestCase):
    def test_password_hash_and_verify(self):
        h = hash_password('Senha12345678')
        self.assertTrue(verify_password('Senha12345678', h))
        self.assertFalse(verify_password('wrong', h))

    def test_legacy_scrypt_format_verification(self):
        # known format parser should not crash; invalid hash returns False
        self.assertFalse(verify_password('x', 'scrypt$16384$8$1$bad$bad'))

    def test_password_strength(self):
        self.assertIsNotNone(validate_password_strength('short'))
        self.assertIsNone(validate_password_strength('Senha12345678'))

    def test_session_token_roundtrip(self):
        token = create_admin_session_token(DummyAdmin())
        payload = verify_admin_session_token(token)
        self.assertIsNotNone(payload)
        self.assertEqual(payload['sub'], DummyAdmin.id)
        self.assertEqual(payload['role'], 'ADMIN')


class OriginTests(SimpleTestCase):
    def test_trusted_same_origin_fetch_site(self):
        rf = RequestFactory()
        req = rf.post('/api/v1/admin/auth/login', HTTP_SEC_FETCH_SITE='same-origin')
        self.assertTrue(is_trusted_origin(req))

    def test_reject_cross_site(self):
        rf = RequestFactory()
        req = rf.post('/api/v1/admin/auth/login', HTTP_SEC_FETCH_SITE='cross-site')
        self.assertFalse(is_trusted_origin(req))

    def test_reject_missing_origin(self):
        rf = RequestFactory()
        req = rf.post('/api/v1/admin/auth/login')
        self.assertFalse(is_trusted_origin(req))
