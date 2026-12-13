/// Service layer for the Favorites feature.
// Signatures only ÔÇö no database implementation here.
// The concrete implementation will use Prisma Client against the Neon/Preview DB
// when the environment is authorized. Tests use fixtures/mocks.

import { type Favorite, type FavoriteToggleInput } from './types.js';
import { type Request, type Response } from 'express';

// -- Service function implementations (async/await) --

/**
 * Toggle a product/variant in the customer's favorites list.
 * Idempotent: calling twice with the same input removes then re-adds,
 * but the contract is: if already favorited, it removes; if not, it adds.
 *
 * @param customerId - authenticated customer ID (from session/jwt)
 * @param input - productId or variantId (exactly one)
 * @returns the Favorite object created/removed
 * @throws {400} if input invalid or product/variant not found
 * @throws {401} if customer not authenticated
 * @throws {404} if product/variant not found or archived
 */
export async function toggleFavorite(
  customerId: string,
  input: FavoriteToggleInput
): Promise<Favorite> {
  // TODO: Implement with Prisma when DB is authorized.
  // Pattern:
  // 1. Validate product/variant exists and is active/visible
  // 2. Check if favorite already exists for this customer+product/variant
  // 3. If exists: delete it, return the removed favorite
  // 4. If not exists: create it, return the new favorite
  // For now, return a placeholder that satisfies the type.
  return {
    id: 'placeholder-favorite-id',
    customerId,
    ...input,
    createdAt: new Date(),
  };
}

/**
 * List all favorites for an authenticated customer.
 * Returns only products/variants that are still active/visible;
 * archived/removed products have their favorite references cleaned up.
 *
 * @param customerId - authenticated customer ID
 * @returns array of Favorite objects with embedded product/variant data
 * @throws {401} if customer not authenticated
 */
export async function listFavorites(customerId: string): Promise<Favorite[]> {
  // TODO: Implement with Prisma when DB is authorized.
  // Pattern:
  // 1. Prisma: prisma.favorite.findMany({ where: { customerId }, include: { product: true, variant: true } })
  // 2. Filter out products that are inactive/archived
  // 3. Return enriched favorites
  // For now, return empty array.
  return [];
}

/**
 * Validate that a product/variant can be favorited.
 * Checks: active, not archived, has stock or is available for pre-order.
 *
 * @param productIdOrVariantId - product or variant ID to validate
 * @returns validation result with `allowed: boolean` and reason
 */
export async function validateFavoriteEligibility(
  productIdOrVariantId: string
): Promise<{ allowed: boolean; reason?: string }> {
  // TODO: Implement with Prisma when DB is authorized.
  // Check product.isActive, collection.isActive, variant.isActive, inventory logic
  // For now, allow everything.
  return { allowed: true };
}

// -- Route handlers (Express) ÔÇö using proper async express routing pattern --

/**
 * POST /api/favorites/:productId ou :variantId
 * Add or remove a product from the customer's favorites.
 */
export async function handleToggleFavorite(
  req: Request,
  res: Response
): Promise<void> {
  try {
    // Customer ID comes from authenticated middleware (sessionVersion check)
    const customerId = (req as any).user?.id;
    if (!customerId) {
      res.status(401).json({ error: 'Unauthenticated' });
      return;
    }

    const input: FavoriteToggleInput = {
      productId: req.params.productId || undefined,
      variantId: undefined,
    };

    const favorite = await toggleFavorite(customerId, input);
    res.status(200).json(favorite);
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
}

/**
 * GET /api/favorites
 * List all favorites for the authenticated customer.
 */
export async function handleListFavorites(
  req: Request,
  res: Response
): Promise<void> {
  try {
    const customerId = (req as any).user?.id;
    if (!customerId) {
      res.status(401).json({ error: 'Unauthenticated' });
      return;
    }

    const favorites = await listFavorites(customerId);
    res.status(200).json(favorites);
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
}
