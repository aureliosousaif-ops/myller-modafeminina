-- Payment provider config (OWNER-managed, secrets encrypted at rest)
CREATE TABLE IF NOT EXISTS "payment_provider_configs" (
    "id" UUID NOT NULL,
    "provider" TEXT NOT NULL,
    "environment" TEXT NOT NULL,
    "public_key" TEXT,
    "access_token_encrypted" TEXT,
    "access_token_iv" TEXT,
    "access_token_tag" TEXT,
    "access_token_last4" TEXT,
    "webhook_secret_encrypted" TEXT,
    "webhook_secret_iv" TEXT,
    "webhook_secret_tag" TEXT,
    "webhook_secret_last4" TEXT,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "configured_by_admin_user_id" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "payment_provider_configs_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "payment_provider_configs_provider_key" ON "payment_provider_configs"("provider");

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'payment_provider_configs_configured_by_admin_user_id_fkey'
  ) THEN
    ALTER TABLE "payment_provider_configs"
      ADD CONSTRAINT "payment_provider_configs_configured_by_admin_user_id_fkey"
      FOREIGN KEY ("configured_by_admin_user_id") REFERENCES "admin_users"("id")
      ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END $$;
