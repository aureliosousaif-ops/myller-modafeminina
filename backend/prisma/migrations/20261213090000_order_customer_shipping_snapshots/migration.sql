ALTER TABLE "orders"
  ADD COLUMN "customer_name_snapshot" TEXT,
  ADD COLUMN "customer_email_snapshot" TEXT,
  ADD COLUMN "tracking_code" TEXT,
  ADD COLUMN "shipping_service_name" TEXT;
