"""Proteções de produção em config/settings.py (achado A1 da auditoria do f01913d).

Cada caso importa as settings num processo separado, com ambiente controlado,
porque settings.py só é avaliado uma vez por processo.
"""
import json
import os
import secrets
import subprocess
import sys
from pathlib import Path

from django.test import SimpleTestCase

BASE_DIR = Path(__file__).resolve().parents[2]
PROBE = (
    "import json, django, os;"
    "os.environ['DJANGO_SETTINGS_MODULE']='config.settings';"
    "django.setup();"
    "from django.conf import settings as s;"
    "d=s.DATABASES['default'];"
    "print(json.dumps({'engine': d['ENGINE'], 'host': d.get('HOST'), 'user': d.get('USER'),"
    " 'password_ok': d.get('PASSWORD') == os.environ.get('EXPECTED_PASSWORD'),"
    " 'conn_max_age': d.get('CONN_MAX_AGE'), 'health': d.get('CONN_HEALTH_CHECKS'),"
    " 'init': d.get('OPTIONS', {}).get('init_command', '')}))"
)
DB_VARS = ("DATABASE_URL", "DB_ENGINE", "DB_HOST", "DB_NAME", "DB_USER", "DB_PASSWORD", "DB_PORT")


def run_settings(extra_env: dict, production: bool = True):
    env = {k: v for k, v in os.environ.items() if k not in DB_VARS and k not in ("APP_ENV", "DJANGO_ENV", "MYLLER_ENV")}
    if production:
        env.update({
            "APP_ENV": "production",
            "DJANGO_SECRET_KEY": secrets.token_hex(32),
            "ADMIN_SESSION_SECRET": secrets.token_hex(32),
            "CUSTOMER_SESSION_SECRET": secrets.token_hex(32),
            "ALLOWED_HOSTS": "loja.example",
            "CORS_ALLOWED_ORIGINS": "https://loja.example",
            "CSRF_TRUSTED_ORIGINS": "https://loja.example",
        })
    env.update(extra_env)
    return subprocess.run([sys.executable, "-c", PROBE], cwd=BASE_DIR, env=env, capture_output=True, text=True, timeout=120)


class ProductionDatabaseSettingsTests(SimpleTestCase):
    def test_production_without_database_refuses_to_start(self):
        result = run_settings({})
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("Banco não configurado em produção", result.stderr)
        self.assertNotIn("sqlite3", result.stdout)

    def test_production_with_incomplete_discrete_vars_refuses_to_start(self):
        result = run_settings({"DB_ENGINE": "mysql", "DB_NAME": "myller"})
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("incompleta", result.stderr)

    def test_production_mysql_url_decodes_password_and_sets_utc_session(self):
        result = run_settings({
            "DATABASE_URL": "mysql://loja:p%40ss%3Aword@db.example:3306/myller",
            "EXPECTED_PASSWORD": "p@ss:word",
        })
        self.assertEqual(result.returncode, 0, result.stderr)
        cfg = json.loads(result.stdout.strip().splitlines()[-1])
        self.assertEqual(cfg["engine"], "django.db.backends.mysql")
        self.assertEqual((cfg["host"], cfg["user"]), ("db.example", "loja"))
        self.assertTrue(cfg["password_ok"])
        self.assertEqual((cfg["conn_max_age"], cfg["health"]), (60, True))
        self.assertIn("time_zone='+00:00'", cfg["init"])
        self.assertIn("STRICT_TRANS_TABLES", cfg["init"])

    def test_development_without_database_still_uses_sqlite(self):
        result = run_settings({}, production=False)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(json.loads(result.stdout.strip().splitlines()[-1])["engine"], "django.db.backends.sqlite3")
