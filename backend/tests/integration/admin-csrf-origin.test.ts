import { beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';

process.env.NODE_ENV = 'test';
process.env.ADMIN_SESSION_SECRET = 'test_admin_session_secret_1234567890_long';
process.env.CORS_ORIGIN = 'http://localhost:4173';

const { prismaMock, getPrismaMock } = vi.hoisted(() => {
  const prismaMock: any = {
    adminUser: { findUnique: vi.fn(), update: vi.fn() },
    product: { count: vi.fn(), findMany: vi.fn() },
    order: { count: vi.fn(), findMany: vi.fn(), findUnique: vi.fn(), update: vi.fn() },
    orderStatusHistory: { create: vi.fn(), findMany: vi.fn() },
    inventory: { findMany: vi.fn() },
    inventoryMovement: { findMany: vi.fn(), create: vi.fn() },
    customer: { count: vi.fn(), findMany: vi.fn(), findUnique: vi.fn() },
    category: { findMany: vi.fn(), findUnique: vi.fn(), create: vi.fn(), update: vi.fn(), delete: vi.fn() },
    payment: { count: vi.fn(), findMany: vi.fn(), findUnique: vi.fn() },
    $transaction: vi.fn(async (fn: any) => fn(prismaMock)),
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
  const set = (res.headers['set-cookie'] ?? []) as string[];
  return set.map((c) => c.split(';')[0]).join('; ');
}

describe('Admin CSRF/origin protection', () => {
  beforeEach(() => {
    _resetLoginRateLimitForTests();
    vi.clearAllMocks();
    getPrismaMock.mockImplementation(() => prismaMock);
    admin.passwordHash = hashPassword('Senha12345678');
  });

  it('blocks mutating admin route without origin (authenticated)', async () => {
    const cookie = await loginCookie();
    prismaMock.adminUser.findUnique.mockResolvedValue({ ...admin });
    const res = await request(app)
      .patch('/api/v1/admin/orders/some-id/status')
      .set('Cookie', cookie)
      .send({ status: 'CONFIRMED' });
    expect(res.status).toBe(403);
    expect(res.body?.error?.code).toBe('FORBIDDEN');
  });

  it('blocks mutating admin route with untrusted origin (authenticated)', async () => {
    const cookie = await loginCookie();
    prismaMock.adminUser.findUnique.mockResolvedValue({ ...admin });
    const res = await request(app)
      .patch('/api/v1/admin/orders/some-id/status')
      .set('Cookie', cookie)
      .set('Origin', 'https://evil.example')
      .send({ status: 'CONFIRMED' });
    expect(res.status).toBe(403);
  });

  it('allows mutating admin route with trusted origin (reaches handler/authz)', async () => {
    const cookie = await loginCookie();
    prismaMock.adminUser.findUnique.mockResolvedValue({ ...admin });
    prismaMock.order.findUnique.mockResolvedValue(null);
    const res = await request(app)
      .patch('/api/v1/admin/orders/11111111-1111-1111-1111-111111111111/status')
      .set('Cookie', cookie)
      .set('Origin', 'http://localhost:4173')
      .send({ status: 'CONFIRMED' });
    // not blocked by origin; route may return 404 because order not found
    expect(res.status).not.toBe(403);
    expect([400,404,200,409]).toContain(res.status);
  });

  it('allows read route without origin when authenticated', async () => {
    const cookie = await loginCookie();
    prismaMock.adminUser.findUnique.mockResolvedValue({ ...admin });
    prismaMock.order.count.mockResolvedValue(0);
    prismaMock.order.findMany.mockResolvedValue([]);
    const res = await request(app)
      .get('/api/v1/admin/orders?page=1&pageSize=10')
      .set('Cookie', cookie);
    expect(res.status).toBe(200);
  });

  it('blocks unauthenticated mutating admin route (no session)', async () => {
    const res = await request(app)
      .patch('/api/v1/admin/orders/some-id/status')
      .set('Origin', 'http://localhost:4173')
      .send({ status: 'CONFIRMED' });
    expect(res.status).toBe(401);
  });

  it('blocks mutating route without permission role', async () => {
    // login as OPERATOR
    const operator = { ...admin, role: 'OPERATOR' as const, email: 'op@myller.com', id: '22222222-2222-2222-2222-222222222222' };
    prismaMock.adminUser.findUnique.mockResolvedValue({ ...operator });
    prismaMock.adminUser.update.mockResolvedValue({ ...operator });
    const login = await request(app)
      .post('/api/v1/admin/auth/login')
      .set('Origin', 'http://localhost:4173')
      .send({ email: 'op@myller.com', password: 'Senha12345678' });
    const cookie = ((login.headers['set-cookie'] ?? []) as string[]).map((c) => c.split(';')[0]).join('; ');
    prismaMock.adminUser.findUnique.mockResolvedValue({ ...operator, isActive: true });
    const res = await request(app)
      .patch('/api/v1/admin/orders/11111111-1111-1111-1111-111111111111/status')
      .set('Cookie', cookie)
      .set('Origin', 'http://localhost:4173')
      .send({ status: 'CONFIRMED' });
    expect(res.status).toBe(403);
    expect(res.body?.error?.message || JSON.stringify(res.body)).toMatch(/Permission denied|Forbidden/i);
  });
});
