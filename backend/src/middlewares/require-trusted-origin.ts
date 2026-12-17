import type { Request, Response, NextFunction } from 'express';
import { isTrustedOrigin } from '../shared/security/session.js';

const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

export function requireTrustedOrigin(req: Request, res: Response, next: NextFunction): void {
  if (!MUTATING_METHODS.has(req.method.toUpperCase())) {
    next();
    return;
  }
  if (isTrustedOrigin(req)) {
    next();
    return;
  }
  res.status(403).json({
    success: false,
    error: { code: 'FORBIDDEN', message: 'Invalid request origin.' },
  });
}
