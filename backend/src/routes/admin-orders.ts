import { Router, type Request, type Response } from 'express';
import { getPrisma } from '../database/prisma.js';
import { requireAdmin } from '../middlewares/require-admin.js';
import { requirePermission } from '../middlewares/require-permission.js';
import { requireTrustedOrigin } from '../middlewares/require-trusted-origin.js';
import type { Prisma, OrderStatus } from '../generated/prisma/client.js';
import { releaseReservation } from './checkout-payments.js';

export const adminOrdersRouter = Router();
adminOrdersRouter.use(requireAdmin);
adminOrdersRouter.use(requireTrustedOrigin);

const ORDER_STATUSES = ['DRAFT','AWAITING_SHIPPING','PENDING','CONFIRMED','PAID','PICKING','SHIPPED','DELIVERED','CANCELED','PAYMENT_REVIEW'] as const;
const ALLOWED_TRANSITIONS: Record<string, readonly string[]> = {
  DRAFT: ['AWAITING_SHIPPING', 'CANCELED'],
  AWAITING_SHIPPING: ['PENDING', 'CANCELED'],
  PENDING: ['CONFIRMED', 'PAID', 'CANCELED', 'PAYMENT_REVIEW'],
  CONFIRMED: ['PAID', 'PICKING', 'CANCELED', 'PAYMENT_REVIEW'],
  PAID: ['PICKING', 'CANCELED'],
  PICKING: ['SHIPPED', 'CANCELED'],
  SHIPPED: ['DELIVERED'],
  DELIVERED: [],
  CANCELED: [],
  PAYMENT_REVIEW: ['PENDING', 'PAID', 'CANCELED'],
};

function badRequest(res: Response, message: string, code = 'INVALID_INPUT') {
  return res.status(400).json({ success: false, error: { code, message } });
}
function serverError(res: Response) {
  return res.status(500).json({ success: false, error: { code: 'INTERNAL_ERROR', message: 'Internal server error.' } });
}

adminOrdersRouter.get('/orders', requirePermission('orders:read'), async (req: Request, res: Response) => {
  try {
    const prisma = getPrisma();
    const pageRaw = Number(req.query.page);
    const pageSizeRaw = Number(req.query.pageSize);
    const page = Number.isFinite(pageRaw) && pageRaw > 0 ? Math.floor(pageRaw) : 1;
    const pageSize = Number.isFinite(pageSizeRaw) && pageSizeRaw > 0 ? Math.min(100, Math.floor(pageSizeRaw)) : 20;
    const skip = (page - 1) * pageSize;
    const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
    const status = typeof req.query.status === 'string' ? req.query.status : '';
    const paymentStatus = typeof req.query.paymentStatus === 'string' ? req.query.paymentStatus : '';

    const where: Prisma.OrderWhereInput = {};
    if (q) {
      where.OR = [
        { code: { contains: q, mode: 'insensitive' } },
        { customer: { fullName: { contains: q, mode: 'insensitive' } } },
        { customer: { email: { contains: q, mode: 'insensitive' } } },
      ];
    }
    if (status && (ORDER_STATUSES as readonly string[]).includes(status)) where.status = status as OrderStatus;
    if (paymentStatus) where.paymentStatus = paymentStatus as any;

    const [total, items] = await Promise.all([
      prisma.order.count({ where }),
      prisma.order.findMany({
        where,
        skip,
        take: pageSize,
        orderBy: { createdAt: 'desc' },
        include: {
          customer: { select: { id: true, fullName: true, email: true, phone: true } },
          _count: { select: { items: true, payments: true } },
        },
      }),
    ]);

    return res.json({ success: true, data: { items, pagination: { page, pageSize, total, totalPages: Math.max(1, Math.ceil(total / pageSize)) } } });
  } catch {
    return serverError(res);
  }
});

