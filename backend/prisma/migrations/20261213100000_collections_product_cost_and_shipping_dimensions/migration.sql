CREATE TABLE "collections" (
    "id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "description" TEXT,
    "image_url" TEXT,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "category_id" UUID,
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "collections_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "product_costs" (
    "product_id" UUID NOT NULL,
    "cost_cents" INTEGER NOT NULL,
    "updated_at" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "product_costs_pkey" PRIMARY KEY ("product_id")
);

CREATE TABLE "product_cost_history" (
    "id" UUID NOT NULL,
    "product_id" UUID NOT NULL,
    "cost_cents" INTEGER NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "product_cost_history_pkey" PRIMARY KEY ("id")
);

ALTER TABLE "products"
    ADD COLUMN "collection_id" UUID,
    ADD COLUMN "weight_grams" INTEGER,
    ADD COLUMN "package_height_mm" INTEGER,
    ADD COLUMN "package_width_mm" INTEGER,
    ADD COLUMN "package_length_mm" INTEGER;

ALTER TABLE "order_items"
    ADD COLUMN "unit_cost_snapshot_cents" INTEGER;

CREATE UNIQUE INDEX "collections_slug_key" ON "collections"("slug");
CREATE INDEX "collections_is_active_sort_order_idx" ON "collections"("is_active", "sort_order");
CREATE INDEX "collections_category_id_idx" ON "collections"("category_id");
CREATE INDEX "products_collection_id_idx" ON "products"("collection_id");
CREATE INDEX "product_cost_history_product_id_created_at_idx" ON "product_cost_history"("product_id", "created_at");

ALTER TABLE "collections" ADD CONSTRAINT "collections_category_id_fkey"
    FOREIGN KEY ("category_id") REFERENCES "categories"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "products" ADD CONSTRAINT "products_collection_id_fkey"
    FOREIGN KEY ("collection_id") REFERENCES "collections"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "product_costs" ADD CONSTRAINT "product_costs_product_id_fkey"
    FOREIGN KEY ("product_id") REFERENCES "products"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "product_cost_history" ADD CONSTRAINT "product_cost_history_product_id_fkey"
    FOREIGN KEY ("product_id") REFERENCES "products"("id") ON DELETE CASCADE ON UPDATE CASCADE;
