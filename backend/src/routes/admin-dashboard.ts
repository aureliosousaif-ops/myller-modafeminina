import { Router } from "express";
import { getPrisma } from "../database/prisma.js";
import { requireAdmin } from "../middlewares/require-admin.js";
import { requirePermission } from "../middlewares/require-permission.js";
import { requireTrustedOrigin } from '../middlewares/require-trusted-origin.js';

export const adminDashboardRouter = Router();

adminDashboardRouter.use(requireAdmin);
adminDashboardRouter.use(requireTrustedOrigin);

adminDashboardRouter.get(
  "/dashboard/summary",
  requirePermission("dashboard:view"),
  async (_req, res, next) => {
    try {
      const prisma = getPrisma();
      const since7d = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
      const [
        totalProducts,
        activeProducts,
        totalOrders,
        pendingPaymentOrders,
        paidOrders,
        shippedOrders,
        canceledOrders,
        paidAgg,
        recentOrdersCount,
        totalCustomers,
        lowStockCount,
      ] = await Promise.all([
        prisma.product.count(),
        prisma.product.count({ where: { isActive: true } }),
        prisma.order.count(),
        prisma.order.count({ where: { paymentStatus: "PENDING" } }),
        prisma.order.count({ where: { paymentStatus: "PAID" } }),
        prisma.order.count({ where: { status: "SHIPPED" } }),
        prisma.order.count({ where: { status: "CANCELED" } }),
        prisma.order.aggregate({
          where: { paymentStatus: "PAID", totalCents: { not: null } },
          _sum: { totalCents: true },
        }),
        prisma.order.count({ where: { createdAt: { gte: since7d } } }),
        prisma.customer.count(),
        prisma.inventory.count({ where: { quantityOnHand: { lte: 5 } } }), // proxy; real low-stock uses per-item minStock
      ]);

      res.status(200).json({
        success: true,
        data: {
          totalProducts,
          activeProducts,
          totalOrders,
          pendingPaymentOrders,
          paidOrders,
          shippedOrders,
          canceledOrders,
          paidRevenueCents: paidAgg._sum.totalCents ?? 0,
          recentOrdersCount,
          totalCustomers,
          lowStockCount,
        },
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : "";
      if (message.includes("DATABASE_URL")) {
        res.status(503).json({
          success: false,
          error: {
            code: "SERVICE_UNAVAILABLE",
            message:
              "Database is not available. Dashboard data cannot be loaded.",
          },
        });
        return;
      }
      next(err);
    }
  },
);

adminDashboardRouter.get(
  "/dashboard/recent-orders",
  requirePermission("orders:read:recent"),
  async (req, res, next) => {
    try {
      const prisma = getPrisma();
      const pageRaw =
        typeof req.query.page === "string" ? Number(req.query.page) : 1;
      const pageSizeRaw =
        typeof req.query.pageSize === "string"
          ? Number(req.query.pageSize)
          : 10;
      const page =
        Number.isFinite(pageRaw) && pageRaw > 0 ? Math.floor(pageRaw) : 1;
      const pageSize =
        Number.isFinite(pageSizeRaw) && pageSizeRaw > 0
          ? Math.min(50, Math.floor(pageSizeRaw))
          : 10;
      const skip = (page - 1) * pageSize;

      const [total, items] = await Promise.all([
        prisma.order.count(),
        prisma.order.findMany({
          orderBy: { createdAt: "desc" },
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
      const message = err instanceof Error ? err.message : "";
      if (message.includes("DATABASE_URL")) {
        res.status(503).json({
          success: false,
          error: {
            code: "SERVICE_UNAVAILABLE",
            message:
              "Database is not available. Dashboard data cannot be loaded.",
          },
        });
        return;
      }
      next(err);
    }
  },
);
