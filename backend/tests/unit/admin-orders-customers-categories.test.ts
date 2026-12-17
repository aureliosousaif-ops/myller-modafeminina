import { beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import request from 'supertest';

const prismaMock: any = {
  order: { count: vi.fn(), findMany: vi.fn(), findUnique: vi.fn(), update: vi.fn() },
  payment: { findFirst: vi.fn() },
  customer: { count: vi.fn(), findMany: vi.fn(), findUnique: vi.fn() },
  category: { findMany: vi.fn(), create: vi.fn(), update: vi.fn() },
  size: { findMany: vi.fn(), create: vi.fn() },
};

vi.mock('../../src/database/prisma.js', () => ({ getPrisma: () => prismaMock }));
vi.mock('../../src/middlewares/require-admin.js', () => ({ requireAdmin: (_req: unknown, _res: unknown, next: () => void) => next() }));
vi.mock('../../src/middlewares/require-permission.js', () => ({ requirePermission: () => (_req: unknown, _res: unknown, next: () => void) => next() }));

import { adminOrdersRouter } from '../../src/routes/admin-orders.js';
import { adminCustomersRouter } from '../../src/routes/admin-customers.js';
import { adminCategoriesRouter } from '../../src/routes/admin-categories.js';

function makeApp() {
  const app = express();
  app.use(express.json());
  app.use('/api/v1/admin', adminOrdersRouter);
  app.use('/api/v1/admin', adminCustomersRouter);
  app.use('/api/v1/admin', adminCategoriesRouter);
  return app;
}

describe('admin orders/customers/categories (unit)', () => {
  beforeEach(() => { vi.clearAllMocks(); });

  it('lists orders', async () => {
    prismaMock.order.count.mockResolvedValue(0);
    prismaMock.order.findMany.mockResolvedValue([]);
    const res = await request(makeApp()).get('/api/v1/admin/orders');
    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
  });

  it('returns 404 for missing order detail', async () => {
    prismaMock.order.findUnique.mockResolvedValue(null);
    const res = await request(makeApp()).get('/api/v1/admin/orders/abc');
    expect(res.status).toBe(404);
  });

  it('blocks invalid order status transition', async () => {
    prismaMock.order.findUnique.mockResolvedValue({ id: 'o1', status: 'DELIVERED' });
    const res = await request(makeApp()).patch('/api/v1/admin/orders/o1/status').set('sec-fetch-site','same-origin').send({ status: 'PENDING' });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('INVALID_TRANSITION');
  });

  it('blocks marking PAID without confirmed payment', async () => {
    prismaMock.order.findUnique.mockResolvedValue({ id: 'o1', status: 'PENDING' });
    prismaMock.payment.findFirst.mockResolvedValue(null);
    const res = await request(makeApp()).patch('/api/v1/admin/orders/o1/status').set('sec-fetch-site','same-origin').send({ status: 'PAID' });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('PAYMENT_NOT_CONFIRMED');
  });

  it('lists customers', async () => {
    prismaMock.customer.count.mockResolvedValue(1);
    prismaMock.customer.findMany.mockResolvedValue([{ id: 'c1', fullName: 'Ana', email: 'a@a.com', phone: '1', isActive: true, createdAt: new Date(), updatedAt: new Date(), _count: { orders: 2, addresses: 1 } }]);
    const res = await request(makeApp()).get('/api/v1/admin/customers');
    expect(res.status).toBe(200);
    expect(res.body.data.items[0].ordersCount).toBe(2);
  });

  it('lists categories', async () => {
    prismaMock.category.findMany.mockResolvedValue([{ id: 'cat1', name: 'Vestidos', slug: 'vestidos', isActive: true, sortOrder: 0, _count: { products: 3 } }]);
    const res = await request(makeApp()).get('/api/v1/admin/categories');
    expect(res.status).toBe(200);
    expect(res.body.data.items[0].name).toBe('Vestidos');
  });

  it('creates size', async () => {
    prismaMock.size.create.mockResolvedValue({ id: 's1', label: 'M', sortOrder: 0 });
    const res = await request(makeApp()).post('/api/v1/admin/sizes').set('sec-fetch-site','same-origin').send({ label: 'M' });
    expect(res.status).toBe(201);
  });

  it('blocks cancel for paid order', async () => {
    prismaMock.order.findUnique.mockResolvedValue({ id: 'o1', status: 'PENDING', paymentStatus: 'PAID' });
    const res = await request(makeApp()).patch('/api/v1/admin/orders/o1/status').set('sec-fetch-site','same-origin').send({ status: 'CANCELED' });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('PAID_ORDER_CANCEL_BLOCKED');
  });
});
