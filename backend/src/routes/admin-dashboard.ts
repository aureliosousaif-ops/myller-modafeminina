import { Router } from 'express';
import { getPrisma } from '../database/prisma.js';
import { requireAdmin } from '../middlewares/require-admin.js';
import { ADMIN_PANEL_ROLES, requireAdminRoles } from '../middlewares/require-admin-role.js';

export const adminDashboardRouter = Router();

adminDashboardRouter.use(requireAdmin, requireAdminRoles(...ADMIN_PANEL_ROLES));

adminDashboardRouter.get('/dashboard/summary', async (_req, res, next) => {
  try {
    const prisma = getPrisma();
    const since7d = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
    const [
      totalProducts,
      activeProducts,
      totalOrders,
      pendingPaymentOrders,
      paidAgg,
      recentOrdersCount,
      inventoryAgg,
      lowStockRows,
      outOfStockRows,
      recentMovementsCount,
      movementInAgg,
      movementOutAgg,
    ] = await Promise.all([
      prisma.product.count(),
      prisma.product.count({ where: { isActive: true } }),
      prisma.order.count(),
      prisma.order.count({ where: { paymentStatus: 'PENDING' } }),
      prisma.order.aggregate({ where: { paymentStatus: 'PAID', totalCents: { not: null } }, _sum: { totalCents: true } }),
      prisma.order.count({ where: { createdAt: { gte: since7d } } }),
      prisma.inventory.aggregate({ _sum: { quantityOnHand: true, quantityReserved: true } }),
      prisma.$queryRaw<Array<{ count: bigint }>>`SELECT COUNT(*)::bigint as count FROM inventory WHERE (quantity_on_hand - quantity_reserved) <= min_stock AND (quantity_on_hand - quantity_reserved) > 0`,
      prisma.$queryRaw<Array<{ count: bigint }>>`SELECT COUNT(*)::bigint as count FROM inventory WHERE (quantity_on_hand - quantity_reserved) <= 0`,
      prisma.inventoryMovement.count({ where: { createdAt: { gte: since7d } } }),
      prisma.inventoryMovement.aggregate({ where: { createdAt: { gte: since7d }, type: { in: ['IN', 'ADJUSTMENT_IN', 'RELEASE'] } }, _sum: { quantity: true } }),
      prisma.inventoryMovement.aggregate({ where: { createdAt: { gte: since7d }, type: { in: ['OUT', 'ADJUSTMENT_OUT', 'RESERVE'] } }, _sum: { quantity: true } }),
    ]);

    const lowStockCount = Number(lowStockRows[0]?.count ?? 0);
    const outOfStockCount = Number(outOfStockRows[0]?.count ?? 0);

    res.status(200).json({
      success: true,
      data: {
        totalProducts,
        activeProducts,
        totalOrders,
        pendingPaymentOrders,
        paidRevenueCents: paidAgg._sum.totalCents ?? 0,
        recentOrdersCount,
        availableProducts: activeProducts,
        lowStockCount,
        outOfStockCount,
        totalOnHand: inventoryAgg._sum.quantityOnHand ?? 0,
        totalReserved: inventoryAgg._sum.quantityReserved ?? 0,
        recentMovementsCount,
        movementsInLast7d: movementInAgg._sum.quantity ?? 0,
        movementsOutLast7d: movementOutAgg._sum.quantity ?? 0,
      },
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : '';
    if (message.includes('DATABASE_URL')) {
      res.status(503).json({
        success: false,
        error: { code: 'SERVICE_UNAVAILABLE', message: 'Database is not available. Dashboard data cannot be loaded.' },
      });
      return;
    }
    next(err);
  }
});

adminDashboardRouter.get('/dashboard/recent-orders', async (req, res, next) => {
  try {
    const prisma = getPrisma();
    const pageRaw = typeof req.query.page === 'string' ? Number(req.query.page) : 1;
    const pageSizeRaw = typeof req.query.pageSize === 'string' ? Number(req.query.pageSize) : 10;
    const page = Number.isFinite(pageRaw) && pageRaw > 0 ? Math.floor(pageRaw) : 1;
    const pageSize = Number.isFinite(pageSizeRaw) && pageSizeRaw > 0 ? Math.min(50, Math.floor(pageSizeRaw)) : 10;
    const skip = (page - 1) * pageSize;

    const [total, items] = await Promise.all([
      prisma.order.count(),
      prisma.order.findMany({
        orderBy: { createdAt: 'desc' },
        skip,
        take: pageSize,
        select: {
          id: true,
          code: true,
          status: true,
          paymentStatus: true,
          channel: true,
          currency: true,
          totalCents: true,
          createdAt: true,
          _count: { select: { items: true } },
        },
      }),
    ]);

    res.status(200).json({
      success: true,
      data: {
        items: items.map((o) => ({
          id: o.id,
          code: o.code,
          status: o.status,
          paymentStatus: o.paymentStatus,
          channel: o.channel,
          currency: o.currency,
          totalCents: o.totalCents,
          itemsCount: o._count.items,
          createdAt: o.createdAt,
        })),
        pagination: {
          page,
          pageSize,
          total,
          totalPages: Math.max(1, Math.ceil(total / pageSize)),
        },
      },
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : '';
    if (message.includes('DATABASE_URL')) {
      res.status(503).json({
        success: false,
        error: { code: 'SERVICE_UNAVAILABLE', message: 'Database is not available. Dashboard data cannot be loaded.' },
      });
      return;
    }
    next(err);
  }
});
