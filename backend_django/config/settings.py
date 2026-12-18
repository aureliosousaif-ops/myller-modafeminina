from pathlib import Path
import os
from urllib.parse import urlparse, parse_qs, unquote

# PyMySQL as pure-Python MySQL driver (works well on Linux hosts without mysqlclient build deps).
# If mysqlclient is installed instead, Django can use it via the same MySQL backend.
try:
    import pymysql  # type: ignore

    pymysql.install_as_MySQLdb()
except Exception:
    pass

BASE_DIR = Path(__file__).resolve().parent.parent

# Load local .env for dev only if present (never required; no secrets committed).
try:
    from dotenv import load_dotenv  # type: ignore

    load_dotenv(BASE_DIR / ".env")
except Exception:
    pass

def env(name: str, default: str = "") -> str:
    value = os.environ.get(name)
    return value if value is not None and value != "" else default

def env_bool(name: str, default: bool = False) -> bool:
    value = os.environ.get(name)
    if value is None:
        return default
    return value.strip().lower() in {"1", "true", "yes", "on"}

def env_list(name: str, default: list[str] | None = None) -> list[str]:
    raw = os.environ.get(name)
    if not raw:
        return default or []
    return [item.strip() for item in raw.split(",") if item.strip()]

APP_ENV = env("APP_ENV", env("DJANGO_ENV", env("MYLLER_ENV", "development"))).strip().lower()
IS_PRODUCTION = APP_ENV in {"production", "prod"}
DEBUG = env_bool("DEBUG", env_bool("DJANGO_DEBUG", False))
if IS_PRODUCTION and DEBUG:
    raise RuntimeError("DEBUG must be False in production (APP_ENV=production).")

SECRET_KEY = env("DJANGO_SECRET_KEY") or env("ADMIN_SESSION_SECRET") or ("dev-insecure-change-me" if not IS_PRODUCTION else "")
if IS_PRODUCTION:
    insecure = {"", "dev-insecure-change-me", "changeme", "change-me", "secret", "django-insecure"}
    if SECRET_KEY.strip() in insecure or len(SECRET_KEY.strip()) < 32:
        raise RuntimeError("DJANGO_SECRET_KEY/SECRET_KEY must be configured with a strong value in production.")
    admin_secret = env("ADMIN_SESSION_SECRET")
    customer_secret = env("CUSTOMER_SESSION_SECRET")
    if not admin_secret or len(admin_secret.strip()) < 32:
        raise RuntimeError("ADMIN_SESSION_SECRET must be configured with a strong value in production.")
    if not customer_secret or len(customer_secret.strip()) < 32:
        raise RuntimeError("CUSTOMER_SESSION_SECRET must be configured with a strong value in production.")

ALLOWED_HOSTS = env_list("ALLOWED_HOSTS", ["localhost", "127.0.0.1", ".vercel.app"] if not IS_PRODUCTION else [])
if IS_PRODUCTION and not ALLOWED_HOSTS:
    raise RuntimeError("ALLOWED_HOSTS must be configured in production.")

INSTALLED_APPS = [
    "django.contrib.staticfiles",
    "corsheaders",
    "rest_framework",
    "apps.core",
    "apps.accounts",
    "apps.catalog",
    "apps.inventory",
    "apps.customers",
    "apps.orders",
    "apps.payments",
    "apps.shipping",
    "apps.cms",
    "apps.dashboard",
]

MIDDLEWARE = [
    "django.middleware.security.SecurityMiddleware",
    # Confere a sessão administrativa antes de o WhiteNoise entregar /admin/.
    "apps.accounts.middleware.AdminPanelGateMiddleware",
    "whitenoise.middleware.WhiteNoiseMiddleware",
    "corsheaders.middleware.CorsMiddleware",
    "django.middleware.common.CommonMiddleware",
    "apps.core.middleware.JsonErrorMiddleware",
]

ROOT_URLCONF = "config.urls"
WSGI_APPLICATION = "config.wsgi.application"
ASGI_APPLICATION = "config.asgi.application"

