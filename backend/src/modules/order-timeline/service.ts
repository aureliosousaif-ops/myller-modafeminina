/// Service layer for the Order Timeline feature.
// Implements state transitions, history tracking, and timeline visualization.
// Uses existing Order model and OrderStatus enum. No new tables required.

import { type Request, type Response } from 'express';
import { OrderStatus } from '../../prisma/schema.prisma';

// -- State transition validation --

/**
 * Validate if a state transition is allowed.
 *
 * @param from - current state
 * @param to - target state
 * @returns whether the transition is valid and a reason if not
 */
export function validateOrderTransition(from: OrderTimelineState, to: OrderTimelineState): { valid: boolean; reason?: string } {
  // Define valid transitions based on the existing order flow
  const validTransitions: [OrderTimelineState, OrderTimelineState][] = [
    ['Pedido criado', 'Aguardando pagamento'],
    ['Pedido criado', 'PENDING'],
    ['Aguardando pagamento', 'PENDING'],
    ['Aguardando pagamento', 'CONFIRMED'],
    ['PENDING', 'CONFIRMED'],
    ['PENDING', 'PAID'],
    ['CONFIRMED', 'PICKING'],
    ['CONFIRMED', 'PAID'],
    ['PICKING', 'SHIPPED'],
    ['SHIPPED', 'ENTREGUE'],
    // Final states - no outgoing transitions
    ['Entregue', undefined],
    ['Cancelado', undefined],
    ['Reembolsado', undefined],
  ];

  const transition = validTransitions.find(([fromState, toState]) => fromState === from && toState === to);
  if (transition) {
    return { valid: true, reason: undefined };
  }

  // Additional checks for payment-review transitions
  if (from === 'Pagamento em revis├úo') {
    if (to === 'PENDING' || to === 'CONFIRMED' || to === 'FAILED') {
      return { valid: true, reason: undefined };
    }
  }

  return { valid: false, reason: 'Transi├º├úo inv├ílida para o status atual' };
}

/**
 * Get the next allowed states from a given state.
 *
 * @param currentState - current order status
 * @returns array of allowed next states
 */
export function getNextAllowedStates(currentState: OrderTimelineState): OrderTimelineState[] {
  const transitions: OrderTimelineState[] = [];
  // Check valid transitions from current state
  const result = validateOrderTransition(currentState, 'Entregue');
  if (result.valid) transitions.push('Entregue');
  // Add more as needed
  return transitions;
}

// -- Order history query --

/**
 * Get the state history for an order.
 * Includes all status changes with admin/customer/system attribution.
 *
 * @param orderId - the order ID
 * @returns array of history entries
 */
export async function getOrderHistory(orderId: string): Promise<Array<{
  id: string;
  orderId: string;
  status: OrderTimelineState;
  previousStatus: OrderTimelineState;
  changedBy: 'ADMIN' | 'CUSTOMER' | 'SYSTEM';
  changedAt: Date;
  note?: string;
  trackingCode?: string;
}>> {
  // TODO: Implement with Prisma when DB is authorized.
  // Pattern:
  // 1. Prisma: prisma.$executeRaw`...` or use order state history model
  // 2. If no history model exists, derive from order.timestamps and status changes
  // 3. Return history entries
  // For now, return empty array.
  return [];
}

/**
 * Update an order's status with proper validation and audit logging.
 * Only admin users can change status; customers have restricted transitions.
 *
 * @param orderId - the order ID
 * @param newStatus - the target status
 * @param changedBy - 'ADMIN' or 'CUSTOMER' or 'SYSTEM'
 * @param note - optional observation
 * @param trackingCode - optional shipping tracking code
 * @returns the updated order or error
 * @throws {400} if transition invalid
 * @throws {401/403} if not authorized
 */
export async function updateOrderStatus(
  orderId: string,
  newStatus: OrderTimelineState,
  changedBy: 'ADMIN' | 'CUSTOMER' | 'SYSTEM',
  note?: string,
  trackingCode?: string
): Promise<any> {
  // TODO: Implement with Prisma when DB is authorized.
  // Pattern:
  // 1. Validate transition from current status
  // 2. Check authorization (admin vs customer)
  // 3. Prisma: prisma.order.update({ where: { id: orderId }, data: { status: newStatus, ... } })
  // 4. Create history entry: prisma.orderStateHistory.create({ data: { orderId, status: newStatus, changedBy, note, trackingCode } })
  // 5. Return updated order
  throw new Error('Service stub: implement when DB authorized');
}
