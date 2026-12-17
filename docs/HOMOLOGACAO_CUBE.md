# MYLLER — Preparação para Homologação (Cube Hosting + MySQL)

> Documento local. Sem operações remotas. Não contém credenciais/tokens/valores secretos.

## 1. Arquitetura proposta (alvo)
- **Domínio único (recomendado):** frontend estático + API Django no mesmo domínio para compatibilidade com `fetch('/api/v1/...')` relativo e cookies same-site.
- **Backend:** Django 5.2 + DRF + Gunicorn (`config.wsgi:application`) — 1 instância, 1 worker por padrão.
- **Banco oficial:** MySQL da Cube Hosting (não usar Supabase/Postgres como destino definitivo).
- **Storage de imagens:** volume persistente montado OU armazenamento S3 compatível (não disco efêmero).
- **Pagamentos:** Mercado Pago **Sandbox** até homologação final aprovada.

## 2. Variáveis de ambiente necessárias (nomes, sem valores)
### Django/segurança
- `APP_ENV=production` (habilita validações estritas)
- `DEBUG=False`
- `DJANGO_SECRET_KEY` (forte, obrigatório em produção)
- `ADMIN_SESSION_SECRET` (forte, obrigatório em produção)
- `CUSTOMER_SESSION_SECRET` (forte, obrigatório em produção)
- `ALLOWED_HOSTS`
- `CORS_ALLOWED_ORIGINS`
- `CSRF_TRUSTED_ORIGINS`
- `SECURE_SSL_REDIRECT` (recomendado true atrás de HTTPS)
- `SECURE_HSTS_SECONDS` / `SECURE_HSTS_INCLUDE_SUBDOMAINS` / `SECURE_HSTS_PRELOAD`
- `SESSION_COOKIE_SECURE` / `CSRF_COOKIE_SECURE` / SameSite se necessário
- `FRONTEND_BASE_URL` / `ADMIN_FRONTEND_URL`
- `LOG_LEVEL`

