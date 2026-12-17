-- DRAFT LOCAL ONLY - NOT APPLIED REMOTELY
-- CMS tables for MYLLER (manual draft; review before applying in local/dev DB)

CREATE TABLE IF NOT EXISTS "site_settings" (
  "id" UUID PRIMARY KEY,
  "key" TEXT NOT NULL UNIQUE DEFAULT 'default',
  "brand_name" TEXT,
  "logo_url" TEXT,
  "favicon_url" TEXT,
  "primary_color" TEXT,
  "secondary_color" TEXT,
  "accent_color" TEXT,
  "instagram_url" TEXT,
  "whatsapp_url" TEXT,
  "contact_email" TEXT,
  "footer_text" TEXT,
  "announcement_text" TEXT,
  "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS "home_banners" (
  "id" UUID PRIMARY KEY,
  "title" TEXT,
  "subtitle" TEXT,
  "image_url" TEXT NOT NULL,
  "link_url" TEXT,
  "button_label" TEXT,
  "position" INTEGER NOT NULL DEFAULT 0,
  "is_active" BOOLEAN NOT NULL DEFAULT TRUE,
  "published_at" TIMESTAMP(3),
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS "home_banners_is_active_position_idx" ON "home_banners" ("is_active", "position");

CREATE TABLE IF NOT EXISTS "cms_pages" (
  "id" UUID PRIMARY KEY,
  "slug" TEXT NOT NULL UNIQUE,
  "title" TEXT NOT NULL,
  "content" TEXT NOT NULL,
  "is_published" BOOLEAN NOT NULL DEFAULT FALSE,
  "published_at" TIMESTAMP(3),
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS "cms_pages_is_published_idx" ON "cms_pages" ("is_published");
