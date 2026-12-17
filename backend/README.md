# MYLLER Backend (Fundacao / Preparacao Supabase)

## Objetivo

Este diretorio contem o **backend independente** da MYLLER (loja de roupas). O backend expoe uma API REST (`/api/v1`) preservando o frontend atual.

> **Status:** Prisma 7 configurado, Express zero-config para Vercel, endpoint de saude e testes basicos. Nao ha conexao real com banco validada nesta etapa; migrations/seed/alteracoes de dados exigem autorizacao.

## Tecnologias

- **Runtime:** Node.js (>= 20)
- **Linguagem:** TypeScript (`strict`)
- **Framework HTTP:** Express
- **Banco de dados:** PostgreSQL (Supabase) — projeto existente `mdppztrdnnsomjrkfyev` (PostgreSQL 17, regiao us-east-2)
- **ORM:** Prisma 7 (`prisma-client` + `@prisma/adapter-pg`)
- **Validacao:** Zod
- **Seguranca base:** Helmet + CORS configuravel
- **API:** REST versionada em `/api/v1`
- **Hospedagem planejada:** Vercel (projeto Vercel independente, Root Directory = `backend/`)

## Organizacao

```text
backend/
  prisma/schema.prisma      # schema Prisma
  prisma.config.ts          # config Prisma 7 (datasource URL por env)
  src/
    app.ts                  # app Express (default export; zero-config Vercel)
    server.ts               # entrada local (listen)
    config/env.ts           # validacao de ambiente (Zod)
    database/prisma.ts      # Prisma Client lazy (sem conexao no boot)
    middlewares/            # 404 + error handler + auth/rate limit
    routes/                 # rotas API/admin/checkout
    modules/                # integracoes (ex.: pagamentos)
    generated/prisma/       # gerado pelo prisma generate (nao versionar)
  tests/
```

Arquitetura: `Route -> Middleware -> Controller/Handler -> Service/Repo -> Prisma -> PostgreSQL`.

## Diferenca entre frontend e backend

- **Frontend (`frontend/`):** vitrine/admin estaticos.
- **Backend (`backend/`):** aplicacao separada, com dependencias e execucao proprias.

## Configuracao de ambiente

1. Copiar `backend/.env.example` para `backend/.env` (local, nao versionado).
2. Definir `CORS_ORIGIN` com as origens do frontend (separadas por virgula).
3. Configurar variaveis de banco Supabase conforme abaixo.

**Regras:** nao versionar `.env`; nao colocar credenciais reais em arquivos versionados; nao usar `origin: *` em producao.

## Supabase + Vercel (infraestrutura)

### Projeto de destino
- **Supabase:** projeto existente `mdppztrdnnsomjrkfyev` (PostgreSQL 17, us-east-2).
- **Importante:** este projeto Supabase sera **compartilhado com a producao**. Nao executar migrations/SQL de escrita sem confirmacao explicita da conexao correta e autorizacao.

### Variaveis de conexao (uso)
- `DATABASE_URL` (**runtime**): conexao usada pela API em runtime (`backend/src/database/prisma.ts`, adapter `pg`). Em serverless/Vercel, usar a conexao pooler do Supabase (Supavisor) apropriada para runtime Prisma/serverless, conforme painel do Supabase.
- `DATABASE_URL_UNPOOLED` (**migrations/CLI**): conexao **direta** PostgreSQL (porta direta), preferida pelo Prisma CLI (`backend/prisma.config.ts`) para migrations/introspeccao. 
- `DIRECT_URL` (opcional): fallback aceito pelo `prisma.config.ts`.

Selecao no Prisma CLI (`backend/prisma.config.ts`): `DATABASE_URL_UNPOOLED ?? DIRECT_URL ?? DATABASE_URL ?? ''`.

### Direta vs pooler
- **Direta (migrations):** necessaria para `prisma migrate deploy/dev` e operacoes de schema. Deve ser confirmada antes de qualquer migration.
- **Pooler (runtime):** indicada para ambiente serverless. Usar configuracao recomendada pelo Supabase para Prisma/Postgres; nao assumir parametros nao validados.

### Passos manuais (painel) — sem executar automaticamente
1. No Supabase (Project Settings > Database), obter as strings de conexao (pooler/runtime e direta).
2. Na Vercel (projeto `myller-modafeminina`), configurar variaveis de ambiente para Preview/Production conforme necessario (`DATABASE_URL`, `DATABASE_URL_UNPOOLED`/`DIRECT_URL`, `CORS_ORIGIN`, `ADMIN_SESSION_SECRET`, `MP_*`, `CRON_SECRET`, `BLOB_READ_WRITE_TOKEN`).
3. Confirmar que `MP_ENVIRONMENT=sandbox` durante testes.
4. Antes de migrations: confirmar que a conexao aponta para o projeto Supabase correto e ambiente pretendido.
5. Nao copiar credenciais para arquivos versionados.

## Como executar localmente

Dentro de `backend/`:

```bash
npm install
npm run prisma:generate
npm run dev
```

- API local: `http://localhost:3333`
- Healthcheck: `GET http://localhost:3333/api/v1/health`

Scripts uteis:

```bash
npm run typecheck   # TypeScript (sem emitir)
npm run build       # prisma generate + tsc
npm test            # testes (Vitest + Supertest)
npm start           # executa dist/server.js (apos build)
```

## Execucao na Vercel

- Projeto Vercel: `myller-modafeminina` (monorepo com services).
- `vercel.json` na raiz define frontend/backend.
- Nao alterar variaveis de producao sem autorizacao.

## Limitacoes / pendencias

- Conexao Supabase real deve ser confirmada antes de qualquer operacao de banco.
- Migrations exigem conexao direta confirmada e autorizacao explicita.
- Mercado Pago deve permanecer em Sandbox durante testes.
- Validar runtime Vercel (empacotamento ESM/deps) antes de publicar.

## Pendencias (aguardando autorizacao)

- Confirmar conexao Supabase (somente leitura/metadados) na sessao.
- Aplicar/validar migrations no banco correto quando autorizado.
- Validar deploy Preview/Production.
