/// Service layer for the Restock Alert feature.
// Signatures only ÔÇö no database implementation here.
// The concrete implementation will use Prisma Client against the Neon/Preview DB
// when the environment is authorized. Tests use fixtures/mocks.

import { type RestockAlert, type RestockAlertCreateInput, type AlertEligibility } from './types.js';
import { type Request, type Response } from 'express';

// -- Service function implementations --

/**
 * Create a new restock alert for an authenticated customer.
 * Idempotent: if the customer already has an active alert for the same product/variant,
 * the existing alert is returned rather than creating a duplicate.
 *
 * @param customerId - authenticated customer ID (from session/jwt)
 * @param input - alert creation data (productId or variantId, consent, method)
 * @returns the created/restored alert
 * @throws {400} if input invalid
 * @throws {401} if customer not authenticated
 */
export async function createRestockAlert(
  customerId: string,
  input: RestockAlertCreateInput
): Promise<RestockAlert> {
  // TODO: Implement with Prisma when DB is authorized.
  // Pattern:
  // 1. Check if alert already exists for this customer+product/variant
  // 2. If exists: update dateRequested, return existing alert
  // 3. If not exists: prisma.restockAlert.create({ data: { ...input, customerId } })
  // 4. Return the alert
  throw new Error('Service stub: implement when DB authorized');
}

/**
 * List all restock alerts for an authenticated customer.
 *
 * @param customerId - authenticated customer ID
 * @returns array of restock alerts
 * @throws {401} if customer not authenticated
 */
export async function listRestockAlerts(customerId: string): Promise<RestockAlert[]> {
  // TODO: Implement with Prisma when DB is authorized.
  // Pattern: prisma.restockAlert.findMany({ where: { customerId } })
  return [];
}

/**
 * Mark an alert as notified.
 * Increments timesNotified and sets dateNotified.
 * Idempotent: calling multiple times just updates the timestamp.
 *
 * @param alertId - the alert ID
 * @returns the updated alert
 * @throws {404} if alert not found
 * @throws {401} if customer not authenticated (ownership check)
 */
export async function markAlertNotified(alertId: string): Promise<RestockAlert> {
  // TODO: Implement with Prisma when DB is authorized.
  // Pattern:
  // 1. Prisma: prisma.restockAlert.update({ where: { id: alertId }, data: { timesNotified: { increment: 1 }, dateNotified: new Date() } })
  // 2. Return updated alert
  throw new Error('Service stub: implement when DB authorized');
}

/**
 * Check if a product/variant is eligible for a restock alert.
 * Eligibility depends on: product active, has inventory, not archived,
 * and the customer hasn't already been notified too recently.
 *
 * @param productIdOrVariantId - product or variant ID to check
 * @returns eligibility result
 */
export async function checkAlertEligibility(
  productIdOrVariantId: string
): Promise<AlertEligibility> {
  // TODO: Implement with Prisma when DB is authorized.
  // Pattern:
  // 1. Check product.isActive, collection.isActive if applicable
  // 2. Check inventory.quantityOnHand > 0 or backorder allowed
  // 3. Check customer's recent alert history (idempotency)
  // 4. Return eligibility
  // For now, return not eligible.
  return { eligible: false, reason: 'Verifica├º├úo de elegibilidade n├úo implementada' };
}
