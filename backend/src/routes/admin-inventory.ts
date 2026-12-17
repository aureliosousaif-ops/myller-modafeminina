import { Router, type Request, type Response } from 'express';
import { getPrisma } from '../database/prisma.js';
import { requireAdmin } from '../middlewares/require-admin.js';
import { requirePermission } from '../middlewares/require-permission.js';
import { requireTrustedOrigin } from '../middlewares/require-trusted-origin.js';
import type { Prisma, InventoryMovementType } from '../generated/prisma/client.js';

export const adminInventoryRouter = Router();
adminInventoryRouter.use(requireAdmin);
adminInventoryRouter.use(requireTrustedOrigin);

const MOVEMENT_TYPES = ['IN', 'OUT', 'ADJUSTMENT_IN', 'ADJUSTMENT_OUT'] as const;
type ManualMovementType = (typeof MOVEMENT_TYPES)[number];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
function asString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}
function asInt(value: unknown): number | null {
  return typeof value === 'number' && Number.isInteger(value) ? value : null;
}
function badRequest(res: Response, message: string, code = 'INVALID_INPUT') {
  return res.status(400).json({ success: false, error: { code, message } });
}
function serverError(res: Response) {
  return res.status(500).json({ success: false, error: { code: 'INTERNAL_ERROR', message: 'Internal server error.' } });
}

adminInventoryRouter.get('/inventory', requirePermission('inventory:read'), async (req: Request, res: Response) => {
  try {
    const prisma = getPrisma();
    const pageRaw = Number(req.query.page);
    const pageSizeRaw = Number(req.query.pageSize);
    const page = Number.isFinite(pageRaw) && pageRaw > 0 ? Math.floor(pageRaw) : 1;
    const pageSize = Number.isFinite(pageSizeRaw) && pageSizeRaw > 0 ? Math.min(100, Math.floor(pageSizeRaw)) : 20;
    const skip = (page - 1) * pageSize;
    const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
    const lowStock = req.query.lowStock === 'true';

    const where: Prisma.ProductVariantWhereInput = {};
    if (q) {
      where.OR = [
        { product: { name: { contains: q, mode: 'insensitive' } } },
        { product: { slug: { contains: q, mode: 'insensitive' } } },
        { size: { label: { contains: q, mode: 'insensitive' } } },
      ];
    }

    const [total, items] = await Promise.all([
      prisma.productVariant.count({ where }),
      prisma.productVariant.findMany({
        where,
        skip,
        take: pageSize,
        orderBy: [{ product: { updatedAt: 'desc' } }, { size: { sortOrder: 'asc' } }],
        include: {
          product: { select: { id: true, name: true, slug: true, isActive: true } },
          size: { select: { id: true, label: true, sortOrder: true } },
          inventory: true,
        },
      }),
    ]);

    const mapped = items.map((v) => {
      const onHand = v.inventory?.quantityOnHand ?? 0;
      const reserved = v.inventory?.quantityReserved ?? 0;
      const available = onHand - reserved;
      return {
        variantId: v.id,
        productId: v.productId,
        productName: v.product.name,
        productSlug: v.product.slug,
        productIsActive: v.product.isActive,
        sizeId: v.sizeId,
        sizeLabel: v.size.label,
        isActive: v.isActive,
        quantityOnHand: onHand,
        quantityReserved: reserved,
        quantityAvailable: available,
        minStock: v.inventory?.minStock ?? 0,
        lowStock: available <= (v.inventory?.minStock ?? 0),
      };
    });

    const filtered = lowStock ? mapped.filter((m) => m.lowStock) : mapped;

    return res.json({
      success: true,
      data: {
        items: filtered,
        pagination: { page, pageSize, total, totalPages: Math.max(1, Math.ceil(total / pageSize)) },
      },
    });
  } catch {
    return serverError(res);
  }
});

