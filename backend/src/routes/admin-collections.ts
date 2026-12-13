import { Router } from 'express';
import { z } from 'zod';
import { getPrisma } from '../database/prisma.js';
import { requireAdmin } from '../middlewares/require-admin.js';
import { ADMIN_PANEL_ROLES, requireAdminRoles } from '../middlewares/require-admin-role.js';
import { isTrustedOrigin } from '../shared/security/session.js';

export const adminCollectionsRouter = Router();
adminCollectionsRouter.use(requireAdmin, requireAdminRoles(...ADMIN_PANEL_ROLES));

const collectionSchema = z.object({
  name: z.string().trim().min(2).max(120),
  slug: z.string().trim().min(2).max(140).regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/),
  description: z.string().trim().max(2000).optional().nullable(),
  imageUrl: z.string().trim().url().max(1000).optional().nullable(),
  categoryId: z.string().uuid().optional().nullable(),
  isActive: z.boolean().optional(),
  sortOrder: z.number().int().min(0).max(100000).optional(),
});

function trusted(req: any, res: any) {
  if (isTrustedOrigin(req)) return true;
  res.status(403).json({ success: false, error: { code: 'FORBIDDEN', message: 'Invalid request origin.' } });
  return false;
}

adminCollectionsRouter.get('/collections', async (_req, res, next) => {
  try {
    const items = await getPrisma().collection.findMany({
      orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
      include: { _count: { select: { products: true } }, category: { select: { id: true, name: true } } },
    });
    res.json({ success: true, data: { items } });
  } catch (err) { next(err); }
});

adminCollectionsRouter.post('/collections', async (req, res, next) => {
  try {
    if (!trusted(req, res)) return;
    const parsed = collectionSchema.safeParse(req.body);
    if (!parsed.success) return void res.status(400).json({ success: false, error: { code: 'INVALID_INPUT', message: 'Dados inválidos da coleção.' } });
    const collection = await getPrisma().collection.create({ data: parsed.data as any });
    res.status(201).json({ success: true, data: { collection } });
  } catch (err: any) {
    if (err?.code === 'P2002') return void res.status(409).json({ success: false, error: { code: 'CONFLICT', message: 'Slug já utilizado.' } });
    if (err?.code === 'P2003') return void res.status(400).json({ success: false, error: { code: 'INVALID_REFERENCE', message: 'Categoria inválida.' } });
    next(err);
  }
});

adminCollectionsRouter.patch('/collections/:id', async (req, res, next) => {
  try {
    if (!trusted(req, res)) return;
    const parsed = collectionSchema.partial().safeParse(req.body);
    if (!parsed.success || Object.keys(parsed.data).length === 0) return void res.status(400).json({ success: false, error: { code: 'INVALID_INPUT', message: 'Dados inválidos.' } });
    const collection = await getPrisma().collection.update({ where: { id: String(req.params.id) }, data: parsed.data as any });
    res.json({ success: true, data: { collection } });
  } catch (err: any) {
    if (err?.code === 'P2025') return void res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Coleção não encontrada.' } });
    if (err?.code === 'P2002') return void res.status(409).json({ success: false, error: { code: 'CONFLICT', message: 'Slug já utilizado.' } });
    next(err);
  }
});

adminCollectionsRouter.delete('/collections/:id', async (req, res, next) => {
  try {
    if (!trusted(req, res)) return;
    const prisma = getPrisma();
    const id = String(req.params.id);
    const collection = await prisma.collection.findUnique({ where: { id }, select: { id: true, _count: { select: { products: true } } } });
    if (!collection) return void res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Coleção não encontrada.' } });
    if (collection._count.products) {
      await prisma.collection.update({ where: { id }, data: { isActive: false } });
      return void res.json({ success: true, data: { archived: true } });
    }
    await prisma.collection.delete({ where: { id } });
    res.json({ success: true, data: { archived: false } });
  } catch (err) { next(err); }
});
