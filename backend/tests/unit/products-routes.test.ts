import { beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import request from 'supertest';

const prismaMock = {
  product: {
    count: vi.fn(),
    findMany: vi.fn(),
    findUnique: vi.fn(),
    findFirst: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
  },
  category: {
    findUnique: vi.fn(),
  },
  size: {
    findUnique: vi.fn(),
    create: vi.fn(),
  },
  $transaction: vi.fn(),
};

vi.mock('../../src/database/prisma.js', () => ({
  getPrisma: () => prismaMock,
}));

vi.mock('../../src/middlewares/require-admin.js', () => ({
  requireAdmin: (_req: unknown, _res: unknown, next: () => void) => next(),
}));

vi.mock('../../src/middlewares/require-permission.js', () => ({
  requirePermission: () => (_req: unknown, _res: unknown, next: () => void) => next(),
}));

vi.mock('../../src/shared/storage/product-image-storage.js', () => ({
  PRODUCT_IMAGE_MAX_BYTES: 5 * 1024 * 1024,
  PRODUCT_IMAGE_MAX_COUNT: 8,
  isAllowedImageMime: (mime: string) => ['image/jpeg', 'image/png', 'image/webp'].includes(mime),
  getImageExtension: (mime: string) => ({ 'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp' } as Record<string, string>)[mime] ?? null,
  saveProductImage: vi.fn(async () => ({ url: '/uploads/product-images/test.webp', storageKey: 'test.webp', provider: 'local' })),
  deleteStoredProductImage: vi.fn(async () => undefined),
}));

import productRouter from '../../src/routes/products.js';

function makeApp() {
  const app = express();
  app.use(express.json());
  app.use('/api/v1/admin/products', productRouter);
  return app;
}

describe('products routes (unit, mocked prisma)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('GET / lists products with pagination', async () => {
    prismaMock.product.count.mockResolvedValue(1);
    prismaMock.product.findMany.mockResolvedValue([
      {
        id: 'p1',
        name: 'Vestido',
        slug: 'vestido',
        externalKey: 'vestido',
        categoryId: 'c1',
        section: 'COLECAO',
        description: null,
        pricePixCents: 1000,
        priceNormalCents: null,
        isActive: true,
        category: { id: 'c1', name: 'Vestidos', slug: 'vestidos' },
        _count: { orderItems: 0, images: 1, variants: 2 },
      },
    ]);

    const res = await request(makeApp()).get('/api/v1/admin/products?page=1&pageSize=10');
    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.data.items).toHaveLength(1);
    expect(res.body.data.items[0].imageCount).toBe(1);
    expect(res.body.data.pagination.total).toBe(1);
  });

  it('POST / rejects missing required fields', async () => {
    const res = await request(makeApp()).post('/api/v1/admin/products').set('sec-fetch-site','same-origin').send({ name: 'X' });
    expect(res.status).toBe(400);
    expect(res.body.success).toBe(false);
  });

  it('POST / rejects missing category', async () => {
    prismaMock.category.findUnique.mockResolvedValue(null);
    const res = await request(makeApp()).post('/api/v1/admin/products').set('sec-fetch-site','same-origin').send({
      name: 'Vestido',
      slug: 'vestido',
      categoryId: '11111111-1111-1111-1111-111111111111',
      pricePixCents: 1000,
    });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('CATEGORY_NOT_FOUND');
  });

  it('POST / rejects duplicate slug', async () => {
    prismaMock.category.findUnique.mockResolvedValue({ id: 'c1' });
    prismaMock.product.findUnique.mockResolvedValueOnce({ id: 'existing' }); // slug exists
    const res = await request(makeApp()).post('/api/v1/admin/products').set('sec-fetch-site','same-origin').send({
      name: 'Vestido',
      slug: 'vestido',
      categoryId: 'c1',
      pricePixCents: 1000,
    });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('SLUG_EXISTS');
  });

  it('POST / creates product', async () => {
    prismaMock.category.findUnique.mockResolvedValue({ id: 'c1' });
    prismaMock.product.findUnique.mockResolvedValueOnce(null); // slug
    prismaMock.product.findUnique.mockResolvedValueOnce(null); // externalKey
    prismaMock.product.create.mockResolvedValue({
      id: 'p1',
      name: 'Vestido',
      slug: 'vestido',
      externalKey: 'vestido',
      categoryId: 'c1',
      section: 'COLECAO',
      description: null,
      pricePixCents: 1000,
      priceNormalCents: null,
      isActive: true,
      category: { id: 'c1', name: 'Vestidos', slug: 'vestidos' },
      images: [],
      variants: [],
    });

    const res = await request(makeApp()).post('/api/v1/admin/products').set('sec-fetch-site','same-origin').send({
      name: 'Vestido',
      slug: 'vestido',
      categoryId: 'c1',
      pricePixCents: 1000,
      isActive: true,
    });
    expect(res.status).toBe(201);
    expect(res.body.success).toBe(true);
    expect(res.body.data.slug).toBe('vestido');
  });

  it('GET /:id returns 404 when not found', async () => {
    prismaMock.product.findUnique.mockResolvedValue(null);
    const res = await request(makeApp()).get('/api/v1/admin/products/11111111-1111-1111-1111-111111111111');
    expect(res.status).toBe(404);
  });

  it('GET /:id returns product', async () => {
    prismaMock.product.findUnique.mockResolvedValue({
      id: 'p1',
      name: 'Vestido',
      slug: 'vestido',
      externalKey: 'vestido',
      categoryId: 'c1',
      section: 'COLECAO',
      description: null,
      pricePixCents: 1000,
      priceNormalCents: null,
      isActive: true,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      category: { id: 'c1', name: 'Vestidos', slug: 'vestidos' },
      images: [],
      variants: [],
    });
    const res = await request(makeApp()).get('/api/v1/admin/products/p1');
    expect(res.status).toBe(200);
    expect(res.body.data.id).toBe('p1');
  });

  it('PATCH /:id returns 404 for missing product', async () => {
    prismaMock.product.findUnique.mockResolvedValue(null);
    const res = await request(makeApp()).patch('/api/v1/admin/products/p1').set('sec-fetch-site','same-origin').send({ name: 'Novo' });
    expect(res.status).toBe(404);
  });

  it('PATCH /:id rejects duplicate slug', async () => {
    prismaMock.product.findUnique.mockResolvedValue({ id: 'p1' }); // existing
    prismaMock.product.findFirst.mockResolvedValue({ id: 'other' }); // slug exists
    const res = await request(makeApp()).patch('/api/v1/admin/products/p1').set('sec-fetch-site','same-origin').send({ slug: 'taken' });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('SLUG_EXISTS');
  });

  it('PATCH /:id updates product', async () => {
    prismaMock.product.findUnique.mockResolvedValue({ id: 'p1' });
    prismaMock.product.update.mockResolvedValue({
      id: 'p1', name: 'Novo', slug: 'novo', externalKey: 'novo', categoryId: 'c1', section: 'COLECAO',
      description: null, pricePixCents: 2000, priceNormalCents: null, isActive: true,
      category: { id: 'c1', name: 'Vestidos', slug: 'vestidos' }, images: [], variants: [],
    });
    const res = await request(makeApp()).patch('/api/v1/admin/products/p1').set('sec-fetch-site','same-origin').send({ name: 'Novo', pricePixCents: 2000 });
    expect(res.status).toBe(200);
    expect(res.body.data.name).toBe('Novo');
  });

  it('DELETE /:id soft deletes product', async () => {
    prismaMock.product.update.mockResolvedValue({ id: 'p1', name: 'Vestido', slug: 'vestido', isActive: false });
    const res = await request(makeApp()).delete('/api/v1/admin/products/p1').set('sec-fetch-site','same-origin');
    expect(res.status).toBe(200);
    expect(res.body.data.isActive).toBe(false);
  });

  it('DELETE /:id returns 404 when missing', async () => {
    prismaMock.product.update.mockRejectedValue({ code: 'P2025' });
    const res = await request(makeApp()).delete('/api/v1/admin/products/p404').set('sec-fetch-site','same-origin');
    expect(res.status).toBe(404);
  });

  it('PATCH /:id/toggle toggles active state', async () => {
    prismaMock.$transaction.mockImplementation(async (fn: (tx: typeof prismaMock) => unknown) => fn(prismaMock));
    prismaMock.product.findUnique.mockResolvedValue({ id: 'p1', name: 'Vestido', isActive: true });
    prismaMock.product.update.mockResolvedValue({ id: 'p1', name: 'Vestido', isActive: false });
    const res = await request(makeApp()).patch('/api/v1/admin/products/p1/toggle').set('sec-fetch-site','same-origin');
    expect(res.status).toBe(200);
    expect(res.body.data.isActive).toBe(false);
  });

  it('PATCH /:id/toggle returns 404 when missing', async () => {
    prismaMock.$transaction.mockImplementation(async (fn: (tx: typeof prismaMock) => unknown) => fn(prismaMock));
    prismaMock.product.findUnique.mockResolvedValue(null);
    const res = await request(makeApp()).patch('/api/v1/admin/products/missing/toggle').set('sec-fetch-site','same-origin');
    expect(res.status).toBe(404);
  });

  it('POST /:id/images/upload rejects unsupported media type', async () => {
    prismaMock.product.findUnique.mockResolvedValue({ id: 'p1', _count: { images: 0 } });
    const res = await request(makeApp())
      .post('/api/v1/admin/products/p1/images/upload')
      .set('sec-fetch-site','same-origin')
      .set('Content-Type', 'text/plain')
      .send('x');
    expect(res.status).toBe(415);
  });

  it('POST /:id/images/upload accepts valid image', async () => {
    prismaMock.product.findUnique.mockResolvedValue({ id: 'p1', _count: { images: 0 } });
    (prismaMock as any).productImage = {
      create: vi.fn().mockResolvedValue({ id: 'img1', productId: 'p1', url: '/uploads/product-images/test.webp', position: 0, isPrimary: true, altText: null }),
    };
    const res = await request(makeApp())
      .post('/api/v1/admin/products/p1/images/upload')
      .set('sec-fetch-site','same-origin')
      .set('Content-Type', 'image/webp')
      .send(Buffer.from([1, 2, 3]));
    expect(res.status).toBe(201);
    expect(res.body.success).toBe(true);
  });
});
