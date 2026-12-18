"""O site (HTML/JS/CSS) precisa revalidar após cada deploy; imagens mantêm cache."""
from django.test import TestCase

from apps.core.static_headers import add_headers


class StaticHeadersTests(TestCase):
    def test_revalidate_code_files(self):
        for path in ("/x/admin/dashboard.js", "/x/index.html", "/x/css/base.css", "/x/js/modules/a.MJS"):
            h = {"Cache-Control": "max-age=60, public"}
            add_headers(h, path, "/")
            self.assertEqual(h["Cache-Control"], "no-cache", path)

    def test_images_keep_default(self):
        h = {"Cache-Control": "max-age=60, public"}
        add_headers(h, "/x/assets/logo.png", "/assets/logo.png")
        self.assertEqual(h["Cache-Control"], "max-age=60, public")

    def test_served_admin_bundle_is_no_cache(self):
        r = self.client.get("/admin/dashboard.js")
        if r.status_code == 200:  # frontend_dist presente
            self.assertEqual(r["Cache-Control"], "no-cache")
