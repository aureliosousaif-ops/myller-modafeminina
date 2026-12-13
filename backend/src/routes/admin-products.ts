import { Router } from 'express';
import { z } from 'zod';
import { getPrisma } from '../database/prisma.js';
import { requireAdmin } from '../middlewares/require-admin.js';
import { ADMIN_PANEL_ROLES, requireAdminRoles } from '../middlewares/require-admin-role.js';
import { isTrustedOrigin } from '../shared/security/session.js';

export const adminProductsRouter = Router();
adminProductsRouter.use(requireAdmin, requireAdminRoles(...ADMIN_PANEL_ROLES));

function ensureTrustedOrigin(req: any, res: any): boolean {
  if (isTrustedOrigin(req)) return true;
  res.status(403).json({ success: false, error: { code: 'FORBIDDEN', message: 'Invalid request origin.' } });
  return false;
}

const imageSchema = z.object({
  url: z.string().trim().min(1).max(500),
  altText: z.string().trim().max(200).optional().nullable(),
  isPrimary: z.boolean().optional(),
});

const upsertSchema = z.object({
  name: z.string().trim().min(2).max(160),
  slug: z.string().trim().min(2).max(160),
  externalKey: z.string().trim().min(2).max(120),
  categoryId: z.string().uuid(),
  collectionId: z.string().uuid().optional().nullable(),
  description: z.string().trim().max(2000).optional().nullable(),
  section: z.enum(['DROP', 'COLECAO']),
  pricePixCents: z.number().int().min(0),
  priceNormalCents: z.number().int().min(0).optional().nullable(),
  isActive: z.boolean().optional(),
  weightGrams: z.number().int().min(1).max(100000).optional().nullable(),
  packageHeightMm: z.number().int().min(1).max(2000).optional().nullable(),
  packageWidthMm: z.number().int().min(1).max(2000).optional().nullable(),
  packageLengthMm: z.number().int().min(1).max(3000).optional().nullable(),
  images: z.array(imageSchema).max(10).optional(),
});

adminProductsRouter.get('/products', async (req, res, next) => {
  try {
    const prisma = getPrisma();
    const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
    const categoryId = typeof req.query.categoryId === 'string' ? req.query.categoryId : undefined;
    const where: any = {};
    if (q) where.OR = [{ name: { contains: q, mode: 'insensitive' } }, { externalKey: { contains: q, mode: 'insensitive' } }, { slug: { contains: q, mode: 'insensitive' } }];
    if (categoryId) where.categoryId = categoryId;
    const items = await prisma.product.findMany({
      where,
      orderBy: [{ updatedAt: 'desc' }],
      take: 100,
      include: { category: { select: { id: true, name: true } }, variants: { include: { size: true, inventory: true }, orderBy: { size: { sortOrder: 'asc' } } }, images: { orderBy: { position: 'asc' }, take: 10 } },
    });
    res.status(200).json({ success: true, data: { items } });
  } catch (err) { next(err); }
});

adminProductsRouter.get('/categories', async (_req, res, next) => {
  try {
    const prisma = getPrisma();
    const items = await prisma.category.findMany({ orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }] });
    res.status(200).json({ success: true, data: { items } });
  } catch (err) { next(err); }
});

adminProductsRouter.get('/sizes', async (_req, res, next) => {
  try {
    const prisma = getPrisma();
    const items = await prisma.size.findMany({ orderBy: [{ sortOrder: 'asc' }, { label: 'asc' }] });
    res.status(200).json({ success: true, data: { items } });
  } catch (err) { next(err); }
});

adminProductsRouter.post('/products', async (req, res, next) => {
  try {
    if (!ensureTrustedOrigin(req, res)) return;
    const parsed = upsertSchema.safeParse(req.body);
    if (!parsed.success) { res.status(400).json({ success: false, error: { code: 'INVALID_INPUT', message: 'Dados inválidos do produto.' } }); return; }
    const prisma = getPrisma();
    const { images, ...data } = parsed.data;
    const product = await prisma.product.create({
      data: {
        ...data,
        collectionId: data.collectionId ?? null,
        description: data.description ?? null,
        priceNormalCents: data.priceNormalCents ?? null,
        isActive: data.isActive ?? true,
        ...(images ? { images: { create: images.map((img, idx) => ({ url: img.url, altText: img.altText ?? null, isPrimary: img.isPrimary ?? idx === 0, position: idx })) } } : {}),
      } as any,
      include: { category: { select: { id: true, name: true } }, images: { orderBy: { position: 'asc' } } },
    });
    res.status(201).json({ success: true, data: { product } });
  } catch (err: any) {
    if (err?.code === 'P2002') { res.status(409).json({ success: false, error: { code: 'CONFLICT', message: 'Produto com slug/externalKey já existente.' } }); return; }
    if (err?.code === 'P2003') { res.status(400).json({ success: false, error: { code: 'INVALID_REFERENCE', message: 'Categoria inválida.' } }); return; }
    next(err);
  }
});

