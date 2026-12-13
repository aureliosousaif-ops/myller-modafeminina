CREATE TABLE "gallery_media" (
    "id" UUID NOT NULL,
    "url" TEXT NOT NULL,
    "media_type" TEXT NOT NULL,
    "content_type" TEXT NOT NULL,
    "alt_text" TEXT,
    "caption" TEXT,
    "product_id" UUID,
    "collection_id" UUID,
    "is_published" BOOLEAN NOT NULL DEFAULT false,
    "position" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "gallery_media_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "gallery_media_is_published_position_created_at_idx"
    ON "gallery_media"("is_published", "position", "created_at");
CREATE INDEX "gallery_media_product_id_idx" ON "gallery_media"("product_id");
CREATE INDEX "gallery_media_collection_id_idx" ON "gallery_media"("collection_id");

ALTER TABLE "gallery_media" ADD CONSTRAINT "gallery_media_product_id_fkey"
    FOREIGN KEY ("product_id") REFERENCES "products"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "gallery_media" ADD CONSTRAINT "gallery_media_collection_id_fkey"
    FOREIGN KEY ("collection_id") REFERENCES "collections"("id") ON DELETE SET NULL ON UPDATE CASCADE;
