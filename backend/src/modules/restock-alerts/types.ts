/// Types and interfaces for the Restock Alert feature.
// Customers can request notification when a product/variant returns to stock.
// Uses existing models: customers, products, product_variants, inventory.

import { z } from 'zod';

// -- Domain types --

export type RestockAlert = {
  id: string;
  customerId: string;
  productId?: string; // null if variant-specific
  variantId?: string; // null if product-specific
  contacted: boolean;
  consentGiven: boolean;
  dateRequested: Date;
  dateNotified?: Date; // null if not yet notified
  notificationMethod: 'email' | 'sms' | 'app';
  timesNotified: number; // for idempotency
  createdAt: Date;
  updatedAt: Date;
};

// -- Input types for creating an alert --

export type RestockAlertCreateInput = {
  productId?: string;
  variantId?: string;
  consentGiven: boolean;
  notificationMethod: 'email' | 'sms' | 'app';
};

// -- Validation schemas --

export const restockAlertCreateSchema = z.object({
  productId: z.string().optional(),
  variantId: z.string().optional(),
  // At least one of productId or variantId must be provided
}).refine(
  (data) => data.productId !== undefined || data.variantId !== undefined,
  { message: '├ë necess├írio informar productId ou variantId' }
).refine(
  (data) => !(data.productId !== undefined && data.variantId !== undefined),
  { message: 'Informe apenas productId ou variantId, n├úo os dois' }
).refine(
  (data) => data.consentGiven === true,
  { message: '├ë necess├írio consentimento para recebimento de avisos' }
);

// -- Eligibility check for a restock alert --

export type AlertEligibility = {
  eligible: boolean;
  reason?: string; // why this product/variant isn't eligible
  productName?: string;
  variantLabel?: string; // size/color label
};

export const alertEligibilitySchema = z.object({
  eligible: z.boolean(),
  reason: z.string().optional(),
  productName: z.string().optional(),
  variantLabel: z.string().optional(),
});