adminInventoryRouter.get('/inventory/movements', requirePermission('inventory:read'), async (req: Request, res: Response) => {
  try {
    const prisma = getPrisma();
    const pageRaw = Number(req.query.page);
    const pageSizeRaw = Number(req.query.pageSize);
    const page = Number.isFinite(pageRaw) && pageRaw > 0 ? Math.floor(pageRaw) : 1;
    const pageSize = Number.isFinite(pageSizeRaw) && pageSizeRaw > 0 ? Math.min(100, Math.floor(pageSizeRaw)) : 20;
    const skip = (page - 1) * pageSize;
    const variantId = typeof req.query.variantId === 'string' ? req.query.variantId : undefined;
    const where: Prisma.InventoryMovementWhereInput = {};
    if (variantId) where.variantId = variantId;

    const [total, items] = await Promise.all([
      prisma.inventoryMovement.count({ where }),
      prisma.inventoryMovement.findMany({
        where,
        skip,
        take: pageSize,
        orderBy: { createdAt: 'desc' },
        include: {
          variant: { include: { product: { select: { id: true, name: true } }, size: { select: { label: true } } } },
          createdByAdmin: { select: { id: true, name: true, email: true } },
        },
      }),
    ]);

    return res.json({
      success: true,
      data: {
        items,
        pagination: { page, pageSize, total, totalPages: Math.max(1, Math.ceil(total / pageSize)) },
      },
    });
  } catch {
    return serverError(res);
  }
});

adminInventoryRouter.post('/inventory/movements', requirePermission('inventory:write'), async (req: Request, res: Response) => {
  try {
    const prisma = getPrisma();
    const body: unknown = req.body;
    if (!isRecord(body)) return badRequest(res, 'Invalid payload.');
    const variantId = asString(body.variantId);
    const type = asString(body.type);
    const quantity = asInt(body.quantity);
    const reason = asString(body.reason);
    const minStock = asInt(body.minStock);

    if (!variantId) return badRequest(res, 'variantId is required.');
    if (!type || !(MOVEMENT_TYPES as readonly string[]).includes(type)) return badRequest(res, 'Invalid movement type.');
    if (quantity === null || quantity <= 0) return badRequest(res, 'quantity must be a positive integer.');
    if ((type === 'ADJUSTMENT_IN' || type === 'ADJUSTMENT_OUT') && !reason) {
      return badRequest(res, 'reason is required for adjustments.');
    }

    const movementType = type as ManualMovementType;
    const adminId = (req as Request & { admin?: { id?: string } }).admin?.id ?? null;

    const result = await prisma.$transaction(async (tx) => {
      const variant = await tx.productVariant.findUnique({
        where: { id: variantId },
        include: { inventory: true, product: { select: { id: true, name: true } }, size: { select: { label: true } } },
      });
      if (!variant) return { error: 'NOT_FOUND' as const };

      let inv = variant.inventory;
      if (!inv) {
        inv = await tx.inventory.create({
          data: { variantId, quantityOnHand: 0, quantityReserved: 0, minStock: minStock ?? 0 },
        });
      } else if (minStock !== null && minStock >= 0) {
        inv = await tx.inventory.update({ where: { id: inv.id }, data: { minStock } });
      }

      const delta = (movementType === 'IN' || movementType === 'ADJUSTMENT_IN') ? quantity : -quantity;
      const nextOnHand = inv.quantityOnHand + delta;
      const nextReserved = inv.quantityReserved;
      if (nextOnHand < 0) return { error: 'NEGATIVE_STOCK' as const };
      if (nextOnHand < nextReserved) return { error: 'BELOW_RESERVED' as const };

      const updatedInv = await tx.inventory.update({
        where: { id: inv.id },
        data: { quantityOnHand: nextOnHand },
      });

      const movement = await tx.inventoryMovement.create({
        data: {
          variantId,
          type: movementType as InventoryMovementType,
          quantity,
          reason: reason ?? null,
          createdByAdminUserId: adminId,
        },
      });

      return { error: null as null, updatedInv, movement, variant };
    });

    if (result.error === 'NOT_FOUND') return res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Variant not found.' } });
    if (result.error === 'NEGATIVE_STOCK') return res.status(409).json({ success: false, error: { code: 'NEGATIVE_STOCK', message: 'Stock cannot become negative.' } });
    if (result.error === 'BELOW_RESERVED') return res.status(409).json({ success: false, error: { code: 'BELOW_RESERVED', message: 'On-hand stock cannot go below reserved quantity.' } });

    return res.status(201).json({ success: true, data: { movement: result.movement, inventory: result.updatedInv } });
  } catch {
    return serverError(res);
  }
});
