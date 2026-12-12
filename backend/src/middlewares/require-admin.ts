import type { Request, Response, NextFunction } from 'express';
import { getPrisma } from '../database/prisma.js';
import { getSessionTokenFromRequest, verifyAdminSessionToken } from '../shared/security/session.js';

export type AdminAuthContext = {
  id: string;
  email: string;
  name: string;
  role: 'OWNER' | 'ADMIN' | 'MANAGER' | 'OPERATOR';
  sessionVersion: number;
};

declare global {
  namespace Express {
    interface Request {
      admin?: AdminAuthContext;
    }
  }
}

export async function requireAdmin(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const token = getSessionTokenFromRequest(req);
    if (!token) {
      res.status(401).json({ success: false, error: { code: 'UNAUTHORIZED', message: 'Authentication required.' } });
      return;
    }

    const payload = await verifyAdminSessionToken(token);
    if (!payload) {
      res.status(401).json({ success: false, error: { code: 'UNAUTHORIZED', message: 'Invalid or expired session.' } });
      return;
    }

    const prisma = getPrisma();
    const admin = await prisma.adminUser.findUnique({
      where: { id: payload.sub },
      select: { id: true, email: true, name: true, role: true, isActive: true, sessionVersion: true },
    });

    if (!admin) {
      res.status(401).json({ success: false, error: { code: 'UNAUTHORIZED', message: 'Invalid or expired session.' } });
      return;
    }

    if (!admin.isActive) {
      res.status(403).json({ success: false, error: { code: 'FORBIDDEN', message: 'Admin account is inactive.' } });
      return;
    }
    if ((admin.sessionVersion ?? 0) !== (payload.sv ?? 0)) {
      res.status(401).json({ success: false, error: { code: 'UNAUTHORIZED', message: 'Invalid or expired session.' } });
      return;
    }

    req.admin = { id: admin.id, email: admin.email, name: admin.name, role: admin.role, sessionVersion: admin.sessionVersion ?? 0 };
    next();
  } catch (err) {
    // Never expose internal details (no secret values). If env is missing, fail closed.
    const message = err instanceof Error ? err.message : '';
    if (message.includes('ADMIN_SESSION_SECRET') || message.includes('DATABASE_URL')) {
      res.status(503).json({
        success: false,
        error: { code: 'SERVICE_UNAVAILABLE', message: 'Admin authentication service is temporarily unavailable.' },
      });
      return;
    }
    next(err);
  }
}
