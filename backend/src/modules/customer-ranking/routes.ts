/// Express routes for the Customer Ranking feature.
// Administrative routes for customer metrics analysis.

import { Router } from 'express';
import {
  getCustomerRanking,
  listCustomersRanking,
  validateRankingCalculations,
} from '../modules/customer-ranking.js';
import {
  validateCustomerRankingFilters,
} from '../modules/customer-ranking.js';
import { requireAuth, requireAdmin } from '../middlewares.js';

const router = Router();

// -- Admin routes (OWNER/ADMIN) --

/**
 * GET /api/customers/ranking/:customerId - Get ranking metrics for a specific customer.
 */
router.get(
  '/:customerId',
  requireAuth,
  requireAdmin,
  (req: import('express').Request, res: import('express').Response) => {
    return getCustomerRanking(req.params.customerId);
  }
);

/**
 * GET /api/customers/ranking - List customers with ranking metrics.
 * Query params: channel, periodStart, periodEnd, minOrders, minValue
 */
router.get(
  '/',
  requireAuth,
  requireAdmin,
  (req: import('express').Request, res: import('express').Response) => {
    // Parse query params manually instead of using validators middleware
    const channel = (req.query.channel as 'WEB' | 'WHATSAPP' | 'OTHER' | undefined);
    const periodStart = req.query.periodStart 
      ? new Date(req.query.periodStart as string) 
      : undefined;
    const periodEnd = req.query.periodEnd 
      ? new Date(req.query.periodEnd as string) 
      : undefined;
    const minOrders = req.query.minOrders 
      ? Number(req.query.minOrders) 
      : undefined;
    const minValueCents = req.query.minValueCents 
      ? Number(req.query.minValueCents) 
      : undefined;

    return listCustomersRanking(
      { channel, periodStart, periodEnd, minOrders, minValueCents },
      req.query.page as number | undefined,
      req.query.pageSize as number | undefined
    );
  }
);

/**
 * POST /api/customers/ranking/validate-calculations - Validate ranking math.
 * Body: { orders: any[] }
 */
router.post(
  '/validate-calculations',
  requireAuth,
  requireAdmin,
  (req: import('express').Request, res: import('express').Response) => {
    const result = validateRankingCalculations(req.body.orders);
    res.status(200).json(result);
  }
);

export default router;
