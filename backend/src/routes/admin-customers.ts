import { Router, type Request, type Response } from 'express';
import { getPrisma } from '../database/prisma.js';
import { requireAdmin } from '../middlewares/require-admin.js';
import { requirePermission } from '../middlewares/require-permission.js';
import { requireTrustedOrigin } from '../middlewares/require-trusted-origin.js';
import type { Prisma } from '../generated/prisma/client.js';

export const adminCustomersRouter = Router();
adminCustomersRouter.use(requireAdmin);
adminCustomersRouter.use(requireTrustedOrigin);

function serverError(res: Response) {
  return res.status(500).json({ success: false, error: { code: 'INTERNAL_ERROR', message: 'Internal server error.' } });
}

adminCustomersRouter.get('/customers', requirePermission('customers:read'), async (req: Request, res: Response) => {
  try {
    const prisma = getPrisma();
    const pageRaw = Number(req.query.page);
    const pageSizeRaw = Number(req.query.pageSize);
    const page = Number.isFinite(pageRaw) && pageRaw > 0 ? Math.floor(pageRaw) : 1;
    const pageSize = Number.isFinite(pageSizeRaw) && pageSizeRaw > 0 ? Math.min(100, Math.floor(pageSizeRaw)) : 20;
    const skip = (page - 1) * pageSize;
    const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
    const where: Prisma.CustomerWhereInput = {};
    if (q) {
      where.OR = [
        { fullName: { contains: q, mode: 'insensitive' } },
        { email: { contains: q, mode: 'insensitive' } },
        { phone: { contains: q, mode: 'insensitive' } },
      ];
    }

    const [total, items] = await Promise.all([
      prisma.customer.count({ where }),
      prisma.customer.findMany({
        where,
        skip,
        take: pageSize,
        orderBy: { createdAt: 'desc' },
        include: { _count: { select: { orders: true, addresses: true } } },
      }),
    ]);

    // No sensitive fields exposed (model has no password hash); keep it explicit.
    const safe = items.map((c) => ({
      id: c.id,
      fullName: c.fullName,
      email: c.email,
      phone: c.phone,
      isActive: c.isActive,
      createdAt: c.createdAt,
      updatedAt: c.updatedAt,
      ordersCount: c._count.orders,
      addressesCount: c._count.addresses,
    }));

    return res.json({ success: true, data: { items: safe, pagination: { page, pageSize, total, totalPages: Math.max(1, Math.ceil(total / pageSize)) } } });
  } catch {
    return serverError(res);
  }
});

adminCustomersRouter.get('/customers/:id', requirePermission('customers:read'), async (req: Request, res: Response) => {
  try {
    const prisma = getPrisma();
    const id = String(req.params.id || '');
    const customer = await prisma.customer.findUnique({
      where: { id },
      include: {
        addresses: { orderBy: { createdAt: 'desc' } },
        orders: {
          orderBy: { createdAt: 'desc' },
          take: 20,
          select: { id: true, code: true, status: true, paymentStatus: true, totalCents: true, createdAt: true, channel: true },
        },
        _count: { select: { orders: true, addresses: true } },
      },
    });
    if (!customer) return res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Customer not found.' } });
    return res.json({ success: true, data: customer });
  } catch {
    return serverError(res);
  }
});
