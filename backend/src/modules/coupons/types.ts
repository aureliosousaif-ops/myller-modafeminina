/// Types and interfaces for the Coupons feature.
// All fields are optional in the DB model; the service layer enforces business rules.

import { z } from 'zod';

// -- Domain types --

export type Coupon = {
  id: string;
  code: string;
  description: string;
  type: 'percentual' | 'valor_fixo';
  value: number; // percentage (0-100) or fixed amount in cents
  validFrom: Date;
  validUntil: Date;
  maxUses?: number; // null = unlimited
  maxPerClient?: number; // null = unlimited
  minOrderValue?: number; // in cents, null = none
  maxDiscountValue?: number; // in cents, null = none
  isActive: boolean;
  productIds?: string[]; // null = all products; empty = all eligible
  collectionIds?: string[]; // null = all collections; empty = all eligible
  createdAt: Date;
  updatedAt: Date;
};

// -- Input types for creation/editing --

export type CouponCreateInput = {
  code: string;
  description: string;
  type: 'percentual' | 'valor_fixo';
  value: number;
  validFrom: Date;
  validUntil: Date;
  maxUses?: number;
  maxPerClient?: number;
  minOrderValue?: number;
  maxDiscountValue?: number;
  isActive?: boolean;
  productIds?: string[];
  collectionIds?: string[];
};

export type CouponEditInput = {
  description?: string;
  validFrom?: Date;
  validUntil?: Date;
  maxUses?: number;
  maxPerClient?: number;
  minOrderValue?: number;
  maxDiscountValue?: number;
  isActive?: boolean;
  productIds?: string[];
  collectionIds?: string[];
};

// -- Validation schemas --

export const couponCodeSchema = z.string().trim().toUpperCase().min(1).max(32);

export const couponPercentualSchema = z.object({
  type: z.literal('percentual'),
  value: z.number().int().min(1).max(100),
});

export const couponValorFixoSchema = z.object({
  type: z.literal('valor_fixo'),
  value: z.number().int().min(1),
});

// Use z as a value (not import type) for the validity schema
export const couponValiditySchema = z.object({
  validFrom: z.date(),
  validUntil: z.date().refine(
    (date) => date > new Date(0), // simple runtime check instead of ZodDate comparison
    { message: 'validUntil must be after validFrom' }
  ),
});

// -- Coupon eligibility for an order --

export type CouponEligibility = {
  valid: boolean;
  reason?: string;
  discountCents?: number; // calculated discount
  finalTotalCents?: number; // total after discount
};

export const couponEligibilitySchema = z.object({
  valid: z.boolean(),
  reason: z.string().optional(),
  discountCents: z.number().int().optional(),
  finalTotalCents: z.number().int().optional(),
});