import { Router } from 'express';
import { z } from 'zod';
import { getPrisma } from '../database/prisma.js';
import { requireAdmin } from '../middlewares/require-admin.js';
import { ADMIN_PANEL_ROLES, requireAdminRoles } from '../middlewares/require-admin-role.js';
import { isTrustedOrigin } from '../shared/security/session.js';

export const adminStockRouter = Router();
adminStockRouter.use(requireAdmin, requireAdminRoles(...ADMIN_PANEL_ROLES));

function ensureTrustedOrigin(req: any, res: any): boolean {
  if (isTrustedOrigin(req)) return true;
  res.status(403).json({ success: false, error: { code: 'FORBIDDEN', message: 'Invalid request origin.' } });
  return false;
}

adminStockRouter.get('/stock', async (_req, res, next) => {
  try {
    const prisma = getPrisma();
    const items = await prisma.inventory.findMany({
      orderBy: { updatedAt: 'desc' },
      take: 200,
      include: { variant: { include: { product: { select: { id: true, name: true, externalKey: true, isActive: true } }, size: { select: { id: true, label: true } } } } },
    });
    const mapped = items.map((i) => ({
      id: i.id,
      variantId: i.variantId,
      productName: i.variant.product.name,
      externalKey: i.variant.product.externalKey,
      size: i.variant.size.label,
      quantityOnHand: i.quantityOnHand,
      quantityReserved: i.quantityReserved,
      available: i.quantityOnHand - i.quantityReserved,
      minStock: i.minStock,
      lowStock: (i.quantityOnHand - i.quantityReserved) <= i.minStock,
      isActive: i.variant.product.isActive,
      updatedAt: i.updatedAt,
    }));
    res.status(200).json({ success: true, data: { items: mapped } });
  } catch (err) { next(err); }
});

adminStockRouter.get('/stock/movements', async (req, res, next) => {
  try {
    const prisma = getPrisma();
    const limitRaw = typeof req.query.limit === 'string' ? Number(req.query.limit) : 50;
    const limit = Number.isFinite(limitRaw) ? Math.min(100, Math.max(1, Math.floor(limitRaw))) : 50;
    const items = await prisma.inventoryMovement.findMany({
      orderBy: { createdAt: 'desc' },
      take: limit,
      include: {
        variant: { include: { product: { select: { name: true, externalKey: true } }, size: { select: { label: true } } } },
        createdByAdmin: { select: { id: true, name: true, email: true } },
      },
    });
    res.status(200).json({ success: true, data: { items } });
  } catch (err) { next(err); }
});

const movementSchema = z.object({
  variantId: z.string().uuid(),
  type: z.enum(['IN', 'OUT', 'ADJUSTMENT_IN', 'ADJUSTMENT_OUT']),
  quantity: z.number().int().min(1).max(9999),
  reason: z.string().trim().min(2).max(240),
});

adminStockRouter.post('/stock/movements', async (req, res, next) => {
  try {
    if (!ensureTrustedOrigin(req, res)) return;
    const parsed = movementSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ success: false, error: { code: 'INVALID_INPUT', message: 'Dados de movimentação inválidos.' } });
      return;
    }
    const { variantId, type, quantity, reason } = parsed.data;
    const prisma = getPrisma();
    const adminId = req.admin!.id;

    const result = await prisma.$transaction(async (tx) => {
      // Lock inventory row to prevent concurrent inconsistent updates.
      const rows = await tx.$queryRaw<Array<{ id: string; quantity_on_hand: number; quantity_reserved: number; min_stock: number }>>`
        SELECT id, quantity_on_hand, quantity_reserved, min_stock FROM inventory WHERE variant_id = ${variantId}::uuid FOR UPDATE
      `;
      if (!rows.length) throw Object.assign(new Error('INVENTORY_NOT_FOUND'), { code: 'INVENTORY_NOT_FOUND' });
      const inv = rows[0]!;
      const delta = (type === 'IN' || type === 'ADJUSTMENT_IN') ? quantity : -quantity;
      const nextOnHand = inv.quantity_on_hand + delta;
      if (nextOnHand < 0) throw Object.assign(new Error('NEGATIVE_STOCK'), { code: 'NEGATIVE_STOCK' });
      if (nextOnHand < inv.quantity_reserved) throw Object.assign(new Error('BELOW_RESERVED'), { code: 'BELOW_RESERVED' });

      await tx.$executeRaw`UPDATE inventory SET quantity_on_hand = ${nextOnHand}, updated_at = NOW() WHERE id = ${inv.id}::uuid`;
      const movement = await tx.inventoryMovement.create({
        data: {
          variantId,
          type,
          quantity,
          reason,
          createdByAdminUserId: adminId,
        },
        select: { id: true, variantId: true, type: true, quantity: true, reason: true, createdAt: true, createdByAdminUserId: true },
      });
      return { movement, quantityOnHand: nextOnHand, quantityReserved: inv.quantity_reserved };
    });

    res.status(201).json({ success: true, data: result });
  } catch (err: any) {
    if (err?.code === 'INVENTORY_NOT_FOUND') { res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Inventário/variante não encontrado.' } }); return; }
    if (err?.code === 'NEGATIVE_STOCK' || err?.code === 'BELOW_RESERVED') { res.status(409).json({ success: false, error: { code: 'INVALID_STOCK_MOVE', message: 'Movimentação recusada: estoque não pode ficar negativo nem abaixo do reservado.' } }); return; }
    next(err);
  }
});

