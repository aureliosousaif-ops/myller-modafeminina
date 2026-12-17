import { Router, type Request, type Response } from 'express';
import { getPrisma } from '../database/prisma.js';
import { requireAdmin } from '../middlewares/require-admin.js';
import { requirePermission } from '../middlewares/require-permission.js';
import { requireTrustedOrigin } from '../middlewares/require-trusted-origin.js';

export const adminCategoriesRouter = Router();
adminCategoriesRouter.use(requireAdmin);
adminCategoriesRouter.use(requireTrustedOrigin);

function asString(v: unknown): string | null { return typeof v === 'string' && v.trim() ? v.trim() : null; }
function badRequest(res: Response, message: string, code = 'INVALID_INPUT') {
  return res.status(400).json({ success: false, error: { code, message } });
}
function serverError(res: Response) {
  return res.status(500).json({ success: false, error: { code: 'INTERNAL_ERROR', message: 'Internal server error.' } });
}
function isPrismaUnique(err: unknown): boolean { return typeof err === 'object' && err !== null && (err as any).code === 'P2002'; }
function isPrismaNotFound(err: unknown): boolean { return typeof err === 'object' && err !== null && (err as any).code === 'P2025'; }

adminCategoriesRouter.get('/categories', requirePermission('categories:read'), async (_req: Request, res: Response) => {
  try {
    const prisma = getPrisma();
    const items = await prisma.category.findMany({
      orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
      include: { _count: { select: { products: true } } },
    });
    return res.json({ success: true, data: { items } });
  } catch {
    return serverError(res);
  }
});

adminCategoriesRouter.post('/categories', requirePermission('categories:write'), async (req: Request, res: Response) => {
  try {
    const prisma = getPrisma();
    const body = req.body as Record<string, unknown>;
    const name = asString(body?.name);
    const slug = asString(body?.slug);
    const sortOrder = typeof body?.sortOrder === 'number' && Number.isInteger(body.sortOrder) ? body.sortOrder : 0;
    const isActive = typeof body?.isActive === 'boolean' ? body.isActive : true;
    if (!name || !slug) return badRequest(res, 'name and slug are required.');
    const item = await prisma.category.create({ data: { name, slug, sortOrder, isActive } });
    return res.status(201).json({ success: true, data: item });
  } catch (err) {
    if (isPrismaUnique(err)) return badRequest(res, 'Category name/slug already exists.', 'CONFLICT');
    return serverError(res);
  }
});

adminCategoriesRouter.patch('/categories/:id', requirePermission('categories:write'), async (req: Request, res: Response) => {
  try {
    const prisma = getPrisma();
    const id = String(req.params.id || '');
    const body = req.body as Record<string, unknown>;
    const data: any = {};
    if (body.name !== undefined) { const v = asString(body.name); if (!v) return badRequest(res, 'Invalid name.'); data.name = v; }
    if (body.slug !== undefined) { const v = asString(body.slug); if (!v) return badRequest(res, 'Invalid slug.'); data.slug = v; }
    if (body.sortOrder !== undefined) { if (typeof body.sortOrder !== 'number' || !Number.isInteger(body.sortOrder)) return badRequest(res, 'Invalid sortOrder.'); data.sortOrder = body.sortOrder; }
    if (body.isActive !== undefined) { if (typeof body.isActive !== 'boolean') return badRequest(res, 'Invalid isActive.'); data.isActive = body.isActive; }
    const item = await prisma.category.update({ where: { id }, data });
    return res.json({ success: true, data: item });
  } catch (err) {
    if (isPrismaNotFound(err)) return res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Category not found.' } });
    if (isPrismaUnique(err)) return badRequest(res, 'Category name/slug already exists.', 'CONFLICT');
    return serverError(res);
  }
});

adminCategoriesRouter.get('/sizes', requirePermission('categories:read'), async (_req: Request, res: Response) => {
  try {
    const prisma = getPrisma();
    const items = await prisma.size.findMany({ orderBy: [{ sortOrder: 'asc' }, { label: 'asc' }], include: { _count: { select: { variants: true } } } });
    return res.json({ success: true, data: { items } });
  } catch {
    return serverError(res);
  }
});

adminCategoriesRouter.post('/sizes', requirePermission('categories:write'), async (req: Request, res: Response) => {
  try {
    const prisma = getPrisma();
    const body = req.body as Record<string, unknown>;
    const label = asString(body?.label);
    const sortOrder = typeof body?.sortOrder === 'number' && Number.isInteger(body.sortOrder) ? body.sortOrder : 0;
    if (!label) return badRequest(res, 'label is required.');
    const item = await prisma.size.create({ data: { label, sortOrder } });
    return res.status(201).json({ success: true, data: item });
  } catch (err) {
    if (isPrismaUnique(err)) return badRequest(res, 'Size label already exists.', 'CONFLICT');
    return serverError(res);
  }
});
