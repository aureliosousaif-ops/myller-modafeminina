import { beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import request from 'supertest';

const prismaMock: any = {
  siteSetting: { findUnique: vi.fn(), upsert: vi.fn() },
  homeBanner: { findMany: vi.fn(), create: vi.fn(), update: vi.fn() },
  cmsPage: { findMany: vi.fn(), create: vi.fn(), update: vi.fn() },
};

vi.mock('../../src/database/prisma.js', () => ({ getPrisma: () => prismaMock }));
vi.mock('../../src/middlewares/require-admin.js', () => ({ requireAdmin: (_req: unknown, _res: unknown, next: () => void) => next() }));
vi.mock('../../src/middlewares/require-permission.js', () => ({ requirePermission: () => (_req: unknown, _res: unknown, next: () => void) => next() }));

import { adminCmsRouter } from '../../src/routes/admin-cms.js';
import { publicContentRouter } from '../../src/routes/public-content.js';

function makeApp() {
  const app = express();
  app.use(express.json());
  app.use('/api/v1/admin', adminCmsRouter);
  app.use('/api/v1', publicContentRouter);
  return app;
}

describe('CMS routes (unit)', () => {
  beforeEach(() => vi.clearAllMocks());

  it('gets public content', async () => {
    prismaMock.siteSetting.findUnique.mockResolvedValue({ key: 'default', brandName: 'MYLLER' });
    prismaMock.homeBanner.findMany.mockResolvedValue([]);
    prismaMock.cmsPage.findMany.mockResolvedValue([]);
    const res = await request(makeApp()).get('/api/v1/public/content');
    expect(res.status).toBe(200);
    expect(res.body.data.settings.brandName).toBe('MYLLER');
  });

  it('upserts settings', async () => {
    prismaMock.siteSetting.upsert.mockResolvedValue({ key: 'default', brandName: 'MYLLER' });
    const res = await request(makeApp()).put('/api/v1/admin/cms/settings').set('sec-fetch-site','same-origin').send({ brandName: 'MYLLER' });
    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
  });

  it('creates banner', async () => {
    prismaMock.homeBanner.create.mockResolvedValue({ id: 'b1', imageUrl: '/img.jpg', isActive: true });
    const res = await request(makeApp()).post('/api/v1/admin/cms/banners').set('sec-fetch-site','same-origin').send({ imageUrl: '/img.jpg', title: 'Hero' });
    expect(res.status).toBe(201);
  });

  it('rejects banner without imageUrl', async () => {
    const res = await request(makeApp()).post('/api/v1/admin/cms/banners').set('sec-fetch-site','same-origin').send({ title: 'x' });
    expect(res.status).toBe(400);
  });
});
