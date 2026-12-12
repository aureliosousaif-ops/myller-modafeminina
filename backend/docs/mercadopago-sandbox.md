# Mercado Pago Sandbox (Etapa 8A)

## Escopo

Integração **somente em Sandbox** do Mercado Pago no checkout MYLLER.

- Sem pagamentos reais.
- Sem credenciais de produção.
- Sem cobranças/reembolsos reais.
- `MP_ENVIRONMENT` deve ser `sandbox`.

## SDK

- Backend: `mercadopago` (SDK oficial Node.js) — versão instalada no `backend/package.json`.
- Frontend: Mercado Pago JS SDK v2 (`https://sdk.mercadopago.com/js/v2`) + Payment Brick.

## Variáveis de ambiente (nomes)

Configurar no ambiente (nunca versionar valores reais/secretos):

- `MP_ENVIRONMENT` = `sandbox`
- `MP_PUBLIC_KEY` (publicável; pode ser exposta ao frontend pelo endpoint de config)
- `MP_ACCESS_TOKEN` (secreto; somente backend)
- `MP_WEBHOOK_SECRET` (secreto; somente backend)
- `MP_NOTIFICATION_URL` (URL pública do webhook, quando configurada)
- `CRON_SECRET` (segredo do endpoint interno de expiração)

Variáveis já existentes relevantes:

- `DATABASE_URL` (secreto; backend)
- `ADMIN_SESSION_SECRET` (secreto; backend)

## Exposição de configuração

Endpoint público:

- `GET /api/v1/checkout/config`

Retorna apenas dados não sensíveis:

- `environment` (`sandbox`)
- `publicKey`
- `enabled`
- `methods`

Nunca retorna `MP_ACCESS_TOKEN`, `MP_WEBHOOK_SECRET`, `DATABASE_URL` ou segredos.

## Webhook

Endpoint:

- `POST /api/v1/payments/webhooks/mercadopago`

Regras:

- Valida assinatura (`x-signature`, `x-request-id`, `data.id`) com HMAC SHA-256 usando `MP_WEBHOOK_SECRET`.
- Após assinatura válida, consulta o pagamento na API do Mercado Pago (não confia só no payload).
- Valida `external_reference`, valor, moeda (`BRL`) e status.
- Processamento idempotente.
- Em falha transitória interna retorna erro para permitir retry do provedor.

## Limitação Vercel Preview / SSO

Deployments Preview protegidos por Vercel Deployment Protection/SSO podem bloquear chamadas externas do Mercado Pago ao webhook. Não desativar proteção automaticamente. Antes de teste E2E real com webhook, configurar acesso seguro (bypass/token conforme política do projeto) ou usar ambiente acessível autorizado.

## Como testar (local/mock)

- Sem chamar API real do Mercado Pago.
- Testes automatizados usam mocks (`vitest` + `supertest`).
- Comandos:
  - `cd backend`
  - `npx prisma validate`
  - `npm run typecheck`
  - `npm run build`
  - `npm test`

## Migração futura para produção (somente após autorização)

1. Obter credenciais de produção no painel Mercado Pago (conta titular autorizada).
2. Configurar variáveis de produção (`MP_ENVIRONMENT` deverá ser tratado em mudança de código/configuração autorizada; etapa atual bloqueia não-sandbox).
3. Configurar `MP_NOTIFICATION_URL` público HTTPS.
4. Validar webhook, idempotência, reconciliação e logs.
5. Executar testes E2E controlados antes de habilitar clientes reais.
 6. Nunca expor segredos no frontend/logs.
