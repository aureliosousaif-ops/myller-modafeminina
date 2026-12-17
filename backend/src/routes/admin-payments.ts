import { Router } from "express";
import { z } from "zod";
import { getPrisma } from "../database/prisma.js";
import { requireAdmin } from "../middlewares/require-admin.js";
import { requirePermission } from "../middlewares/require-permission.js";
import { requireTrustedOrigin } from '../middlewares/require-trusted-origin.js';

export const adminPaymentsRouter = Router();
adminPaymentsRouter.use(requireAdmin);
adminPaymentsRouter.use(requireTrustedOrigin);

const listSchema = z.object({
  status: z.enum(["PENDING", "PAID", "FAILED", "REFUNDED", "CANCELED", "EXPIRED"]).optional(),
  method: z.enum(["PIX", "CARD", "OTHER"]).optional(),
  q: z.string().trim().max(120).optional(),
  from: z.string().datetime().optional(),
  to: z.string().datetime().optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
});

adminPaymentsRouter.get("/payments", requirePermission("payments:read"), async (req, res, next) => {
  try {
    const parsed = listSchema.safeParse(req.query);
    if (!parsed.success) return void res.status(400).json({ success: false, error: { code: "INVALID_INPUT", message: "Invalid filters." } });
    const { status, method, q, from, to, page, pageSize } = parsed.data;
    const prisma = getPrisma();
    const where: any = {};
    if (status) where.status = status;
    if (method) where.method = method;
    if (from || to) where.createdAt = { ...(from ? { gte: new Date(from) } : {}), ...(to ? { lte: new Date(to) } : {}) };
    if (q) {
      where.OR = [
        { externalId: { contains: q, mode: "insensitive" } },
        { order: { code: { contains: q, mode: "insensitive" } } },
      ];
    }
    const [total, items] = await Promise.all([
      prisma.payment.count({ where }),
      prisma.payment.findMany({
        where,
        orderBy: { createdAt: "desc" },
        skip: (page - 1) * pageSize,
        take: pageSize,
        select: {
          id: true, orderId: true, provider: true, method: true, status: true, amountCents: true,
          externalId: true, generatedAt: true, expiresAt: true, paidAt: true, createdAt: true, updatedAt: true,
          order: { select: { code: true, paymentStatus: true, status: true, totalCents: true, customer: { select: { fullName: true, email: true } } } },
        },
      }),
    ]);
    res.status(200).json({
      success: true,
      data: {
        items: items.map((p) => {
          const { externalId, ...rest } = p as any;
          return {
            ...rest,
            externalIdMasked: externalId ? `${String(externalId).slice(0, 4)}...${String(externalId).slice(-4)}` : null,
          };
        }),
        pagination: { page, pageSize, total, totalPages: Math.max(1, Math.ceil(total / pageSize)) },
      },
    });
  } catch (err) { next(err); }
});

adminPaymentsRouter.get("/payments/:id", requirePermission("payments:read"), async (req, res, next) => {
  try {
    const prisma = getPrisma();
    const payment = await prisma.payment.findUnique({
      where: { id: String(req.params.id) },
      include: { order: { select: { id: true, code: true, status: true, paymentStatus: true, totalCents: true, customer: { select: { fullName: true, email: true, phone: true } } } } },
    });
    if (!payment) return void res.status(404).json({ success: false, error: { code: "NOT_FOUND", message: "Payment not found." } });
    const metadata = (payment.metadata as any) || {};
    const safeMetadata = {
      mpStatus: metadata?.mp?.status ?? metadata?.mpStatus ?? null,
      mpStatusDetail: metadata?.mp?.statusDetail ?? null,
      providerCreateState: metadata?.providerCreateState ?? null,
      review: metadata?.review ?? null,
      lateApproval: metadata?.lateApproval ?? null,
      reservationMinutes: metadata?.reservationMinutes ?? null,
    };
    res.status(200).json({
      success: true,
      data: {
        payment: {
          id: payment.id, orderId: payment.orderId, provider: payment.provider, method: payment.method, status: payment.status,
          amountCents: payment.amountCents, externalIdMasked: payment.externalId ? `${String(payment.externalId).slice(0,4)}...${String(payment.externalId).slice(-4)}` : null,
          generatedAt: payment.generatedAt, expiresAt: payment.expiresAt, paidAt: payment.paidAt, createdAt: payment.createdAt, updatedAt: payment.updatedAt,
          order: payment.order, metadata: safeMetadata,
        },
      },
    });
  } catch (err) { next(err); }
});