### Banco MySQL
- `DATABASE_URL` (mysql://...) **ou** `DB_ENGINE`, `DB_NAME`, `DB_USER`, `DB_PASSWORD`, `DB_HOST`, `DB_PORT`
- opcionais: `DB_CHARSET`, `DB_CONNECT_TIMEOUT`, `DB_SSL_CA`, `DB_CONN_MAX_AGE`

### Mercado Pago (Sandbox)
- `MERCADO_PAGO_ACCESS_TOKEN`
- `MERCADO_PAGO_WEBHOOK_SECRET`
- `MERCADO_PAGO_WEBHOOK_STRICT=true` (recomendado em homologação)
- `MERCADO_PAGO_API_BASE_URL` (default oficial)
- `MERCADO_PAGO_TIMEOUT_MS`

### Storage de imagens
- `PRODUCT_IMAGE_STORAGE_BACKEND=local|s3`
- Local/volume: `PRODUCT_IMAGE_LOCAL_DIR`, `PRODUCT_IMAGE_PUBLIC_BASE_URL`
- S3 (opcional): `PRODUCT_IMAGE_S3_BUCKET`, `PRODUCT_IMAGE_S3_REGION`, `PRODUCT_IMAGE_S3_ENDPOINT_URL`, `PRODUCT_IMAGE_S3_ACCESS_KEY_ID`, `PRODUCT_IMAGE_S3_SECRET_ACCESS_KEY`, `PRODUCT_IMAGE_S3_PUBLIC_BASE_URL`, `PRODUCT_IMAGE_S3_PREFIX`

## 3. Inicialização (referência)
- Build: `python -m pip install -r requirements.txt && python manage.py collectstatic --noinput`
- Run: `gunicorn config.wsgi:application --bind 0.0.0.0:$PORT --workers ${WEB_CONCURRENCY:-1} --threads ${GUNICORN_THREADS:-2} --timeout ${GUNICORN_TIMEOUT:-120}`
- Healthcheck: `GET /api/v1/health` (ou `/health`).

## 4. Frontend + API (implementado localmente - Etapa 12)
- Fonte: `frontend/` (HTML/CSS/JS). Usa API relativa `/api/v1`.
- Publicação controlada: `python backend_django/scripts/publish_frontend.py [--dry-run]` copia somente allowlist para `backend_django/frontend_dist/`.
- Exclusões: `node_modules/`, `tests/`, `scripts/`, configs dev (`package*.json`, eslint/prettier/htmlvalidate/stylelint), dotfiles de ambiente.
- Serving: Django + WhiteNoise (`WHITENOISE_ROOT=backend_django/frontend_dist`, `WHITENOISE_INDEX_FILE=True`) serve `/`, `/conta/*`, `/checkout/`, `/admin/*`, `/css/*`, `/js/*`, `/assets/*` no mesmo domínio.
- API/health preservados: `/api/v1/*`, `/health`, `/api/v1/health`, `/uploads/product-images/*`.
- `cube.json` ainda precisa ajuste de schema/build confirmado oficialmente (não alterado nesta etapa).

## 5. Storage persistente
- Backend local (`local`) grava em `PRODUCT_IMAGE_LOCAL_DIR` e serve por URL configurada. Para Cube, montar volume persistente nesse diretório.
- Backend `s3` preparado no código (requer `boto3` no ambiente alvo e envs S3). Não instalado/adicionado neste repo.
- Regra: confirmação de DB antes de cleanup físico no delete; cleanup best-effort de órfão se DB falhar após upload.

## 6. MySQL — pré-requisitos antes de SQL remoto (NÃO executar agora)
Executar apenas em ambiente autorizado/homologação, após backup:
```sql
SELECT VERSION();
SHOW TABLE STATUS LIKE 'customers';
SHOW CREATE TABLE customers;
SHOW FULL COLUMNS FROM customers LIKE 'id';
SELECT TABLE_NAME,COLUMN_NAME,COLUMN_TYPE,CHARACTER_SET_NAME,COLLATION_NAME
FROM information_schema.COLUMNS
WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'customers';
SHOW INDEX FROM customers;
```
Confirmar: tipo real de `customers.id` (CHAR(32)/CHAR(36)/BINARY(16)/outro), engine, charset, collation, versão MySQL, FKs/índices. Ajustar SQL de `customer_credentials/customer_sessions` para o tipo real antes de aplicar.

SQL versionados (não executados):
- `backend_django/sql/2026-12-17_customer_credentials_mysql.sql`
- `backend_django/sql/2026-12-17_customer_credentials_mysql_rollback.sql`

## 7. Mercado Pago (Sandbox)
- Produção bloqueada no código (`MP_ENVIRONMENT=production` rejeitado nesta fase).
- Validar em homologação: criação PIX, status, webhook com assinatura, idempotência, expiração, atualização pedido/estoque, eventos repetidos.
- Sem cobranças reais.

## 8. Backup e rollback
- Antes de qualquer mudança: backup MySQL + mídia/uploads.
- Rollback app: versão anterior + manter schema inerte.
- Rollback schema auth: `2026-12-17_customer_credentials_mysql_rollback.sql` (somente autorizado; remove sessões/credenciais de cliente, preserva dados comerciais).
- Nunca apagar `customers/orders/addresses/payments` em rollback.

## 9. Checklist de homologação Cube
- [ ] Confirmar schema MySQL real (tipo `customers.id`, collation, versão).
- [ ] Ajustar SQL auth ao schema real.
- [ ] Aplicar SQL em homologação com backup/rollback.
- [ ] Configurar envs (sem expor valores).
- [ ] Configurar volume persistente ou S3 para imagens.
- [ ] Confirmar roteamento frontend+API no mesmo domínio.
- [ ] Deploy com `collectstatic` e gunicorn 1 worker.
- [ ] Validar `/api/v1/health`.
- [ ] E2E admin login/RBAC.
- [ ] E2E cliente cadastro/login/logout/revogação/claim bloqueado.
- [ ] E2E checkout PIX sandbox + webhook + expiração.
- [ ] Validar logs sem segredos.

## 10. Pendências bloqueadoras (atuais)
- Tipo real de `customers.id` no MySQL Cube não confirmado (não presumir CHAR(32)).
- Storage persistente não configurado no ambiente real.
- Frontend não empacotado/roteado no `cube.json` atual.
- Webhook MP sandbox real não validado ponta a ponta.
- Fluxo seguro de reivindicação de conta legada (verificação de titularidade) não implementado.
