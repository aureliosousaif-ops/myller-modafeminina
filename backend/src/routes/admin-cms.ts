import { Router, type Request, type Response } from 'express';
import { getPrisma } from '../database/prisma.js';
import { requireAdmin } from '../middlewares/require-admin.js';
import { requirePermission } from '../middlewares/require-permission.js';
import { requireTrustedOrigin } from '../middlewares/require-trusted-origin.js';

export const adminCmsRouter = Router();
adminCmsRouter.use(requireAdmin);
adminCmsRouter.use(requireTrustedOrigin);

function asString(v: unknown): string | null { return typeof v === 'string' ? v.trim() : null; }
function asOptString(v: unknown): string | null | undefined { if (v === undefined) return undefined; if (v === null) return null; if (typeof v !== 'string') return undefined; const t=v.trim(); return t.length? t : null; }
function bad(res: Response, message: string) { return res.status(400).json({ success: false, error: { code: 'INVALID_INPUT', message } }); }
function err500(res: Response) { return res.status(500).json({ success: false, error: { code: 'INTERNAL_ERROR', message: 'Internal server error.' } }); }
function handleCmsError(res: Response, e: unknown) {
  const code = typeof e === 'object' && e !== null && 'code' in e ? String((e as { code?: unknown }).code) : '';
  if (code === 'P2021') {
    return res.status(503).json({ success: false, error: { code: 'SERVICE_UNAVAILABLE', message: 'CMS storage not available (migration pending).' } });
  }
  return err500(res);
}

adminCmsRouter.get('/cms/settings', requirePermission('categories:read'), async (_req: Request, res: Response) => {
  try {
    const prisma = getPrisma();
    const item = await prisma.siteSetting.findUnique({ where: { key: 'default' } });
    return res.json({ success: true, data: item ?? null });
  } catch (e) { return handleCmsError(res, e); }
});

adminCmsRouter.put('/cms/settings', requirePermission('categories:write'), async (req: Request, res: Response) => {
  try {
    const prisma = getPrisma();
    const b = (req.body ?? {}) as Record<string, unknown>;
    const data = {
      brandName: asOptString(b.brandName),
      logoUrl: asOptString(b.logoUrl),
      faviconUrl: asOptString(b.faviconUrl),
      primaryColor: asOptString(b.primaryColor),
      secondaryColor: asOptString(b.secondaryColor),
      accentColor: asOptString(b.accentColor),
      instagramUrl: asOptString(b.instagramUrl),
      whatsappUrl: asOptString(b.whatsappUrl),
      contactEmail: asOptString(b.contactEmail),
      footerText: asOptString(b.footerText),
      announcementText: asOptString(b.announcementText),
    };
    // remove undefineds
    const clean: Record<string, unknown> = {};
    for (const [k,v] of Object.entries(data)) if (v !== undefined) clean[k] = v;
    const item = await prisma.siteSetting.upsert({
      where: { key: 'default' },
      create: { key: 'default', ...(clean as any) },
      update: { ...(clean as any) },
    });
    return res.json({ success: true, data: item });
  } catch (e) { return handleCmsError(res, e); }
});

adminCmsRouter.get('/cms/banners', requirePermission('categories:read'), async (_req: Request, res: Response) => {
  try {
    const prisma = getPrisma();
    const items = await prisma.homeBanner.findMany({ orderBy: [{ position: 'asc' }, { createdAt: 'desc' }] });
    return res.json({ success: true, data: { items } });
  } catch (e) { return handleCmsError(res, e); }
});

adminCmsRouter.post('/cms/banners', requirePermission('categories:write'), async (req: Request, res: Response) => {
  try {
    const prisma = getPrisma();
    const b = (req.body ?? {}) as Record<string, unknown>;
    const imageUrl = asString(b.imageUrl);
    if (!imageUrl) return bad(res, 'imageUrl is required.');
    const item = await prisma.homeBanner.create({
      data: {
        imageUrl,
        title: asOptString(b.title) ?? null,
        subtitle: asOptString(b.subtitle) ?? null,
        linkUrl: asOptString(b.linkUrl) ?? null,
        buttonLabel: asOptString(b.buttonLabel) ?? null,
        position: typeof b.position === 'number' && Number.isInteger(b.position) ? b.position : 0,
        isActive: typeof b.isActive === 'boolean' ? b.isActive : true,
        publishedAt: b.publish === true ? new Date() : null,
      },
    });
    return res.status(201).json({ success: true, data: item });
  } catch (e) { return handleCmsError(res, e); }
});

