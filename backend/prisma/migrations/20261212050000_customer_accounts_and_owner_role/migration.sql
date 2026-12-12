-- Etapa 10 (preparada; NÃO aplicada automaticamente)
-- Adiciona OWNER ao enum AdminRole e campos de autenticação do cliente.
-- Seguro para dados existentes: colunas novas em customers são NULLABLE.

ALTER TYPE "AdminRole" ADD VALUE IF NOT EXISTS 'OWNER';

ALTER TABLE "customers"
  ADD COLUMN IF NOT EXISTS "password_hash" TEXT,
  ADD COLUMN IF NOT EXISTS "last_login_at" TIMESTAMP(3);

-- Observação: contas públicas são representadas por registros em "customers" com password_hash preenchido.
-- Não cria contas administrativas. Não altera dados existentes.