adminOrdersRouter.get('/orders/:id', requirePermission('orders:read'), async (req: Request, res: Response) => {
  try {
    const prisma = getPrisma();
    const id = String(req.params.id || '');
    if (!id) return badRequest(res, 'Invalid id.');
    const order = await prisma.order.findUnique({
      where: { id },
      include: {
        customer: true,
        shippingAddress: true,
        items: { include: { product: { select: { id: true, name: true, slug: true } }, variant: { include: { size: true } } } },
        payments: { orderBy: { createdAt: 'desc' } },
        inventoryMovements: { orderBy: { createdAt: 'desc' }, take: 50 },
      },
    });
    if (!order) return res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Order not found.' } });
    return res.json({ success: true, data: order });
  } catch {
    return serverError(res);
  }
});

adminOrdersRouter.patch('/orders/:id/status', requirePermission('orders:update'), async (req: Request, res: Response) => {
  try {
    const prisma = getPrisma();
    const id = String(req.params.id || '');
    const body = req.body as Record<string, unknown>;
    const nextStatus = typeof body?.status === 'string' ? body.status : '';
    const adminNote = typeof body?.adminNote === 'string' ? body.adminNote.trim() : undefined;
    if (!id) return badRequest(res, 'Invalid id.');
    if (!(ORDER_STATUSES as readonly string[]).includes(nextStatus)) return badRequest(res, 'Invalid status.');

    const existing = await prisma.order.findUnique({ where: { id } });
    if (!existing) return res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Order not found.' } });

    const allowed = ALLOWED_TRANSITIONS[existing.status] ?? [];
    if (!allowed.includes(nextStatus)) {
      return res.status(409).json({ success: false, error: { code: 'INVALID_TRANSITION', message: `Cannot transition from ${existing.status} to ${nextStatus}.` } });
    }

    // Do not mark PAID manually without a paid payment record (safety guard) unless already paid.
    if (nextStatus === 'PAID') {
      const paid = await prisma.payment.findFirst({ where: { orderId: id, status: 'PAID' } });
      if (!paid) {
        return res.status(409).json({ success: false, error: { code: 'PAYMENT_NOT_CONFIRMED', message: 'Cannot mark order as PAID without a confirmed PAID payment record.' } });
      }
    }

    // Cancellation: release reservations safely (idempotent). Do not fake refunds.
    if (nextStatus === 'CANCELED') {
      if (existing.paymentStatus === 'PAID') {
        return res.status(409).json({ success: false, error: { code: 'PAID_ORDER_CANCEL_BLOCKED', message: 'Paid order cannot be canceled automatically here without confirmed refund handling.' } });
      }
      const paidPayment = await prisma.payment.findFirst({ where: { orderId: id, status: 'PAID' } });
      if (paidPayment) {
        return res.status(409).json({ success: false, error: { code: 'PAID_ORDER_CANCEL_BLOCKED', message: 'Order has a confirmed PAID payment; refund/cancel must be handled through payment provider flow.' } });
      }
      const payments = await prisma.payment.findMany({
        where: { orderId: id },
        select: { id: true, status: true, createdAt: true },
        orderBy: { createdAt: 'desc' },
      });
      for (const p of payments) {
        // releaseReservation is idempotent and locks payment row; only meaningful when reservations exist.
        await releaseReservation(prisma as unknown as Parameters<typeof releaseReservation>[0], id, p.id, `release:${p.id}:admin_cancel`);
      }
      // If there are no payments but there may be reservations (edge case), do not guess; keep auditable.
    }

    const updated = await prisma.order.update({
      where: { id },
      data: {
        status: nextStatus as OrderStatus,
        ...(adminNote !== undefined ? { adminNote: adminNote || null } : {}),
      },
      include: { customer: { select: { id: true, fullName: true, email: true } } },
    });

    return res.json({ success: true, data: { ...updated, cancellation: nextStatus === 'CANCELED' ? { reservationReleaseAttempted: true } : undefined } });
  } catch {
    return serverError(res);
  }
});
