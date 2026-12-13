import { beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';

process.env.NODE_ENV = 'test';
process.env.ADMIN_SESSION_SECRET = 'test_admin_session_secret_1234567890_long';

const { prismaMock, getPrismaMock, blobHeadMock } = vi.hoisted(() => {
  const prismaMock = {
    adminUser: { findUnique: vi.fn(), update: vi.fn() },
    product: { findMany: vi.fn() },
    collection: { findMany: vi.fn(), create: vi.fn(), update: vi.fn(), findUnique: vi.fn(), delete: vi.fn() },
    galleryMedia: { findMany: vi.fn(), create: vi.fn(), update: vi.fn(), findUnique: vi.fn(), delete: vi.fn() },
    payment: { findMany: vi.fn() },
    adminExpense: { findMany: vi.fn(), create: vi.fn() },
    order: { findUnique: vi.fn(), findMany: vi.fn(), update: vi.fn() },
    inventory: { findMany: vi.fn() },
    inventoryMovement: { findMany: vi.fn(), create: vi.fn() },
    $transaction: vi.fn(),
    $queryRaw: vi.fn(),
    $executeRaw: vi.fn(),
  };
  return { prismaMock, getPrismaMock: vi.fn(() => prismaMock), blobHeadMock: vi.fn() };
});

vi.mock('../../src/database/prisma.js', () => ({
  getPrisma: () => getPrismaMock(),
  prisma: prismaMock,
}));
vi.mock('@vercel/blob', () => ({
  del: vi.fn(),
  head: (...args: unknown[]) => blobHeadMock(...args),
}));

import { hashPassword } from '../../src/shared/security/password.js';
import { app } from '../../src/app.js';
import { _resetLoginRateLimitForTests } from '../../src/middlewares/rate-limit-login.js';

const baseAdmin = {
  id: '11111111-1111-4111-8111-111111111111',
  name: 'Admin Teste',
  email: 'admin@myller.com',
  isActive: true,
  passwordHash: '',
};

async function loginAs(role: 'OWNER' | 'ADMIN' | 'MANAGER' | 'OPERATOR') {
  const admin = { ...baseAdmin, role };
  prismaMock.adminUser.findUnique.mockResolvedValue({ ...admin });
  prismaMock.adminUser.update.mockResolvedValue({ ...admin });
  const res = await request(app)
    .post('/api/v1/admin/auth/login')
    .set('Origin', 'http://localhost:4173')
    .send({ email: admin.email, password: 'Senha@123' });
  const setCookie = res.headers['set-cookie']; const cookie = (Array.isArray(setCookie) ? setCookie : [setCookie]).find((c: string | undefined) => c?.startsWith('myller_admin_session='));
  return cookie?.split(';')[0] as string;
}

describe('Admin RBAC and stock routes', () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    _resetLoginRateLimitForTests();
    baseAdmin.passwordHash = await hashPassword('Senha@123');
  });

  it('blocks unauthenticated access to admin products', async () => {
    const res = await request(app).get('/api/v1/admin/products');
    expect(res.status).toBe(401);
    const collections = await request(app).get('/api/v1/admin/collections');
    expect(collections.status).toBe(401);
    const gallery = await request(app).get('/api/v1/admin/gallery');
    expect(gallery.status).toBe(401);
  });

  it('allows an admin to create a draft gallery item attached to a product', async () => {
    const cookie = await loginAs('ADMIN');
    prismaMock.adminUser.findUnique.mockResolvedValue({ ...baseAdmin, role: 'ADMIN' });
    prismaMock.galleryMedia.create.mockResolvedValue({
      id: 'media-1',
      url: 'https://store.public.blob.vercel-storage.com/gallery/photo.webp',
      mediaType: 'image',
      contentType: 'image/webp',
      isPublished: false,
      productId: '22222222-2222-4222-8222-222222222222',
    });
    const oldBlobToken = process.env.BLOB_READ_WRITE_TOKEN;
    process.env.BLOB_READ_WRITE_TOKEN = 'blob-preview-test-token';
    blobHeadMock.mockResolvedValue({
      pathname: 'gallery/photo.webp',
      contentType: 'image/webp',
      size: 1200,
    });
    try {
      const created = await request(app)
        .post('/api/v1/admin/gallery')
        .set('Cookie', cookie)
        .set('Origin', 'http://localhost:4173')
        .send({
          url: 'https://store.public.blob.vercel-storage.com/gallery/photo.webp',
          mediaType: 'image',
          contentType: 'image/webp',
          productId: '22222222-2222-4222-8222-222222222222',
          isPublished: false,
        });
      expect(created.status, JSON.stringify(created.body)).toBe(201);
      expect(blobHeadMock).toHaveBeenCalledWith(
        'https://store.public.blob.vercel-storage.com/gallery/photo.webp',
        { token: 'blob-preview-test-token' },
      );
      expect(prismaMock.galleryMedia.create).toHaveBeenCalledWith(expect.objectContaining({
        data: expect.objectContaining({ mediaType: 'image', isPublished: false, productId: '22222222-2222-4222-8222-222222222222' }),
      }));
    } finally {
      if (oldBlobToken) process.env.BLOB_READ_WRITE_TOKEN = oldBlobToken;
      else delete process.env.BLOB_READ_WRITE_TOKEN;
    }
  });

  it('rejects non-Blob media URLs and reports disabled uploads without storage credentials', async () => {
    const cookie = await loginAs('ADMIN');
    prismaMock.adminUser.findUnique.mockResolvedValue({ ...baseAdmin, role: 'ADMIN' });
    const invalid = await request(app)
      .post('/api/v1/admin/gallery')
      .set('Cookie', cookie)
      .set('Origin', 'http://localhost:4173')
      .send({ url: 'https://example.com/image.jpg', mediaType: 'image', contentType: 'image/jpeg' });
    expect(invalid.status).toBe(400);
    const oldToken = process.env.BLOB_READ_WRITE_TOKEN;
    delete process.env.BLOB_READ_WRITE_TOKEN;
    try {
      prismaMock.adminUser.findUnique.mockResolvedValue({ ...baseAdmin, role: 'ADMIN' });
      const token = await request(app)
        .post('/api/v1/admin/gallery/upload-token')
        .set('Cookie', cookie)
        .set('Origin', 'http://localhost:4173')
        .send({});
      expect(token.status).toBe(503);
    } finally {
      if (oldToken) process.env.BLOB_READ_WRITE_TOKEN = oldToken;
    }
  });

  it('serves only the published gallery projection with an active product key for VER PRODUTO', async () => {
    prismaMock.galleryMedia.findMany.mockResolvedValue([{
      id: 'published-media',
      url: 'https://store.public.blob.vercel-storage.com/gallery/campaign.webp',
      mediaType: 'image',
      contentType: 'image/webp',
      altText: 'Editorial',
      caption: 'Coleção atual',
      product: { name: 'Vestido Lua', slug: 'vestido-lua', externalKey: 'vestido-lua', isActive: true },
      collection: { name: 'Verão', slug: 'verao', isActive: true },
    }]);
    const response = await request(app).get('/api/v1/gallery');
    expect(response.status).toBe(200);
    expect(response.body.data.items[0].product.key).toBe('vestido-lua');
    expect(response.body.data.items[0].collection.slug).toBe('verao');
    expect(prismaMock.galleryMedia.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ isPublished: true }),
    }));
  });

  it('quotes only against Mejor Envio Sandbox using actual package data and the fixed origin', async () => {
    const cookie = await loginAs('MANAGER');
    prismaMock.adminUser.findUnique.mockResolvedValue({ ...baseAdmin, role: 'MANAGER' });
    prismaMock.order.findUnique.mockResolvedValue({
      id: 'order-1',
      status: 'AWAITING_SHIPPING',
      shippingCep: '01310-100',
      items: [{
        productId: '22222222-2222-4222-8222-222222222222',
        productNameSnapshot: 'Vestido Lua',
        unitPriceCents: 12990,
        quantity: 2,
        product: { weightGrams: 500, packageHeightMm: 200, packageWidthMm: 300, packageLengthMm: 400 },
      }],
    });
    const oldToken = process.env.ME_SANDBOX_TOKEN;
    const oldUserAgent = process.env.ME_USER_AGENT;
    process.env.ME_SANDBOX_TOKEN = 'sandbox-test-token';
    process.env.ME_USER_AGENT = 'MYLLER Preview (support contact configured)';
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => [{
        id: 1, name: 'PAC', price: '21.10', custom_price: '19.50',
        delivery_time: 5, custom_delivery_time: 4, company: { name: 'Correios' },
      }],
    });
    vi.stubGlobal('fetch', fetchMock);
    try {
      const response = await request(app)
        .post('/api/v1/admin/orders/order-1/shipping/me-sandbox-quote')
        .set('Cookie', cookie)
        .set('Origin', 'http://localhost:4173');
      expect(response.status).toBe(200);
      expect(response.body.data.environment).toBe('SANDBOX');
      expect(response.body.data.originPostalCode).toBe('77750-000');
      expect(response.body.data.quotes[0].priceCents).toBe(1950);
      expect(fetchMock).toHaveBeenCalledWith(
        'https://sandbox.melhorenvio.com.br/api/v2/me/shipment/calculate',
        expect.objectContaining({
          method: 'POST',
          headers: expect.objectContaining({ Authorization: 'Bearer sandbox-test-token' }),
          body: expect.stringContaining('"postal_code":"77750000"'),
        }),
      );
      expect(JSON.parse(fetchMock.mock.calls[0]![1].body).products[0]).toEqual({
        id: '22222222-2222-4222-8222-222222222222',
        width: 30, height: 20, length: 40, weight: 0.5, insurance_value: 129.9, quantity: 2,
      });
    } finally {
      vi.unstubAllGlobals();
      if (oldToken) process.env.ME_SANDBOX_TOKEN = oldToken;
      else delete process.env.ME_SANDBOX_TOKEN;
      if (oldUserAgent) process.env.ME_USER_AGENT = oldUserAgent;
      else delete process.env.ME_USER_AGENT;
    }
  });

  it('blocks Sandbox quotes when any real package dimensions are missing', async () => {
    const cookie = await loginAs('MANAGER');
    prismaMock.adminUser.findUnique.mockResolvedValue({ ...baseAdmin, role: 'MANAGER' });
    prismaMock.order.findUnique.mockResolvedValue({
      id: 'order-1',
      status: 'AWAITING_SHIPPING',
      shippingCep: '01310100',
      items: [{
        productId: '22222222-2222-4222-8222-222222222222',
        productNameSnapshot: 'Vestido Lua',
        unitPriceCents: 12990,
        quantity: 1,
        product: { weightGrams: 500, packageHeightMm: null, packageWidthMm: 300, packageLengthMm: 400 },
      }],
    });
    const oldToken = process.env.ME_SANDBOX_TOKEN;
    const oldUserAgent = process.env.ME_USER_AGENT;
    process.env.ME_SANDBOX_TOKEN = 'sandbox-test-token';
    process.env.ME_USER_AGENT = 'MYLLER Preview (support contact configured)';
    try {
      const response = await request(app)
        .post('/api/v1/admin/orders/order-1/shipping/me-sandbox-quote')
        .set('Cookie', cookie)
        .set('Origin', 'http://localhost:4173');
      expect(response.status).toBe(422);
      expect(response.body.error.code).toBe('PACKAGE_DATA_REQUIRED');
    } finally {
      if (oldToken) process.env.ME_SANDBOX_TOKEN = oldToken;
      else delete process.env.ME_SANDBOX_TOKEN;
      if (oldUserAgent) process.env.ME_USER_AGENT = oldUserAgent;
      else delete process.env.ME_USER_AGENT;
    }
  });

  it('allows an authorized manager to list and create collections', async () => {
    const cookie = await loginAs('MANAGER');
    prismaMock.adminUser.findUnique.mockResolvedValue({ ...baseAdmin, role: 'MANAGER' });
    prismaMock.collection.findMany.mockResolvedValue([]);
    const list = await request(app).get('/api/v1/admin/collections').set('Cookie', cookie);
    expect(list.status).toBe(200);
    expect(list.body.data.items).toEqual([]);

    prismaMock.adminUser.findUnique.mockResolvedValue({ ...baseAdmin, role: 'MANAGER' });
    prismaMock.collection.create.mockResolvedValue({ id: 'collection-1', name: 'Verão', slug: 'verao' });
    const created = await request(app)
      .post('/api/v1/admin/collections')
      .set('Cookie', cookie)
      .set('Origin', 'http://localhost:4173')
      .send({ name: 'Verão', slug: 'verao', isActive: true, sortOrder: 0 });
    expect(created.status).toBe(201);
    expect(prismaMock.collection.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ name: 'Verão', slug: 'verao' }),
    }));
  });

  it('blocks OPERATOR on admin panel endpoints but allows MANAGER', async () => {
    const opCookie = await loginAs('OPERATOR');
    prismaMock.adminUser.findUnique.mockResolvedValue({ ...baseAdmin, role: 'OPERATOR' });
    const op = await request(app).get('/api/v1/admin/products').set('Cookie', opCookie);
    expect(op.status).toBe(403);

    const mgrCookie = await loginAs('MANAGER');
    prismaMock.adminUser.findUnique.mockResolvedValue({ ...baseAdmin, role: 'MANAGER' });
    prismaMock.product.findMany.mockResolvedValue([]);
    const mgr = await request(app).get('/api/v1/admin/products').set('Cookie', mgrCookie);
    expect(mgr.status).toBe(200);
    prismaMock.adminUser.findUnique.mockResolvedValue({ ...baseAdmin, role: 'MANAGER' });
    const cost = await request(app)
      .get('/api/v1/admin/products/11111111-1111-4111-8111-111111111111/cost')
      .set('Cookie', mgrCookie);
    expect(cost.status).toBe(403);
    prismaMock.adminUser.findUnique.mockResolvedValue({ ...baseAdmin, role: 'MANAGER' });
    const finance = await request(app).get('/api/v1/admin/finance/summary').set('Cookie', mgrCookie);
    expect(finance.status).toBe(403);
    prismaMock.adminUser.findUnique.mockResolvedValue({ ...baseAdmin, role: 'MANAGER' });
    const reports = await request(app).get('/api/v1/admin/reports/sales').set('Cookie', mgrCookie);
    expect(reports.status).toBe(403);
    prismaMock.adminUser.findUnique.mockResolvedValue({ ...baseAdmin, role: 'MANAGER' });
    const gallery = await request(app).get('/api/v1/admin/gallery').set('Cookie', mgrCookie);
    expect(gallery.status).toBe(403);
  });

  it('allows OWNER to read real finance totals and record an explicit expense', async () => {
    const cookie = await loginAs('OWNER');
    prismaMock.adminUser.findUnique.mockResolvedValue({ ...baseAdmin, role: 'OWNER' });
    prismaMock.payment.findMany.mockResolvedValue([]);
    prismaMock.adminExpense.findMany.mockResolvedValue([]);
    const summary = await request(app)
      .get('/api/v1/admin/finance/summary?from=2026-12-01&to=2026-12-13')
      .set('Cookie', cookie);
    expect(summary.status).toBe(200);
    expect(summary.body.data.paidOrderCount).toBe(0);
    expect(summary.body.data.marginPercent).toBeNull();
    prismaMock.adminUser.findUnique.mockResolvedValue({ ...baseAdmin, role: 'OWNER' });
    const invalidPeriod = await request(app)
      .get('/api/v1/admin/finance/summary?from=2026-12-13&to=2026-12-01')
      .set('Cookie', cookie);
    expect(invalidPeriod.status).toBe(400);

    prismaMock.adminUser.findUnique.mockResolvedValue({ ...baseAdmin, role: 'OWNER' });
    prismaMock.adminExpense.create.mockResolvedValue({
      id: 'expense-1', description: 'Embalagens', category: 'Operacional',
      amountCents: 2500, incurredAt: new Date('2026-12-13T12:00:00Z'),
    });
    const expense = await request(app)
      .post('/api/v1/admin/finance/expenses')
      .set('Cookie', cookie)
      .set('Origin', 'http://localhost:4173')
      .send({ description: 'Embalagens', category: 'Operacional', amountCents: 2500, incurredAt: '2026-12-13T12:00:00.000Z' });
    expect(expense.status).toBe(201);
    expect(prismaMock.adminExpense.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ amountCents: 2500, createdByAdminUserId: baseAdmin.id }),
    }));
  });

  it('validates stock movement payload and rejects invalid origin', async () => {
    const cookie = await loginAs('ADMIN');
    prismaMock.adminUser.findUnique.mockResolvedValue({ ...baseAdmin, role: 'ADMIN' });

    const badOrigin = await request(app)
      .post('/api/v1/admin/stock/movements')
      .set('Cookie', cookie)
      .set('Origin', 'https://evil.example')
      .send({ variantId: '11111111-1111-4111-8111-111111111111', type: 'IN', quantity: 1, reason: 'ok' });
    expect(badOrigin.status).toBe(403);

    const badBody = await request(app)
      .post('/api/v1/admin/stock/movements')
      .set('Cookie', cookie)
      .set('Origin', 'http://localhost:4173')
      .send({ variantId: 'not-uuid', type: 'IN', quantity: 0, reason: '' });
    expect(badBody.status).toBe(400);
  });

  it('rejects stock movement that would make stock negative (transaction path)', async () => {
    const cookie = await loginAs('OWNER');
    prismaMock.adminUser.findUnique.mockResolvedValue({ ...baseAdmin, role: 'OWNER' });

    prismaMock.$transaction.mockImplementation(async (fn: any) => {
      const tx = {
        $queryRaw: vi.fn().mockResolvedValue([{ id: 'inv1', quantity_on_hand: 1, quantity_reserved: 0, min_stock: 0 }]),
        $executeRaw: vi.fn(),
        inventoryMovement: { create: vi.fn() },
      };
      return fn(tx);
    });

    const res = await request(app)
      .post('/api/v1/admin/stock/movements')
      .set('Cookie', cookie)
      .set('Origin', 'http://localhost:4173')
      .send({ variantId: '11111111-1111-4111-8111-111111111111', type: 'OUT', quantity: 5, reason: 'saida' });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('INVALID_STOCK_MOVE');
  });
});
