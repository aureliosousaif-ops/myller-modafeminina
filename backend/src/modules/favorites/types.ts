/// Types and interfaces for the Favorites feature.
// All relations use existing Prisma models; no new tables required.
// A favorite links an authenticated Customer to a Product (or ProductVariant).
// Used by: Minha Conta ÔåÆ Lista de Favoritos (feature #2).

import { z } from 'zod';

// -- Domain types --

export type Favorite = {
  id: string;
  customerId: string;
  productId?: string; // null if variant-only favorite
  variantId?: string; // null if product-only favorite
  createdAt: Date;
};

export type FavoriteToggleInput = {
  productId?: string;
  variantId?: string;
};

// -- Zod validation schemas --

export const favoriteToggleSchema = z.object({
  productId: z.string().optional(),
  variantId: z.string().optional(),
  // Exactly one of productId or variantId must be provided
}).refine(
  (data) => data.productId !== undefined || data.variantId !== undefined,
  { message: '├ë necess├írio informar productId ou variantId' }
).refine(
  (data) => !(data.productId !== undefined && data.variantId !== undefined),
  { message: 'Informe apenas productId ou variantId, n├úo os dois' }
);

// Types are exported above; no need to re-export at the bottom.
