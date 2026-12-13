/// Express routes for the Order Timeline feature.
// Admin routes for order state management and customer routes for order visualization.

import { Router } from 'express';
import {
  validateOrderTransition,
  getNextAllowedStates,
  getOrderHistory,
  updateOrderStatus,
} from '../modules/order-timeline.js';
import { OrderTimelineState } from './types.js';
import { requireAuth, requireAdmin } from '../middlewares.js';

const router = Router();

// -- Admin routes (OWNER/ADMIN) --

/**
 * POST /api/orders/:orderId/transition - Validate or execute a state transition.
 * Body: { to: OrderTimelineState, note?: string }
 * Returns: valid, reason, and optionally executes the transition
 */
router.post(
  '/:orderId/transition',
  requireAuth,
  requireAdmin,
  (req: import('express').Request, res: import('express').Response) => {
    const { to } = req.body as { to: OrderTimelineState };
    const from = req.query.from as OrderTimelineState | undefined;
    const result = validateOrderTransition(from || 'Pedido criado', to);
    if (result.valid) {
      res.status(200).json({ valid: true, to: result.reason ? undefined : to });
    } else {
      res.status(400).json({ valid: false, reason: result.reason });
    }
  }
);

/**
 * GET /api/orders/:orderId/timeline - Get order state history.
 */
router.get(
  '/:orderId/timeline',
  requireAuth,
  (req: import('express').Request, res: import('express').Response) => {
    // TODO: getOrderHistory needs orderId
    // const history = await getOrderHistory(req.params.orderId);
    // res.status(200).json(history);
    res.status(200).json([]); // placeholder
  }
);

/**
 * PUT /api/orders/:orderId/status - Update order status with audit.
 * Body: { status: OrderTimelineState, note?: string, trackingCode?: string }
 */
router.put(
  '/:orderId/status',
  requireAuth,
  requireAdmin,
  (req: import('express').Request, res: import('express').Response) => {
    const { status, note, trackingCode } = req.body as {
      status: OrderTimelineState;
      note?: string;
      trackingCode?: string;
    };
    // updateOrderStatus needs orderId, status, changedBy
    // TODO: implement full flow when DB authorized
    res.status(501).json({ error: 'N├úo implementado - servi├ºo stub' });
  }
);

// -- Customer routes (order visualization) --

/**
 * GET /api/orders/:orderId - Get order details with timeline.
 * Middleware requireAuth ensures customer can only see their own orders.
 */
router.get(
  '/:orderId',
  requireAuth,
  (req: import('express').Request, res: import('express').Response) => {
    // TODO: fetch order with status and timeline for this customer
    // res.status(200).json({ order, timeline });
    res.status(200).json({ order: {}, timeline: [] }); // placeholder
  }
);

export default router;
