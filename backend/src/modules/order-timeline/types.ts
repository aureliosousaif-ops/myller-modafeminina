/// Types and interfaces for the Order Tracking feature.
// Implements a timeline for order states, adapted to the existing flow.
// Uses existing OrderStatus enum and Order model.

import { z } from 'zod';

// -- Existing OrderStatus enum (from schema.prisma) --
// export type OrderStatus = 'DRAFT' | 'AWAITING_SHIPPING' | 'PENDING' | 'CONFIRMED' | 'PAID' | 'PICKING' | 'SHIPPED' | 'DELIVERED' | 'CANCELED' | 'PAYMENT_REVIEW';

// -- Order timeline states (adapted from the existing enum) --
export type OrderTimelineState =
  | 'Pedido criado'
  | 'Aguardando pagamento'
  | 'Pagamento confirmado'
  | 'Em prepara├º├úo'
  | 'Enviado'
  | 'Em tr├ónsito'
  | 'Entregue'
  | 'Cancelado'
  | 'Reembolsado'
  | 'Pagamento em revis├úo';

// -- State transition rules (valid transitions) --
// From -> To allowed transitions
// DRAFT -> AWAITING_SHIPPING, PENDING
// AWAITING_SHIPPING -> PENDING, CONFIRMED
// PENDING -> CONFIRMED, PAID
// CONFIRMED -> PICKING, PAID
// PICKING -> SHIPPED
// SHIPPED -> DELIVERED
// DELIVERED -> (none, final state)
// CANCELED -> (none, final state)
// PAYMENT_REVIEW -> PENDING, CONFIRMED, FAILED

export type OrderTransition = {
  from: OrderTimelineState;
  to: OrderTimelineState;
  valid: boolean;
  reason?: string;
};

// -- Audit entry for state changes --

export type OrderStateHistoryEntry = {
  id: string;
  orderId: string;
  status: OrderTimelineState;
  previousStatus: OrderTimelineState;
  changedBy: 'ADMIN' | 'CUSTOMER' | 'SYSTEM';
  changedAt: Date;
  note?: string; // optional observation
  trackingCode?: string; // when shipping code is added
};

// -- Filters for querying order history --

export type OrderHistoryFilters = {
  status?: OrderTimelineState;
  customerId?: string;
  dateFrom?: Date;
  dateTo?: Date;
  channel?: 'WHATSAPP' | 'WEB';
};
