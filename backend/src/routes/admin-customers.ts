import { Router } from 'express';
import { getPrisma } from '../database/prisma.js';
import { requireAdmin } from '../middlewares/require-admin.js';
import { ADMIN_PANEL_ROLES, requireAdminRoles } from '../middlewares/require-admin-role.js';

export const adminCustomersRouter = Router();
adminCustomersRouter.use(requireAdmin, requireAdminRoles(...ADMIN_PANEL_ROLES));

adminCustomersRouter.get('/customers', async (req, res, next) => {
  try {
    const prisma = getPrisma();
    const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
    const where: any = {};
    if (q) where.OR = [{ fullName: { contains: q, mode: 'insensitive' } }, { email: { contains: q, mode: 'insensitive' } }, { phone: { contains: q, mode: 'insensitive' } }];
    const items = await prisma.customer.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      take: 100,
      select: { id:true, fullName:true, email:true, phone:true, isActive:true, createdAt:true, passwordHash:true, _count:{ select:{ orders:true, addresses:true } } },
    });
    res.status(200).json({ success: true, data: { items: items.map((c) => ({ id:c.id, fullName:c.fullName, email:c.email, phone:c.phone, isActive:c.isActive, createdAt:c.createdAt, hasPassword: !!c.passwordHash, ordersCount:c._count.orders, addressesCount:c._count.addresses })) } });
  } catch (err) { next(err); }
});
