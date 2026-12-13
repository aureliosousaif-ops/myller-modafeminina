/// Express routes for the Restock Alert feature.
// Follows the same patterns as existing routes (customer-auth).

import { Router } from 'express';
import {
  createRestockAlert,
  listRestockAlerts,
  markAlertNotified,
  checkAlertEligibility,
} from '../modules/restock-alerts.js';
import { validateRestockAlertCreate } from '../modules/restock-alerts.js';
import { validateAlertEligibility } from '../modules/restock-alerts.js';
import { requireAuth } from '../middlewares.js';

const router = Router();

// -- Public routes (customer-auth protected) --

/**
 * POST /api/restock-alerts - Create a new restock alert.
 * Body: { productId?: string, variantId?: string, consentGiven: boolean, notificationMethod: 'email'|'sms'|'app' }
 */
router.post(
  '/',
  requireAuth,
  validateRestockAlertCreate,
  (req: import('express').Request, res: import('express').Response) => {
    return createRestockAlert((req as any).user?.id, req.body as any);
  }
);

/**
 * GET /api/restock-alerts - List all alerts for the authenticated customer.
 */
router.get(
  '/',
  requireAuth,
  (req: import('express').Request, res: import('express').Response) => {
    return listRestockAlerts((req as any).user?.id);
  }
);

/**
 * POST /api/restock-alerts/:id/notified - Mark alert as notified.
 */
router.post(
  '/:id/notified',
  requireAuth,
  (req: import('express').Request, res: import('express').Response) => {
    return markAlertNotified(req.params.id);
  }
);

/**
 * GET /api/restock-alerts/eligible/:productId - Check if a product is eligible for alerts.
 */
router.get(
  '/eligible/:productId',
  requireAuth,
  validateAlertEligibility,
  (req: import('express').Request, res: import('express').Response) => {
    // Eligibility already validated by the validator middleware
    const eligibility = (req as any).eligibility;
    res.status(200).json(eligibility);
  }
);

export default router;