adminCmsRouter.patch('/cms/banners/:id', requirePermission('categories:write'), async (req: Request, res: Response) => {
  try {
    const prisma = getPrisma();
    const id = String(req.params.id || '');
    const b = (req.body ?? {}) as Record<string, unknown>;
    const data: any = {};
    if (b.imageUrl !== undefined) { const v = asString(b.imageUrl); if (!v) return bad(res, 'Invalid imageUrl'); data.imageUrl = v; }
    if (b.title !== undefined) data.title = asOptString(b.title);
    if (b.subtitle !== undefined) data.subtitle = asOptString(b.subtitle);
    if (b.linkUrl !== undefined) data.linkUrl = asOptString(b.linkUrl);
    if (b.buttonLabel !== undefined) data.buttonLabel = asOptString(b.buttonLabel);
    if (b.position !== undefined) { if (typeof b.position !== 'number' || !Number.isInteger(b.position)) return bad(res, 'Invalid position'); data.position = b.position; }
    if (b.isActive !== undefined) { if (typeof b.isActive !== 'boolean') return bad(res, 'Invalid isActive'); data.isActive = b.isActive; }
    if (b.publish === true) { data.isActive = true; data.publishedAt = new Date(); }
    if (b.unpublish === true) { data.isActive = false; data.publishedAt = null; }
    const item = await prisma.homeBanner.update({ where: { id }, data });
    return res.json({ success: true, data: item });
  } catch (e: any) {
    if (e?.code === 'P2025') return res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Banner not found.' } });
    if (e?.code === 'P2021') return handleCmsError(res, e);
    return err500(res);
  }
});

adminCmsRouter.get('/cms/pages', requirePermission('categories:read'), async (_req: Request, res: Response) => {
  try {
    const prisma = getPrisma();
    const items = await prisma.cmsPage.findMany({ orderBy: { updatedAt: 'desc' } });
    return res.json({ success: true, data: { items } });
  } catch (e) { return handleCmsError(res, e); }
});

adminCmsRouter.post('/cms/pages', requirePermission('categories:write'), async (req: Request, res: Response) => {
  try {
    const prisma = getPrisma();
    const b = (req.body ?? {}) as Record<string, unknown>;
    const slug = asString(b.slug); const title = asString(b.title); const content = asString(b.content);
    if (!slug || !title || content === null) return bad(res, 'slug, title and content are required.');
    const item = await prisma.cmsPage.create({ data: { slug, title, content: content ?? '', isPublished: b.publish === true, publishedAt: b.publish === true ? new Date() : null } });
    return res.status(201).json({ success: true, data: item });
  } catch (e: any) {
    if (e?.code === 'P2002') return res.status(409).json({ success: false, error: { code: 'CONFLICT', message: 'Slug already exists.' } });
    if (e?.code === 'P2021') return handleCmsError(res, e);
    return err500(res);
  }
});

adminCmsRouter.patch('/cms/pages/:id', requirePermission('categories:write'), async (req: Request, res: Response) => {
  try {
    const prisma = getPrisma();
    const id = String(req.params.id || '');
    const b = (req.body ?? {}) as Record<string, unknown>;
    const data: any = {};
    if (b.slug !== undefined) { const v = asString(b.slug); if (!v) return bad(res, 'Invalid slug'); data.slug = v; }
    if (b.title !== undefined) { const v = asString(b.title); if (!v) return bad(res, 'Invalid title'); data.title = v; }
    if (b.content !== undefined) { if (typeof b.content !== 'string') return bad(res, 'Invalid content'); data.content = b.content; }
    if (b.publish === true) { data.isPublished = true; data.publishedAt = new Date(); }
    if (b.unpublish === true) { data.isPublished = false; data.publishedAt = null; }
    const item = await prisma.cmsPage.update({ where: { id }, data });
    return res.json({ success: true, data: item });
  } catch (e: any) {
    if (e?.code === 'P2025') return res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Page not found.' } });
    if (e?.code === 'P2002') return res.status(409).json({ success: false, error: { code: 'CONFLICT', message: 'Slug already exists.' } });
    if (e?.code === 'P2021') return handleCmsError(res, e);
    return err500(res);
  }
});