# Database: default to sqlite for local tests.
# Production supports MySQL (Cube Hosting) via DATABASE_URL=mysql://... or discrete DB_* vars.
# PostgreSQL DATABASE_URL is also supported for legacy/local compatibility.
DATABASE_URL = env("DATABASE_URL")
DB_ENGINE = env("DB_ENGINE", "").lower()
DB_NAME = env("DB_NAME")
DB_USER = env("DB_USER")
DB_PASSWORD = env("DB_PASSWORD")
DB_HOST = env("DB_HOST")
DB_PORT = env("DB_PORT")

MYSQL_DEFAULT_INIT_COMMAND = (
    "SET sql_mode='STRICT_TRANS_TABLES,NO_ZERO_IN_DATE,NO_ZERO_DATE,ERROR_FOR_DIVISION_BY_ZERO,NO_ENGINE_SUBSTITUTION', "
    "time_zone='+00:00'"
)


def _mysql_options() -> dict:
    # utf8mb4 obrigatório (acentos/emoji); sessão em UTC (USE_TZ=True grava UTC).
    return {
        "charset": env("DB_CHARSET", "utf8mb4"),
        "init_command": env("DB_INIT_COMMAND", MYSQL_DEFAULT_INIT_COMMAND),
    }


def _db_from_url(url: str):
    u = urlparse(url)
    scheme = (u.scheme or "").lower()
    query = parse_qs(u.query)
    name = (u.path or "").lstrip("/")
    common = {
        "NAME": name,
        # Senhas com caracteres especiais vêm percent-encoded na URL (ex.: %40 = @).
        "USER": unquote(u.username or ""),
        "PASSWORD": unquote(u.password or ""),
        "HOST": u.hostname or "",
        "PORT": str(u.port) if u.port else "",
        "CONN_MAX_AGE": int(env("DB_CONN_MAX_AGE", "60") or "0"),
        "CONN_HEALTH_CHECKS": True,
    }
    if scheme in ("mysql", "mariadb"):
        options = _mysql_options()
        connect_timeout = env("DB_CONNECT_TIMEOUT")
        if connect_timeout:
            options["connect_timeout"] = int(connect_timeout)
        # Optional SSL CA path (do not assume it exists)
        ssl_ca = env("DB_SSL_CA")
        if ssl_ca:
            options["ssl"] = {"ca": ssl_ca}
        common.update({
            "ENGINE": "django.db.backends.mysql",
            "PORT": common["PORT"] or "3306",
            "OPTIONS": options,
        })
        return {"default": common}
    if scheme in ("postgres", "postgresql"):
        options = {}
        sslmode = (query.get("sslmode", [None])[0]) or env("DB_SSLMODE")
        if sslmode:
            options["sslmode"] = sslmode
        if "supabase" in (u.hostname or "") and "sslmode" not in options:
            options["sslmode"] = "require"
        common.update({
            "ENGINE": "django.db.backends.postgresql",
            "PORT": common["PORT"] or "5432",
            "OPTIONS": options,
        })
        return {"default": common}
    return None

db_cfg = _db_from_url(DATABASE_URL) if DATABASE_URL else None
if not db_cfg and (DB_ENGINE in ("mysql", "mariadb") or (DB_HOST and DB_NAME and DB_USER)):
    # Discrete vars (useful when Cube panel provides separate fields)
    engine = "django.db.backends.mysql" if DB_ENGINE in ("mysql", "mariadb", "") else DB_ENGINE
    options = _mysql_options()
    connect_timeout = env("DB_CONNECT_TIMEOUT")
    if connect_timeout:
        options["connect_timeout"] = int(connect_timeout)
    ssl_ca = env("DB_SSL_CA")
    if ssl_ca:
        options["ssl"] = {"ca": ssl_ca}
    db_cfg = {
        "default": {
            "ENGINE": engine,
            "NAME": DB_NAME,
            "USER": DB_USER,
            "PASSWORD": DB_PASSWORD,
            "HOST": DB_HOST,
            "PORT": DB_PORT or "3306",
            "OPTIONS": options,
            "CONN_MAX_AGE": int(env("DB_CONN_MAX_AGE", "60") or "0"),
            "CONN_HEALTH_CHECKS": True,
        }
    }

