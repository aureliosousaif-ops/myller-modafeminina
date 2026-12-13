/// Types and interfaces for the Customer Ranking feature.
// Administrative indicators: orders paid, total value, average ticket, last purchase,
// purchases by period, and acquisition channel when available.

import { z } from 'zod';

// -- Domain types for ranking metrics --

export type CustomerRankingMetrics = {
  customerId: string;
  fullName: string;
  email: string;
  phone?: string;
  paidOrdersCount: number; // quantity of paid orders (not cancelled)
  totalPaidCents: number; // sum of effectively paid amounts (excluding refunds)
  averageTicketCents: number; // totalPaidCents / paidOrdersCount, 0 if no orders
  lastPurchaseAt?: Date; // date of most recent delivered/order paid purchase
  purchasesLast30Days: number; // count of paid orders in the last 30 days
  purchasesLast12Months: number; // count of paid orders in the last 12 months
  acquisitionChannel: 'WEB' | 'WHATSAPP' | 'OTHER'; // channel of first purchase
  firstPurchaseAt: Date; // date of the first paid purchase
  lifetimeValueCents: number; // same as totalPaidCents (clarification)
  marginEstimatedCents?: number; // optional, if cost data available;
};

export type CustomerRankingFilters = {
  channel?: 'WEB' | 'WHATSAPP' | 'OTHER';
  periodStart?: Date;
  periodEnd?: Date;
  minOrders?: number;
  minValueCents?: number;
};

// -- Zod validation schemas --

export const customerRankingFiltersSchema = z.object({
  channel: z.enum(['WEB', 'WHATSAPP', 'OTHER']).optional(),
  periodStart: z.date().optional(),
  periodEnd: z.date().optional(),
  minOrders: z.number().int().min(1).optional(),
  minValueCents: z.number().int().min(1).optional(),
});

export type CustomerRankingFiltersValidation = z.infer<typeof customerRankingFiltersSchema>;
