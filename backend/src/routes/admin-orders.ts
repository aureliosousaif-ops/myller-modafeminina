import { Router } from 'express';
import { z } from 'zod';
import { getPrisma } from '../database/prisma.js';
import { requireAdmin } from '../middlewares/require-admin.js';
import { ADMIN_PANEL_ROLES, requireAdminRoles } from '../middlewares/require-admin-role.js';
import { isTrustedOrigin } from '../shared/security/session.js';

export const adminOrdersRouter = Router();
adminOrdersRouter.use(requireAdmin, requireAdminRoles(...ADMIN_PANEL_ROLES));

function ensureTrustedOrigin(req: any, res: any): boolean {
  if (isTrustedOrigin(req)) return true;
  res.status(403).json({ success: false, error: { code: 'FORBIDDEN', message: 'Invalid request origin.' } });
  return false;
}

adminOrdersRouter.get('/orders', async (req, res, next) => {
  try {
    const prisma = getPrisma();
    const status = typeof req.query.status === 'string' ? req.query.status.trim().toUpperCase() : '';
    const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
    const where: any = {};
    if (status) where.status = status;
    if (q) where.OR = [{ code: { contains: q, mode: 'insensitive' } }, { customerNameSnapshot: { contains: q, mode: 'insensitive' } }, { customerEmailSnapshot: { contains: q, mode: 'insensitive' } }];
    const items = await prisma.order.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      take: 100,
      select: { id:true, code:true, status:true, paymentStatus:true, totalCents:true, subtotalCents:true, shippingCents:true, createdAt:true, customerNameSnapshot:true, customerEmailSnapshot:true, shippingCity:true, shippingState:true, trackingCode:true, _count:{ select:{ items:true } } },
    });
    res.status(200).json({ success: true, data: { items: items.map((o) => ({ ...o, itemsCount: o._count.items, _count: undefined })) } });
  } catch (err) { next(err); }
});

adminOrdersRouter.get('/orders/:id', async (req, res, next) => {
  try {
    const prisma = getPrisma();
    const order = await prisma.order.findUnique({
      where: { id: String(req.params.id) },
      include: { items: { orderBy: { createdAt: 'asc' } }, payments: { orderBy: { createdAt: 'desc' }, take: 10 }, customer: { select: { id: true, fullName: true, email: true, phone: true } } },
    });
    if (!order) { res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Pedido não encontrado.' } }); return; }
    res.status(200).json({ success: true, data: { order } });
  } catch (err) { next(err); }
});

const statusSchema = z.object({
  status: z.enum(['DRAFT','AWAITING_SHIPPING','PENDING','CONFIRMED','PAID','PICKING','SHIPPED','DELIVERED','CANCELED','PAYMENT_REVIEW']),
  trackingCode: z.string().trim().max(120).optional().nullable(),
  shippingServiceName: z.string().trim().max(120).optional().nullable(),
  adminNote: z.string().trim().max(500).optional().nullable(),
});

adminOrdersRouter.patch('/orders/:id/status', async (req: any, res, next) => {
  try {
    if (!ensureTrustedOrigin(req, res)) return;
    const parsed = statusSchema.safeParse(req.body);
    if (!parsed.success) { res.status(400).json({ success: false, error: { code: 'INVALID_INPUT', message: 'Dados inválidos.' } }); return; }
    const prisma = getPrisma();
    const existing = await prisma.order.findUnique({ where: { id: String(req.params.id) }, select: { id: true } });
    if (!existing) { res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Pedido não encontrado.' } }); return; }
    const data = parsed.data;
    const order = await prisma.order.update({
      where: { id: existing.id },
      data: {
        status: data.status as any,
        ...(data.trackingCode !== undefined ? { trackingCode: data.trackingCode || null } : {}),
        ...(data.shippingServiceName !== undefined ? { shippingServiceName: data.shippingServiceName || null } : {}),
        ...(data.adminNote !== undefined ? { adminNote: data.adminNote || null } : {}),
      },
      select: { id:true, code:true, status:true, trackingCode:true, shippingServiceName:true, adminNote:true },
    });
    res.status(200).json({ success: true, data: { order } });
  } catch (err) { next(err); }
});
