import { beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';

process.env.NODE_ENV = 'test';
process.env.ADMIN_SESSION_SECRET = 'test_admin_session_secret_1234567890_long';

const { prismaMock, getPrismaMock } = vi.hoisted(() => {
  const prismaMock = {
    adminUser: { findUnique: vi.fn(), update: vi.fn() },
    product: { findMany: vi.fn() },
    collection: { findMany: vi.fn(), create: vi.fn(), update: vi.fn(), findUnique: vi.fn(), delete: vi.fn() },
    payment: { findMany: vi.fn() },
    adminExpense: { findMany: vi.fn(), create: vi.fn() },
    inventory: { findMany: vi.fn() },
    inventoryMovement: { findMany: vi.fn(), create: vi.fn() },
    $transaction: vi.fn(),
    $queryRaw: vi.fn(),
    $executeRaw: vi.fn(),
  };
  return { prismaMock, getPrismaMock: vi.fn(() => prismaMock) };
});

vi.mock('../../src/database/prisma.js', () => ({
  getPrisma: () => getPrismaMock(),
  prisma: prismaMock,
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

