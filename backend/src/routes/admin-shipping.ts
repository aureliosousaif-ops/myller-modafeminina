import { Router } from "express";
import { z } from "zod";
import { getPrisma } from "../database/prisma.js";
import { requireAdmin } from "../middlewares/require-admin.js";
import { requirePermission } from "../middlewares/require-permission.js";
import { requireTrustedOrigin } from "../middlewares/require-trusted-origin.js";

export const adminShippingRouter = Router();
adminShippingRouter.use(requireAdmin);
adminShippingRouter.use(requireTrustedOrigin);

adminShippingRouter.get(
  "/orders/awaiting-shipping",
  requirePermission("orders:read:awaiting-shipping"),
  async (_req, res, next) => {
    try {
      const prisma = getPrisma();
      const orders = await prisma.order.findMany({
        where: { status: "AWAITING_SHIPPING" },
        orderBy: { createdAt: "asc" },
        select: {
          id: true,
          code: true,
          status: true,
          subtotalCents: true,
          shippingCents: true,
          totalCents: true,
          createdAt: true,
          shippingCity: true,
          shippingState: true,
          shippingCep: true,
        },
      });
      res.status(200).json({ success: true, data: { items: orders } });
    } catch (err) {
      const message = err instanceof Error ? err.message : "";
      if (message.includes("DATABASE_URL"))
        return void res.status(503).json({
          success: false,
          error: {
            code: "SERVICE_UNAVAILABLE",
            message: "Database unavailable.",
          },
        });
      next(err);
    }
  },
);

const quoteSchema = z.object({
  shippingCents: z.number().int().min(0).max(1000000),
});

adminShippingRouter.patch(
  "/orders/:id/shipping",
  requirePermission("shipping:quote"),
  async (req: any, res, next) => {
    try {
      // A verificação de role é feita pelo requirePermission acima
      const parsed = quoteSchema.safeParse(req.body);
      if (!parsed.success)
        return void res.status(400).json({
          success: false,
          error: {
            code: "INVALID_INPUT",
            message: "Invalid shipping amount.",
          },
        });
      const prisma = getPrisma();
      const order = await prisma.order.findUnique({
        where: { id: String(req.params.id) },
      });
      if (!order)
        return void res.status(404).json({
          success: false,
          error: { code: "NOT_FOUND", message: "Order not found." },
        });
      if (order.status !== "AWAITING_SHIPPING")
        return void res.status(409).json({
          success: false,
          error: {
            code: "INVALID_STATE",
            message: "Order is not awaiting shipping.",
          },
        });
      const shippingCents = parsed.data.shippingCents;
      const totalCents =
        order.subtotalCents - order.discountCents + shippingCents;
      const updated = await prisma.order.update({
        where: { id: order.id },
        data: {
          shippingCents,
          totalCents,
          status: "PENDING",
          adminNote: `Frete cotado manualmente: R$ ${(shippingCents / 100).toFixed(2)}.`,
        },
        select: {
          id: true,
          code: true,
          status: true,
          shippingCents: true,
          totalCents: true,
        },
      });
      res.status(200).json({ success: true, data: { order: updated } });
    } catch (err) {
      const message = err instanceof Error ? err.message : "";
      if (message.includes("DATABASE_URL"))
        return void res.status(503).json({
          success: false,
          error: {
            code: "SERVICE_UNAVAILABLE",
            message: "Database unavailable.",
          },
        });
      next(err);
    }
  },
);
