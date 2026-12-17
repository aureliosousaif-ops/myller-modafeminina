# MYLLER — Runbook de Homologação (Cube Hosting)

> Local/documental. **Nenhum comando remoto executado.**
> Fontes oficiais informadas pelo proprietário (docs Cube): Python 3.12 candidato, site Python/Gunicorn, bind `0.0.0.0:$PORT`, HTTPS automático, sites 512 MB, MySQL a partir do Stack, MySQL 8.4, memória do banco descontada do plano, limite 2 GB por banco, backup diário retenção 7 dias, Blob 10 GB no Stack. Acesso direto às URLs de docs falhou no ambiente; não ampliar por suposição.

## A. Checklist de autorização prévia (obrigatória)
Obter autorização explícita antes de:
- [ ] Acessar painel Cube Hosting / logs / configurações.
- [ ] Acessar MySQL remoto/homologação/produção.
- [ ] Executar SQL de leitura em banco remoto.
- [ ] Executar SQL de escrita/DDL.
- [ ] Executar migrations/seeds.
- [ ] Criar/alterar variáveis de ambiente com valores secretos.
- [ ] Configurar domínio/DNS/HTTPS/proxy.
- [ ] Configurar Cube Blob/volume/bucket.
- [ ] Fazer deploy/publicação.
- [ ] Configurar webhook Mercado Pago (sandbox) em endpoint público.
- [ ] Qualquer operação que altere dados reais.

## B. Requisitos/limites a considerar (confirmados por documentação informada)
- Site Python (Django + Gunicorn) escutando em `0.0.0.0:$PORT`.
- Limite de **512 MB** para sites.
- MySQL disponível a partir do **Stack**.
- Memória do banco **descontada do plano**.
- Limite documentado de **2 GB por banco**.
- Backup diário com retenção de **7 dias**.
- Blob de **10 GB** no Stack.
- HTTPS automático.

## C. Procedimento ordenado

### 1) Backup
- Backup MySQL completo + teste de restore em ambiente seguro (quando autorizado).
- Backup de mídia/uploads.
- Registrar data/hora/responsável/versão local.

### 2) Inspeção MySQL (somente leitura, autorizado)
- Executar `docs/MYSQL_INSPECAO_HOMOLOGACAO.sql`.
- Confirmar versão MySQL 8.4, tipo real de `customers.id`, engine, charset, collation, FKs, índices.

### 3) Validação SQL
- Ajustar `backend_django/sql/2026-12-17_customer_credentials_mysql.sql` ao tipo real de `customers.id` e collation/engine reais.
- Revisar rollback.
- Aprovação antes de qualquer DDL.

### 4) Configuração de ambiente
- Definir envs (nomes em `docs/HOMOLOGACAO_CUBE.md`): `APP_ENV=production`, `DEBUG=False`, segredos fortes, `ALLOWED_HOSTS`, CORS/CSRF, DB MySQL 8.4, MP Sandbox, storage.
- Não colocar segredos no repo.

### 5) Storage (prioridade Cube Blob)
- Confirmar no painel/doc Cube: autenticação, endpoint, upload/leitura/exclusão, URL pública/privada, limites.
- Se Blob S3 compatível: usar backend `s3` e instalar `boto3` no ambiente alvo (não no repo agora).
- Se Blob não S3 compatível: criar adapter específico (mudança controlada futura).
- Fallback: volume persistente montado em `PRODUCT_IMAGE_LOCAL_DIR`.

### 6) Frontend servido pelo Django
- Garantir `collectstatic` no build.
- Validar serving de `/`, `/admin/`, `/conta/`, `/checkout/`, `/css/`, `/js/`, `/assets/` pelo mesmo domínio.
- Ajustar configuração Django/static/WhiteNoise apenas com evidência.

### 7) Inicialização Django
- Build: `python -m pip install -r requirements.txt && python manage.py collectstatic --noinput`
- Run: `gunicorn config.wsgi:application --bind 0.0.0.0:$PORT --workers ${WEB_CONCURRENCY:-1} --threads ${GUNICORN_THREADS:-2} --timeout ${GUNICORN_TIMEOUT:-120}`
- Manter 1 worker por padrão (limite 512 MB).

### 8) Healthcheck
- `GET /api/v1/health` (ou `/health`) deve retornar sucesso e DB conectado.

### 9) Testes de autenticação
- Admin login/RBAC/logout.
- Cliente cadastro/login/perfil/endereços/pedidos/logout.
- Sessão revogada/expirada, conta legada bloqueada sem claim, isolamento entre clientes.

### 10) Testes de checkout
- Fluxo completo com produto/tamanho/carrinho/frete/pedido PIX sandbox.
- Idempotência e totais.

### 11) Testes de webhook MP (Sandbox)
- Webhook HTTPS público, assinatura válida, evento duplicado, expiração, atualização pedido/estoque.
- Sem cobrança real.

### 12) Verificação de logs
- Sem segredos/tokens/senhas/dados sensíveis.

### 13) Rollback
- App: versão anterior.
- DB: restore de backup/rollback SQL autorizado.
- Mídia: restore Blob/volume.

## D. Incompatibilidades / pontos a confirmar no `cube.json`
Arquivo atual (`cube.json`): `type: python`, `build.root/backend_django`, `run.workdir/backend_django`, comando gunicorn com variáveis shell `${WEB_CONCURRENCY:-1}`.
- **NÃO CONFIRMADO:** schema oficial aceita `type`, `build.root/command`, `run.workdir/command` exatamente nesses nomes.
- **NÃO CONFIRMADO:** expansão de variáveis shell `${VAR:-default}` suportada pelo runtime Cube.
- **RISCO:** `cube.json` atual não cobre serving explícito do frontend como asset público separado; estratégia escolhida é servir frontend pelo Django (mesmo site).
- **Ação:** não alterar `cube.json` sem confirmar schema oficial no painel/docs acessíveis.

## E. Pendências
### Confirmados pela documentação (informados)
- Python 3.12 candidato, Django+Gunicorn site único, `0.0.0.0:$PORT`, HTTPS automático, 512 MB site, MySQL Stack/8.4, memória DB descontada, 2 GB por DB, backup diário/7 dias, Blob 10 GB Stack, MP sandbox na homologação.

### Dependem do painel
- Criação/config real do site, env vars/segredos, MySQL/Blob provisioning, domínio/HTTPS, logs, restore backup.

### Dependem de testes reais
- Build/deploy Python 3.12, MySQL 8.4 real, tipo `customers.id`, Blob real, webhook MP real, E2E completo.

### Ainda não implementados
- Adapter Cube Blob específico (se não S3 compatível).
- Fluxo seguro de reivindicação de conta legada.
- Ajuste final do SQL auth para schema real.