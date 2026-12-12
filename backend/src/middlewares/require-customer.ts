import type { Request, Response, NextFunction } from 'express';
import { getPrisma } from '../database/prisma.js';
import { getCustomerSessionTokenFromRequest, verifyCustomerSessionToken } from '../shared/security/customer-session.js';

export type CustomerAuthContext = {
  id: string;
  email: string;
  fullName: string;
  sessionVersion: number;
};

declare global {
  namespace Express {
    interface Request {
      customer?: CustomerAuthContext;
    }
  }
}

type OptionalCustomerResult =
  | { state: 'none' }
  | { state: 'invalid' }
  | { state: 'authenticated'; customer: CustomerAuthContext }
  | { state: 'infra_error' };

export async function resolveOptionalCustomer(req: Request): Promise<CustomerAuthContext | null> {
  const result = await inspectOptionalCustomer(req);
  if (result.state === 'authenticated') return result.customer;
  if (result.state === 'infra_error') {
    throw Object.assign(new Error('CUSTOMER_SESSION_INFRA_ERROR'), { code: 'CUSTOMER_SESSION_INFRA_ERROR' });
  }
  return null;
}

export async function inspectOptionalCustomer(req: Request): Promise<OptionalCustomerResult> {
  try {
    const token = getCustomerSessionTokenFromRequest(req);
    if (!token) return { state: 'none' };
    const payload = await verifyCustomerSessionToken(token);
    if (!payload) return { state: 'invalid' };
    const prisma = getPrisma();
    const customer = await prisma.customer.findUnique({
      where: { id: payload.sub },
      select: { id: true, email: true, fullName: true, isActive: true, passwordHash: true, sessionVersion: true },
    });
    if (!customer || !customer.isActive || !customer.passwordHash || !customer.email) return { state: 'invalid' };
    if ((customer.sessionVersion ?? 0) !== (payload.sv ?? 0)) return { state: 'invalid' };
    return { state: 'authenticated', customer: { id: customer.id, email: customer.email, fullName: customer.fullName, sessionVersion: customer.sessionVersion ?? 0 } };
  } catch (err) {
    const message = err instanceof Error ? err.message : '';
    if (message.includes('DATABASE_URL') || message.includes('ADMIN_SESSION_SECRET') || message.includes('CUSTOMER_SESSION_INFRA_ERROR')) {
      return { state: 'infra_error' };
    }
    // Unknown infra failure: fail safe for linkage (do not guess identity).
    return { state: 'infra_error' };
  }
}

export async function requireCustomer(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const result = await inspectOptionalCustomer(req);
    if (result.state === 'authenticated') {
      req.customer = result.customer;
      next();
      return;
    }
    if (result.state === 'infra_error') {
      res.status(503).json({ success: false, error: { code: 'SERVICE_UNAVAILABLE', message: 'Customer service is temporarily unavailable.' } });
      return;
    }
    res.status(401).json({ success: false, error: { code: 'UNAUTHORIZED', message: 'Authentication required.' } });
  } catch (err) {
    next(err);
  }
}
