import type { Request, Response, NextFunction } from 'express';
import type { AdminAuthContext } from './require-admin.js';

export type AdminRoleName = AdminAuthContext['role'];

export function requireAdminRoles(...roles: AdminRoleName[]) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const admin = req.admin;
    if (!admin) {
      res.status(401).json({ success: false, error: { code: 'UNAUTHORIZED', message: 'Authentication required.' } });
      return;
    }
    if (!roles.includes(admin.role)) {
      res.status(403).json({ success: false, error: { code: 'FORBIDDEN', message: 'Insufficient permissions.' } });
      return;
    }
    next();
  };
}

// Permission map (explicit)
// OWNER: full control
// ADMIN: administrative operations (products/stock/dashboard/orders/users per policy) 
// MANAGER: operational (dashboard/products/stock/orders) but no admin-user management
// OPERATOR: legacy/limited - no access to new admin panel endpoints by default
export const ADMIN_PANEL_ROLES: AdminRoleName[] = ['OWNER', 'ADMIN', 'MANAGER'];
export const ADMIN_MANAGE_USERS_ROLES: AdminRoleName[] = ['OWNER', 'ADMIN'];