if db_cfg:
    DATABASES = db_cfg
    _default_db = DATABASES["default"]
    if IS_PRODUCTION and not (_default_db.get("HOST") and _default_db.get("NAME") and _default_db.get("USER")):
        raise RuntimeError("Configuração de banco incompleta em produção: host, nome do banco e usuário são obrigatórios.")
elif IS_PRODUCTION:
    # Nunca cair no SQLite em produção: pedidos seriam gravados num arquivo efêmero
    # e perdidos no próximo deploy. Falha alto na inicialização.
    raise RuntimeError(
        "Banco não configurado em produção: defina DATABASE_URL (mysql://...) "
        "ou DB_ENGINE=mysql com DB_HOST, DB_NAME, DB_USER e DB_PASSWORD."
    )
else:
    DATABASES = {
        "default": {
            "ENGINE": "django.db.backends.sqlite3",
            "NAME": BASE_DIR / "db.sqlite3",
        }
    }

LANGUAGE_CODE = "pt-br"
TIME_ZONE = "America/Sao_Paulo"
USE_I18N = True
USE_TZ = True

STATIC_URL = "/static/"
STATIC_ROOT = BASE_DIR / "staticfiles"
DEFAULT_AUTO_FIELD = "django.db.models.BigAutoField"

# Frontend published by scripts/publish_frontend.py (allowlisted copy from ../frontend)
FRONTEND_DIST_DIR = BASE_DIR / "frontend_dist"
WHITENOISE_ROOT = str(FRONTEND_DIST_DIR) if FRONTEND_DIST_DIR.exists() else None
WHITENOISE_INDEX_FILE = True
# HTML/JS/CSS sem versão no nome: revalidar sempre (ver apps/core/static_headers.py).
from apps.core.static_headers import add_headers as _whitenoise_add_headers  # noqa: E402

WHITENOISE_ADD_HEADERS_FUNCTION = _whitenoise_add_headers

# CORS / CSRF (frontend + admin same-origin by default)
CORS_ALLOWED_ORIGINS = env_list("CORS_ALLOWED_ORIGINS") or env_list("CORS_ORIGIN", [
    "http://localhost:4173",
    "http://127.0.0.1:4173",
    "http://localhost:5500",
    "http://127.0.0.1:5500",
] if not IS_PRODUCTION else [])
CSRF_TRUSTED_ORIGINS = env_list("CSRF_TRUSTED_ORIGINS", CORS_ALLOWED_ORIGINS)
CORS_ALLOW_CREDENTIALS = True
if IS_PRODUCTION and not CORS_ALLOWED_ORIGINS:
    raise RuntimeError("CORS_ALLOWED_ORIGINS/CSRF_TRUSTED_ORIGINS must be configured in production.")
CORS_ALLOW_HEADERS = ["content-type", "authorization", "x-requested-with", "x-csrftoken"]
CSRF_COOKIE_HTTPONLY = False  # frontend JS may need to read if using cookie-based CSRF; API also supports header token
CSRF_COOKIE_SAMESITE = env("CSRF_COOKIE_SAMESITE", "Lax")
CSRF_COOKIE_SECURE = env_bool("CSRF_COOKIE_SECURE", not DEBUG)
SESSION_COOKIE_SECURE = env_bool("SESSION_COOKIE_SECURE", not DEBUG)
SESSION_COOKIE_HTTPONLY = True
SESSION_COOKIE_SAMESITE = env("SESSION_COOKIE_SAMESITE", "Lax")
SECURE_PROXY_SSL_HEADER = ("HTTP_X_FORWARDED_PROTO", "https")
USE_X_FORWARDED_HOST = env_bool("USE_X_FORWARDED_HOST", True)
SECURE_SSL_REDIRECT = env_bool("SECURE_SSL_REDIRECT", IS_PRODUCTION)
SECURE_HSTS_SECONDS = int(env("SECURE_HSTS_SECONDS", "31536000" if IS_PRODUCTION else "0") or 0)
SECURE_HSTS_INCLUDE_SUBDOMAINS = env_bool("SECURE_HSTS_INCLUDE_SUBDOMAINS", IS_PRODUCTION)
SECURE_HSTS_PRELOAD = env_bool("SECURE_HSTS_PRELOAD", False)
SECURE_CONTENT_TYPE_NOSNIFF = True
SECURE_REFERRER_POLICY = env("SECURE_REFERRER_POLICY", "same-origin")
X_FRAME_OPTIONS = env("X_FRAME_OPTIONS", "DENY")

