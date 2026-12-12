-- Etapa 10.4 (preparada; NÃO aplicada automaticamente)
-- A1: token de acesso de pedido (hash) para reduzir IDOR por UUID.
-- A4: tokens de reivindicação de conta legada (uso único, expiração).
-- A5: versionamento de sessão para revogação em troca/recuperação de senha.

ALTER TABLE "admin_users"
  ADD COLUMN IF NOT EXISTS "session_version" INTEGER NOT NULL DEFAULT 0;

ALTER TABLE "customers"
  ADD COLUMN IF NOT EXISTS "session_version" INTEGER NOT NULL DEFAULT 0;

ALTER TABLE "orders"
  ADD COLUMN IF NOT EXISTS "access_token_hash" TEXT;

CREATE TABLE IF NOT EXISTS "account_claim_tokens" (
  "id" UUID NOT NULL,
  "customer_id" UUID NOT NULL,
  "token_hash" TEXT NOT NULL,
  "expires_at" TIMESTAMP(3) NOT NULL,
  "used_at" TIMESTAMP(3),
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "account_claim_tokens_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "account_claim_tokens_token_hash_key" ON "account_claim_tokens"("token_hash");
CREATE INDEX IF NOT EXISTS "account_claim_tokens_customer_id_idx" ON "account_claim_tokens"("customer_id");
CREATE INDEX IF NOT EXISTS "account_claim_tokens_expires_at_idx" ON "account_claim_tokens"("expires_at");

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'account_claim_tokens_customer_id_fkey'
  ) THEN
    ALTER TABLE "account_claim_tokens"
      ADD CONSTRAINT "account_claim_tokens_customer_id_fkey"
      FOREIGN KEY ("customer_id") REFERENCES "customers"("id")
      ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;