adminProductsRouter.patch('/products/:id', async (req, res, next) => {
  try {
    if (!ensureTrustedOrigin(req, res)) return;
    const parsed = upsertSchema.partial().safeParse(req.body);
    if (!parsed.success) { res.status(400).json({ success: false, error: { code: 'INVALID_INPUT', message: 'Dados inválidos.' } }); return; }
    const data = parsed.data;
    if (Object.keys(data).length === 0) { res.status(400).json({ success: false, error: { code: 'INVALID_INPUT', message: 'Nenhuma alteração informada.' } }); return; }
    const prisma = getPrisma();
    const { images, ...fields } = data;
    const product = await prisma.$transaction(async (tx) => {
      const updated = await tx.product.update({ where: { id: String(req.params.id) }, data: fields as any });
      if (images) {
        await tx.productImage.deleteMany({ where: { productId: updated.id } });
        if (images.length) {
          await tx.productImage.createMany({ data: images.map((img, idx) => ({ productId: updated.id, url: img.url, altText: img.altText ?? null, isPrimary: img.isPrimary ?? idx === 0, position: idx })) });
        }
      }
      return tx.product.findUnique({ where: { id: updated.id }, include: { category: { select: { id: true, name: true } }, images: { orderBy: { position: 'asc' } }, variants: { include: { size: true, inventory: true }, orderBy: { size: { sortOrder: 'asc' } } } } });
    });
    res.status(200).json({ success: true, data: { product } });
  } catch (err: any) {
    if (err?.code === 'P2025') { res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Produto não encontrado.' } }); return; }
    if (err?.code === 'P2002') { res.status(409).json({ success: false, error: { code: 'CONFLICT', message: 'Conflito de slug/externalKey.' } }); return; }
    if (err?.code === 'P2003') { res.status(400).json({ success: false, error: { code: 'INVALID_REFERENCE', message: 'Categoria inválida.' } }); return; }
    next(err);
  }
});

adminProductsRouter.post('/products/:id/toggle-active', async (req, res, next) => {
  try {
    if (!ensureTrustedOrigin(req, res)) return;
    const prisma = getPrisma();
    const existing = await prisma.product.findUnique({ where: { id: String(req.params.id) }, select: { id: true, isActive: true } });
    if (!existing) { res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Produto não encontrado.' } }); return; }
    const product = await prisma.product.update({ where: { id: existing.id }, data: { isActive: !existing.isActive }, select: { id: true, isActive: true } });
    res.status(200).json({ success: true, data: { product } });
  } catch (err) { next(err); }
});

const productCostSchema = z.object({ costCents: z.number().int().min(0).max(100_000_000) });
const requireCostAccess = requireAdminRoles('OWNER', 'ADMIN');

adminProductsRouter.get('/products/:id/cost', requireCostAccess, async (req, res, next) => {
  try {
    const prisma = getPrisma();
    const productId = String(req.params.id);
    const [cost, history] = await Promise.all([
      prisma.productCost.findUnique({ where: { productId } }),
      prisma.productCostHistory.findMany({ where: { productId }, orderBy: { createdAt: 'desc' }, take: 100 }),
    ]);
    res.status(200).json({ success: true, data: { cost, history } });
  } catch (err) { next(err); }
});

adminProductsRouter.put('/products/:id/cost', requireCostAccess, async (req, res, next) => {
  try {
    if (!ensureTrustedOrigin(req, res)) return;
    const parsed = productCostSchema.safeParse(req.body);
    if (!parsed.success) { res.status(400).json({ success: false, error: { code: 'INVALID_INPUT', message: 'Custo inválido.' } }); return; }
    const prisma = getPrisma();
    const productId = String(req.params.id);
    const result = await prisma.$transaction(async (tx) => {
      const product = await tx.product.findUnique({ where: { id: productId }, select: { id: true } });
      if (!product) throw Object.assign(new Error('PRODUCT_NOT_FOUND'), { code: 'PRODUCT_NOT_FOUND' });
      const current = await tx.productCost.findUnique({ where: { productId } });
      if (current?.costCents === parsed.data.costCents) return current;
      const cost = await tx.productCost.upsert({
        where: { productId },
        create: { productId, costCents: parsed.data.costCents },
        update: { costCents: parsed.data.costCents },
      });
      await tx.productCostHistory.create({ data: { productId, costCents: parsed.data.costCents } });
      return cost;
    });
    res.status(200).json({ success: true, data: { cost: result } });
  } catch (err: any) {
    if (err?.code === 'PRODUCT_NOT_FOUND') { res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Produto não encontrado.' } }); return; }
    next(err);
  }
});

const variantCreateSchema = z.object({
  sizeId: z.string().uuid(),
  minStock: z.number().int().min(0).max(999999).optional(),
  initialQuantityOnHand: z.number().int().min(0).max(999999).optional(),
});

adminProductsRouter.post('/products/:id/variants', async (req, res, next) => {
  try {
    if (!ensureTrustedOrigin(req, res)) return;
    const parsed = variantCreateSchema.safeParse(req.body);
    if (!parsed.success) { res.status(400).json({ success: false, error: { code: 'INVALID_INPUT', message: 'Dados inválidos da variante.' } }); return; }
    const prisma = getPrisma();
    const productId = String(req.params.id);
    const { sizeId, minStock, initialQuantityOnHand } = parsed.data;
    const result = await prisma.$transaction(async (tx) => {
      const product = await tx.product.findUnique({ where: { id: productId }, select: { id: true } });
      if (!product) throw Object.assign(new Error('PRODUCT_NOT_FOUND'), { code: 'PRODUCT_NOT_FOUND' });
      const size = await tx.size.findUnique({ where: { id: sizeId }, select: { id: true } });
      if (!size) throw Object.assign(new Error('SIZE_NOT_FOUND'), { code: 'SIZE_NOT_FOUND' });
      const variant = await tx.productVariant.create({ data: { productId, sizeId, isActive: true } });
      const inventory = await tx.inventory.create({
        data: {
          variantId: variant.id,
          quantityOnHand: initialQuantityOnHand ?? 0,
          quantityReserved: 0,
          minStock: minStock ?? 0,
        },
      });
      if ((initialQuantityOnHand ?? 0) > 0) {
        await tx.inventoryMovement.create({
          data: {
            variantId: variant.id,
            type: 'IN',
            quantity: initialQuantityOnHand!,
            reason: 'Estoque inicial (cadastro da variante)',
            createdByAdminUserId: req.admin!.id,
          },
        });
      }
      return { variant, inventory };
    });
    res.status(201).json({ success: true, data: result });
  } catch (err: any) {
    if (err?.code === 'PRODUCT_NOT_FOUND') { res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Produto não encontrado.' } }); return; }
    if (err?.code === 'SIZE_NOT_FOUND') { res.status(400).json({ success: false, error: { code: 'INVALID_REFERENCE', message: 'Tamanho inválido.' } }); return; }
    if (err?.code === 'P2002') { res.status(409).json({ success: false, error: { code: 'CONFLICT', message: 'Variante já existe para este tamanho.' } }); return; }
    next(err);
  }
});

const variantPatchSchema = z.object({
  isActive: z.boolean().optional(),
  minStock: z.number().int().min(0).max(999999).optional(),
});

adminProductsRouter.patch('/variants/:id', async (req, res, next) => {
  try {
    if (!ensureTrustedOrigin(req, res)) return;
    const parsed = variantPatchSchema.safeParse(req.body);
    if (!parsed.success || Object.keys(parsed.data).length === 0) { res.status(400).json({ success: false, error: { code: 'INVALID_INPUT', message: 'Dados inválidos.' } }); return; }
    const prisma = getPrisma();
    const variantId = String(req.params.id);
    const data = parsed.data;
    const result = await prisma.$transaction(async (tx) => {
      const existing = await tx.productVariant.findUnique({ where: { id: variantId }, select: { id: true } });
      if (!existing) throw Object.assign(new Error('NOT_FOUND'), { code: 'NOT_FOUND' });
      const variant = data.isActive === undefined ? { id: existing.id } : await tx.productVariant.update({ where: { id: variantId }, data: { isActive: data.isActive }, select: { id: true, isActive: true } });
      let inventory = null;
      if (data.minStock !== undefined) {
        inventory = await tx.inventory.update({ where: { variantId }, data: { minStock: data.minStock }, select: { id: true, minStock: true, quantityOnHand: true, quantityReserved: true } });
      }
      return { variant, inventory };
    });
    res.status(200).json({ success: true, data: result });
  } catch (err: any) {
    if (err?.code === 'NOT_FOUND' || err?.code === 'P2025') { res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Variante não encontrada.' } }); return; }
    next(err);
  }
});