REST_FRAMEWORK = {
    "DEFAULT_AUTHENTICATION_CLASSES": [
        "apps.accounts.authentication.AdminSessionAuthentication",
    ],
    "DEFAULT_PERMISSION_CLASSES": [
        "rest_framework.permissions.AllowAny",
    ],
    "DEFAULT_RENDERER_CLASSES": ["rest_framework.renderers.JSONRenderer"],
    "DEFAULT_PARSER_CLASSES": [
        "rest_framework.parsers.JSONParser",
        "rest_framework.parsers.FormParser",
        "rest_framework.parsers.MultiPartParser",
    ],
    "UNAUTHENTICATED_USER": None,
    "EXCEPTION_HANDLER": "apps.core.exceptions.api_exception_handler",
}

# App-specific
ADMIN_SESSION_COOKIE = "myller_admin_session"
CUSTOMER_SESSION_COOKIE = "myller_customer_session"
ADMIN_SESSION_TTL_SECONDS = 8 * 60 * 60
CUSTOMER_SESSION_TTL_SECONDS = int(env("CUSTOMER_SESSION_TTL_SECONDS", str(7 * 24 * 60 * 60)) or (7 * 24 * 60 * 60))
ADMIN_SESSION_SECRET = env("ADMIN_SESSION_SECRET") or (SECRET_KEY if not IS_PRODUCTION else "")
CUSTOMER_SESSION_SECRET = env("CUSTOMER_SESSION_SECRET") or (SECRET_KEY if not IS_PRODUCTION else "")

