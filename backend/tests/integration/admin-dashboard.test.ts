import { beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';

process.env.NODE_ENV = 'test';
process.env.ADMIN_SESSION_SECRET = 'test_admin_session_secret_1234567890_long';

const { prismaMock, getPrismaMock } = vi.hoisted(() => {
  const prismaMock = {
    adminUser: { findUnique: vi.fn(), update: vi.fn() },
    product: { count: vi.fn() },
    order: { count: vi.fn(), aggregate: vi.fn(), findMany: vi.fn() },
    inventory: { aggregate: vi.fn() },
    inventoryMovement: { count: vi.fn(), aggregate: vi.fn() },
    $queryRaw: vi.fn(),
  };
  return { prismaMock, getPrismaMock: vi.fn(() => prismaMock) };
});

vi.mock('../../src/database/prisma.js', () => ({
  getPrisma: () => getPrismaMock(),
  prisma: prismaMock,
}));

import { hashPassword } from '../../src/shared/security/password.js';
import { app } from '../../src/app.mjs';
import { _resetLoginRateLimitForTests } from '../../src/middlewares/rate-limit-login.js';

const admin = {
  id: '11111111-1111-1111-1111-111111111111',
  name: 'Admin Teste',
  email: 'admin@myller.com',
  role: 'ADMIN' as const,
  isActive: true,
  passwordHash: '',
};

async function loginCookie(): Promise<string> {
  prismaMock.adminUser.findUnique.mockResolvedValue({ ...admin });
  prismaMock.adminUser.update.mockResolvedValue({ ...admin });
  const res = await request(app)
    .post('/api/v1/admin/auth/login')
    .set('Origin', 'http://localhost:4173')
    .send({ email: 'admin@myller.com', password: 'Senha12345678' });
  const set = (res.headers['set-cookie'] ?? []) as string[]; return set.map((c) => c.split(';')[0]).join('; ');
}

describe('Admin dashboard', () => {
  beforeEach(() => {
    _resetLoginRateLimitForTests();
    vi.clearAllMocks();
    getPrismaMock.mockImplementation(() => prismaMock);
    admin.passwordHash = hashPassword('Senha12345678');
  });

  it('requires authentication for summary', async () => {
    const res = await request(app).get('/api/v1/admin/dashboard/summary');
    expect(res.status).toBe(401);
  });

  it('returns summary with real-shaped data (mocked DB)', async () => {
    const cookie = await loginCookie();
    prismaMock.adminUser.findUnique.mockResolvedValue({ id: admin.id, name: admin.name, email: admin.email, role: admin.role, isActive: true });
    prismaMock.product.count.mockResolvedValueOnce(6).mockResolvedValueOnce(5);
    prismaMock.order.count.mockResolvedValueOnce(10).mockResolvedValueOnce(3).mockResolvedValueOnce(2);
    prismaMock.order.aggregate.mockResolvedValue({ _sum: { totalCents: 159900 } });
    prismaMock.inventory.aggregate.mockResolvedValue({ _sum: { quantityOnHand: 20, quantityReserved: 3 } });
    prismaMock.$queryRaw.mockResolvedValueOnce([{ count: 2n }]).mockResolvedValueOnce([{ count: 1n }]);
    prismaMock.inventoryMovement.count.mockResolvedValue(4);
    prismaMock.inventoryMovement.aggregate
      .mockResolvedValueOnce({ _sum: { quantity: 7 } })
      .mockResolvedValueOnce({ _sum: { quantity: 5 } });

    const res = await request(app).get('/api/v1/admin/dashboard/summary').set('Cookie', cookie);
    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.data).toMatchObject({
      totalProducts: 6,
      activeProducts: 5,
      totalOrders: 10,
      pendingPaymentOrders: 3,
      paidRevenueCents: 159900,
      recentOrdersCount: 2,
      lowStockCount: 2,
      outOfStockCount: 1,
      recentMovementsCount: 4,
      movementsInLast7d: 7,
      movementsOutLast7d: 5,
    });
  });

  it('returns recent orders paginated (mocked DB)', async () => {
    const cookie = await loginCookie();
    prismaMock.adminUser.findUnique.mockResolvedValue({ id: admin.id, name: admin.name, email: admin.email, role: admin.role, isActive: true });
    prismaMock.order.count.mockResolvedValue(1);
    prismaMock.order.findMany.mockResolvedValue([
      {
        id: 'o1',
        code: 'MYL-001',
        status: 'PAID',
        paymentStatus: 'PAID',
        channel: 'WEB',
        currency: 'BRL',
        totalCents: 12990,
        createdAt: new Date('2026-01-01T10:00:00Z'),
        _count: { items: 2 },
      },
    ]);

    const res = await request(app).get('/api/v1/admin/dashboard/recent-orders?page=1&pageSize=10').set('Cookie', cookie);
    expect(res.status).toBe(200);
    expect(res.body.data.items).toHaveLength(1);
    expect(res.body.data.items[0]).toMatchObject({ code: 'MYL-001', itemsCount: 2, totalCents: 12990 });
    expect(res.body.data.items[0]).not.toHaveProperty('customer');
    expect(res.body.data.pagination.total).toBe(1);
  });

  it('returns 503 when database is unavailable', async () => {
    const cookie = await loginCookie();
    prismaMock.adminUser.findUnique.mockResolvedValue({ id: admin.id, name: admin.name, email: admin.email, role: admin.role, isActive: true });
    getPrismaMock.mockImplementation(() => { throw new Error('DATABASE_URL not configured'); });

    const res = await request(app).get('/api/v1/admin/dashboard/summary').set('Cookie', cookie);
    expect(res.status).toBe(503);
    expect(res.body.error.code).toBe('SERVICE_UNAVAILABLE');
  });
});


