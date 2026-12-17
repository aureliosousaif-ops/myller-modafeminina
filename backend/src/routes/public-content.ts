import { Router, type Request, type Response } from 'express';
import { getPrisma } from '../database/prisma.js';

export const publicContentRouter = Router();

publicContentRouter.get('/public/content', async (_req: Request, res: Response) => {
  try {
    const prisma = getPrisma();
    const [settings, banners, pages] = await Promise.all([
      prisma.siteSetting.findUnique({ where: { key: 'default' } }),
      prisma.homeBanner.findMany({ where: { isActive: true }, orderBy: [{ position: 'asc' }, { createdAt: 'desc' }] }),
      prisma.cmsPage.findMany({ where: { isPublished: true }, orderBy: { updatedAt: 'desc' } }),
    ]);
    return res.json({ success: true, data: { settings, banners, pages } });
  } catch (e) {
    const code = typeof e === 'object' && e !== null && 'code' in e ? String((e as { code?: unknown }).code) : '';
    if (code === 'P2021') {
      return res.status(503).json({ success: false, error: { code: 'SERVICE_UNAVAILABLE', message: 'CMS storage not available (migration pending).' } });
    }
    return res.status(500).json({ success: false, error: { code: 'INTERNAL_ERROR', message: 'Internal server error.' } });
  }
});
