ALTER TABLE "payments"
    ADD COLUMN "provider_fee_cents" INTEGER,
    ADD COLUMN "refunded_at" TIMESTAMP(3);

CREATE INDEX "payments_refunded_at_idx" ON "payments"("refunded_at");

ALTER TABLE "order_items"
    ADD COLUMN "collection_name_snapshot" TEXT,
    ADD COLUMN "collection_slug_snapshot" TEXT;

CREATE TABLE "admin_expenses" (
    "id" UUID NOT NULL,
    "description" TEXT NOT NULL,
    "category" TEXT,
    "amount_cents" INTEGER NOT NULL,
    "incurred_at" TIMESTAMP(3) NOT NULL,
    "created_by_admin_user_id" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "admin_expenses_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "admin_expenses_incurred_at_idx" ON "admin_expenses"("incurred_at");
CREATE INDEX "admin_expenses_category_incurred_at_idx" ON "admin_expenses"("category", "incurred_at");

ALTER TABLE "admin_expenses" ADD CONSTRAINT "admin_expenses_created_by_admin_user_id_fkey"
    FOREIGN KEY ("created_by_admin_user_id") REFERENCES "admin_users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