# Basic anti-abuse / rate-limit (local app-level; complements infra/WAF when deployed)
CUSTOMER_LOGIN_RATE_LIMIT = int(env("CUSTOMER_LOGIN_RATE_LIMIT", "10") or 10)
CUSTOMER_LOGIN_RATE_WINDOW_SECONDS = int(env("CUSTOMER_LOGIN_RATE_WINDOW_SECONDS", "300") or 300)
CUSTOMER_REGISTER_RATE_LIMIT = int(env("CUSTOMER_REGISTER_RATE_LIMIT", "8") or 8)
CUSTOMER_REGISTER_RATE_WINDOW_SECONDS = int(env("CUSTOMER_REGISTER_RATE_WINDOW_SECONDS", "600") or 600)
# Prévia de cupom e criação de pedido: por cliente logada + IP, janela de 10 min
CHECKOUT_COUPON_RATE_LIMIT = int(env("CHECKOUT_COUPON_RATE_LIMIT", "15") or 15)
CHECKOUT_COUPON_RATE_WINDOW_SECONDS = int(env("CHECKOUT_COUPON_RATE_WINDOW_SECONDS", "600") or 600)
CHECKOUT_ORDER_RATE_LIMIT = int(env("CHECKOUT_ORDER_RATE_LIMIT", "12") or 12)
# Cotação de frete (Melhor Envio + Correios): consultas por cliente em 10 minutos.
CHECKOUT_SHIPPING_QUOTE_RATE_LIMIT = int(env("CHECKOUT_SHIPPING_QUOTE_RATE_LIMIT", "20") or 20)
CHECKOUT_ORDER_RATE_WINDOW_SECONDS = int(env("CHECKOUT_ORDER_RATE_WINDOW_SECONDS", "600") or 600)
FRONTEND_BASE_URL = env("FRONTEND_BASE_URL", "http://localhost:4173")
ADMIN_FRONTEND_URL = env("ADMIN_FRONTEND_URL", FRONTEND_BASE_URL.rstrip("/") + "/admin/")
# Chave Fernet para credenciais guardadas pelo painel (central do Mercado Pago).
# Só em variável de ambiente; sem ela a central fica só leitura e valem as variáveis MP.
SETTINGS_ENCRYPTION_KEY = env("MYLLER_SETTINGS_ENCRYPTION_KEY")
MERCADO_PAGO_ACCESS_TOKEN = env("MERCADO_PAGO_ACCESS_TOKEN")
MERCADO_PAGO_WEBHOOK_SECRET = env("MERCADO_PAGO_WEBHOOK_SECRET")
MERCADO_PAGO_WEBHOOK_STRICT = env_bool("MERCADO_PAGO_WEBHOOK_STRICT", False)
MERCADO_PAGO_API_BASE_URL = env("MERCADO_PAGO_API_BASE_URL", "https://api.mercadopago.com")
MERCADO_PAGO_TIMEOUT_MS = int(env("MERCADO_PAGO_TIMEOUT_MS", "10000") or "10000")
PRODUCT_IMAGE_LOCAL_DIR = env("PRODUCT_IMAGE_LOCAL_DIR") or str(BASE_DIR / "uploads" / "product-images")
PRODUCT_IMAGE_PUBLIC_BASE_URL = env("PRODUCT_IMAGE_PUBLIC_BASE_URL", "/uploads/product-images")
PRODUCT_IMAGE_MAX_BYTES = int(env("PRODUCT_IMAGE_MAX_BYTES", str(5 * 1024 * 1024)) or str(5 * 1024 * 1024))
PRODUCT_IMAGE_MAX_COUNT = int(env("PRODUCT_IMAGE_MAX_COUNT", "8") or "8")
# Blob da Cube: a chave fica só na variável de ambiente (nomes CUBE_* são reservados pela Cube).
CUBE_BLOB_API_KEY = env("MYLLER_BLOB_API_KEY")
CUBE_BLOB_API_BASE_URL = env("CUBE_BLOB_API_BASE_URL", "https://app.cubehosting.com.br/api")
CUBE_BLOB_PREFIX = env("CUBE_BLOB_PREFIX", "myller/product-images")
# Com a chave presente, o padrão passa a ser o Blob; sem ela, disco local (dev/testes).
PRODUCT_IMAGE_STORAGE_BACKEND = env("PRODUCT_IMAGE_STORAGE_BACKEND", "cube_blob" if CUBE_BLOB_API_KEY else "local")  # local | s3 | cube_blob
PRODUCT_IMAGE_S3_BUCKET = env("PRODUCT_IMAGE_S3_BUCKET")
PRODUCT_IMAGE_S3_REGION = env("PRODUCT_IMAGE_S3_REGION")
PRODUCT_IMAGE_S3_ENDPOINT_URL = env("PRODUCT_IMAGE_S3_ENDPOINT_URL")
PRODUCT_IMAGE_S3_ACCESS_KEY_ID = env("PRODUCT_IMAGE_S3_ACCESS_KEY_ID")
PRODUCT_IMAGE_S3_SECRET_ACCESS_KEY = env("PRODUCT_IMAGE_S3_SECRET_ACCESS_KEY")
PRODUCT_IMAGE_S3_PUBLIC_BASE_URL = env("PRODUCT_IMAGE_S3_PUBLIC_BASE_URL")
PRODUCT_IMAGE_S3_PREFIX = env("PRODUCT_IMAGE_S3_PREFIX", "product-images")
LOG_LEVEL = env("LOG_LEVEL", "INFO")
LOGGING = {
    "version": 1,
    "disable_existing_loggers": False,
    "formatters": {
        "simple": {"format": "%(levelname)s %(name)s: %(message)s"},
    },
    "handlers": {
        "console": {"class": "logging.StreamHandler", "formatter": "simple"},
    },
    "root": {"handlers": ["console"], "level": LOG_LEVEL},
    "loggers": {
        "django.security": {"handlers": ["console"], "level": LOG_LEVEL, "propagate": False},
        "django.request": {"handlers": ["console"], "level": LOG_LEVEL, "propagate": False},
    },
}
