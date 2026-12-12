import { beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';

process.env.NODE_ENV = 'test';
process.env.ADMIN_SESSION_SECRET = 'test_admin_session_secret_1234567890_long';

const { prismaMock, getPrismaMock } = vi.hoisted(() => {
  const prismaMock = {
    adminUser: { findUnique: vi.fn(), update: vi.fn() },
    customer: { findUnique: vi.fn(), create: vi.fn(), update: vi.fn() },
    order: { findMany: vi.fn() },
    accountClaimToken: { updateMany: vi.fn(), create: vi.fn(), findUnique: vi.fn(), update: vi.fn() },
    passwordResetToken: { updateMany: vi.fn(), create: vi.fn(), findUnique: vi.fn() },
    $transaction: vi.fn(),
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
import { _resetPublicRateLimitForTests } from '../../src/middlewares/rate-limit-public.js';
import { createHash } from 'node:crypto';

const customer = {
  id: '22222222-2222-4222-8222-222222222222',
  fullName: 'Cliente Teste',
  email: 'cliente@myller.com',
  phone: '11999999999',
  isActive: true,
  passwordHash: '',
  sessionVersion: 0,
};

async function loginCustomer() {
  prismaMock.customer.findUnique.mockResolvedValue({ ...customer });
  prismaMock.customer.update.mockResolvedValue({ ...customer });
  const res = await request(app)
    .post('/api/v1/customer/auth/login')
    .set('Origin', 'http://localhost:4173')
    .send({ email: customer.email, password: 'Senha@123456' });
  const setCookie = res.headers['set-cookie']; const cookie = (Array.isArray(setCookie) ? setCookie : [setCookie]).find((c: string | undefined) => c?.startsWith('myller_customer_session='));
  return { res, cookie: cookie?.split(';')[0] as string };
}

describe('Customer auth/profile/orders', () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    _resetLoginRateLimitForTests();
    _resetPublicRateLimitForTests();
    customer.passwordHash = await hashPassword('Senha@123456');
    customer.sessionVersion = 0;
    prismaMock.$transaction.mockImplementation(async (fn: any) => fn(prismaMock));
  });

  it('registers a public customer account (no role elevation)', async () => {
    prismaMock.customer.findUnique.mockResolvedValue(null);
    prismaMock.customer.create.mockResolvedValue({ id: customer.id, fullName: customer.fullName, email: customer.email, phone: customer.phone, sessionVersion: 0 });

    const res = await request(app)
      .post('/api/v1/customer/auth/register')
      .set('Origin', 'http://localhost:4173')
      .send({ fullName: customer.fullName, email: customer.email, phone: customer.phone, password: 'Senha@123456', confirmPassword: 'Senha@123456' });

    expect(res.status).toBe(201);
    expect(res.body.data.customer.role).toBe('CLIENTE');
    expect(prismaMock.customer.create).toHaveBeenCalled();
    const createArg = prismaMock.customer.create.mock.calls[0]![0] as any;
    expect(createArg.data.email).toBe('cliente@myller.com');
    expect(createArg.data.passwordHash).toMatch(/^scrypt\$/);
    expect(createArg.data.role).toBeUndefined();
    expect(createArg.data.sessionVersion).toBe(0);
  });

  it('rejects weak password (A3 policy)', async () => {
    prismaMock.customer.findUnique.mockResolvedValue(null);
    const res = await request(app)
      .post('/api/v1/customer/auth/register')
      .set('Origin', 'http://localhost:4173')
      .send({ fullName: customer.fullName, email: customer.email, phone: customer.phone, password: 'senha123456', confirmPassword: 'senha123456' });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('WEAK_PASSWORD');
  });

  it('rejects duplicate email registration generically', async () => {
    prismaMock.customer.findUnique.mockResolvedValue({ id: 'x', passwordHash: null });
    const res = await request(app)
      .post('/api/v1/customer/auth/register')
      .set('Origin', 'http://localhost:4173')
      .send({ fullName: customer.fullName, email: customer.email, phone: customer.phone, password: 'Senha@123456', confirmPassword: 'Senha@123456' });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('EMAIL_ALREADY_IN_USE');
  });

  it('rejects login with wrong password and accepts valid password', async () => {
    prismaMock.customer.findUnique.mockResolvedValue({ ...customer });
    const bad = await request(app).post('/api/v1/customer/auth/login').set('Origin', 'http://localhost:4173').send({ email: customer.email, password: 'errada' });
    expect(bad.status).toBe(401);

    prismaMock.customer.findUnique.mockResolvedValue({ ...customer });
    prismaMock.customer.update.mockResolvedValue({ ...customer });
    const ok = await request(app).post('/api/v1/customer/auth/login').set('Origin', 'http://localhost:4173').send({ email: customer.email, password: 'Senha@123456' });
    expect(ok.status).toBe(200);
    expect(ok.body.data.customer.email).toBe(customer.email);
    const okCookies = ok.headers['set-cookie']; expect((Array.isArray(okCookies)?okCookies:[okCookies]).some((c: any) => String(c).startsWith('myller_customer_session='))).toBe(true);
  });

  it('requires auth for profile and returns only own profile/orders', async () => {
    const noAuth = await request(app).get('/api/v1/customer/orders');
    expect(noAuth.status).toBe(401);

    const { cookie } = await loginCustomer();
    prismaMock.customer.findUnique.mockResolvedValue({ ...customer });
    prismaMock.order.findMany.mockResolvedValue([
      { id: 'o1', code: 'MYL-1', status: 'PENDING', paymentStatus: 'PENDING', totalCents: 1000, subtotalCents: 1000, shippingCents: 0, currency: 'BRL', createdAt: new Date().toISOString(), _count: { items: 2 } },
    ]);

    const orders = await request(app).get('/api/v1/customer/orders').set('Cookie', cookie);
    expect(orders.status).toBe(200);
    expect(orders.body.data.items[0].code).toBe('MYL-1');
    expect(prismaMock.order.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { customerId: customer.id } }));
  });

  it('rejects protected mutation without trusted origin', async () => {
    const { cookie } = await loginCustomer();
    prismaMock.customer.findUnique.mockResolvedValue({ ...customer });
    const res = await request(app)
      .patch('/api/v1/customer/profile')
      .set('Cookie', cookie)
      .set('Origin', 'https://evil.example')
      .send({ fullName: 'X', phone: '11999999999' });
    expect(res.status).toBe(403);
  });

  it('A4: claim request is generic and does not enumerate; confirm sets password for legacy account', async () => {
    // request for legacy account (no passwordHash)
    prismaMock.customer.findUnique.mockResolvedValue({ id: customer.id, email: customer.email, passwordHash: null, isActive: true });
    prismaMock.accountClaimToken.updateMany.mockResolvedValueOnce({ count: 0 }); // invalidate previous
    prismaMock.accountClaimToken.create.mockResolvedValue({ id: 't1' });
    const reqRes = await request(app)
      .post('/api/v1/customer/auth/claim/request')
      .set('Origin', 'http://localhost:4173')
      .send({ email: customer.email });
    expect(reqRes.status).toBe(200);
    expect(reqRes.body.data.requested).toBe(true);
    expect(reqRes.body.data.debugClaimToken).toBeTruthy(); // test env only

    const rawToken = reqRes.body.data.debugClaimToken;
    const tokenHash = createHash('sha256').update(rawToken).digest('hex');
    prismaMock.accountClaimToken.findUnique.mockResolvedValue({
      id: 't1', customerId: customer.id, expiresAt: new Date(Date.now() + 600000), usedAt: null,
      customer: { id: customer.id, email: customer.email, fullName: customer.fullName, passwordHash: null, isActive: true, sessionVersion: 0 },
    });
    prismaMock.accountClaimToken.updateMany.mockResolvedValueOnce({ count: 1 }); // consume
    prismaMock.customer.update.mockResolvedValue({ id: customer.id, fullName: customer.fullName, email: customer.email, phone: customer.phone, sessionVersion: 1 });

    const confirm = await request(app)
      .post('/api/v1/customer/auth/claim/confirm')
      .set('Origin', 'http://localhost:4173')
      .send({ email: customer.email, token: rawToken, password: 'NovaSenha@123', confirmPassword: 'NovaSenha@123' });
    expect(confirm.status).toBe(200);
    expect(confirm.body.data.claimed).toBe(true);
    const setCookie = confirm.headers['set-cookie'];
    expect((Array.isArray(setCookie)?setCookie:[setCookie]).some((c: any) => String(c).startsWith('myller_customer_session='))).toBe(true);
    // token hash was looked up
    expect(prismaMock.accountClaimToken.findUnique).toHaveBeenCalledWith(expect.objectContaining({ where: { tokenHash } }));
  });

  it('A4: claim request generic for unknown email (no enumeration)', async () => {
    prismaMock.customer.findUnique.mockResolvedValue(null);
    const res = await request(app)
      .post('/api/v1/customer/auth/claim/request')
      .set('Origin', 'http://localhost:4173')
      .send({ email: 'naoexiste@myller.com' });
    expect(res.status).toBe(200);
    expect(res.body.data.requested).toBe(true);
    expect(res.body.data.debugClaimToken).toBeUndefined();
  });

  it('A4: claim confirm rejects expired token', async () => {
    const rawToken = 'a'.repeat(32);
    const tokenHash = createHash('sha256').update(rawToken).digest('hex');
    prismaMock.accountClaimToken.findUnique.mockResolvedValue({
      id: 't1', customerId: customer.id, expiresAt: new Date(Date.now() - 60000), usedAt: null,
      customer: { id: customer.id, email: customer.email, fullName: customer.fullName, passwordHash: null, isActive: true, sessionVersion: 0 },
    });
    const res = await request(app)
      .post('/api/v1/customer/auth/claim/confirm')
      .set('Origin', 'http://localhost:4173')
      .send({ email: customer.email, token: rawToken, password: 'NovaSenha@123', confirmPassword: 'NovaSenha@123' });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('INVALID_CLAIM');
  });

  it('A4: claim confirm rejects already used token (single-use)', async () => {
    const rawToken = 'b'.repeat(32);
    prismaMock.accountClaimToken.findUnique.mockResolvedValue({
      id: 't1', customerId: customer.id, expiresAt: new Date(Date.now() + 60000), usedAt: new Date(),
      customer: { id: customer.id, email: customer.email, fullName: customer.fullName, passwordHash: null, isActive: true, sessionVersion: 0 },
    });
    const res = await request(app)
      .post('/api/v1/customer/auth/claim/confirm')
      .set('Origin', 'http://localhost:4173')
      .send({ email: customer.email, token: rawToken, password: 'NovaSenha@123', confirmPassword: 'NovaSenha@123' });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('INVALID_CLAIM');
  });

  it('A4: claim confirm rejects when email does not match token owner', async () => {
    const rawToken = 'c'.repeat(32);
    prismaMock.accountClaimToken.findUnique.mockResolvedValue({
      id: 't1', customerId: customer.id, expiresAt: new Date(Date.now() + 60000), usedAt: null,
      customer: { id: customer.id, email: customer.email, fullName: customer.fullName, passwordHash: null, isActive: true, sessionVersion: 0 },
    });
    const res = await request(app)
      .post('/api/v1/customer/auth/claim/confirm')
      .set('Origin', 'http://localhost:4173')
      .send({ email: 'outro@myller.com', token: rawToken, password: 'NovaSenha@123', confirmPassword: 'NovaSenha@123' });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('INVALID_CLAIM');
  });

  it('A4: claim request invalidates previous unused tokens before creating new one', async () => {
    prismaMock.customer.findUnique.mockResolvedValue({ id: customer.id, email: customer.email, passwordHash: null, isActive: true });
    prismaMock.accountClaimToken.updateMany.mockResolvedValueOnce({ count: 2 });
    prismaMock.accountClaimToken.create.mockResolvedValue({ id: 't2' });
    const res = await request(app)
      .post('/api/v1/customer/auth/claim/request')
      .set('Origin', 'http://localhost:4173')
      .send({ email: customer.email });
    expect(res.status).toBe(200);
    expect(prismaMock.accountClaimToken.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { customerId: customer.id, usedAt: null },
    }));
    expect(prismaMock.accountClaimToken.create).toHaveBeenCalled();
  });

  it('A5: password change increments sessionVersion and old session becomes invalid', async () => {
    const { cookie } = await loginCustomer();
    // old session token has sv=0; after change DB has sv=1
    prismaMock.customer.findUnique
      .mockResolvedValueOnce({ ...customer, sessionVersion: 0 }) // requireCustomer on change-password
      .mockResolvedValueOnce({ ...customer, sessionVersion: 0 }) // change-password fetch current password
      .mockResolvedValue({ ...customer, sessionVersion: 1, passwordHash: customer.passwordHash }); // after change: old token must be rejected
    prismaMock.customer.update.mockResolvedValueOnce({ id: customer.id, email: customer.email, fullName: customer.fullName, sessionVersion: 1 });

    const change = await request(app)
      .post('/api/v1/customer/profile/change-password')
      .set('Origin', 'http://localhost:4173')
      .set('Cookie', cookie)
      .send({ currentPassword: 'Senha@123456', newPassword: 'NovaSenha@1234', confirmNewPassword: 'NovaSenha@1234' });
    expect(change.status).toBe(200);

    // Now old cookie (sv=0) should be rejected because DB sessionVersion is 1
    prismaMock.customer.findUnique.mockResolvedValueOnce({ ...customer, sessionVersion: 1, passwordHash: customer.passwordHash });
    const me = await request(app).get('/api/v1/customer/auth/me').set('Cookie', cookie);
    expect(me.status).toBe(401);
  });

  it('password reset request is generic and creates hashed token for existing active account', async () => {
    prismaMock.customer.findUnique.mockResolvedValue({ id: customer.id, isActive: true, passwordHash: customer.passwordHash });
    prismaMock.passwordResetToken.updateMany.mockResolvedValue({ count: 0 });
    prismaMock.passwordResetToken.create.mockResolvedValue({ id: 'rt1' });
    const res = await request(app)
      .post('/api/v1/customer/auth/password-reset/request')
      .set('Origin', 'http://localhost:4173')
      .send({ email: customer.email });
    expect(res.status).toBe(200);
    expect(res.body.data.message).toMatch(/instru/);
    expect(res.body.data.debugResetToken).toBeTruthy(); // test env only
    expect(prismaMock.passwordResetToken.create).toHaveBeenCalled();
    const arg = prismaMock.passwordResetToken.create.mock.calls[0]![0] as any;
    expect(arg.data.tokenHash).toMatch(/^[a-f0-9]{64}$/);
    expect(arg.data.customerId).toBe(customer.id);
  });

  it('password reset request is generic for unknown email (no enumeration)', async () => {
    prismaMock.customer.findUnique.mockResolvedValue(null);
    const res = await request(app)
      .post('/api/v1/customer/auth/password-reset/request')
      .set('Origin', 'http://localhost:4173')
      .send({ email: 'naoexiste@myller.com' });
    expect(res.status).toBe(200);
    expect(res.body.data.message).toMatch(/instru/);
    expect(res.body.data.debugResetToken).toBeUndefined();
    expect(prismaMock.passwordResetToken.create).not.toHaveBeenCalled();
  });

  it('password reset confirm rejects invalid/expired token', async () => {
    const rawToken = 'r'.repeat(32);
    const tokenHash = createHash('sha256').update(rawToken).digest('hex');
    prismaMock.customer.findUnique.mockResolvedValue({ id: customer.id, isActive: true });
    prismaMock.passwordResetToken.findUnique.mockResolvedValue({ id: 'rt1', customerId: customer.id, expiresAt: new Date(Date.now() - 1000), usedAt: null });
    const res = await request(app)
      .post('/api/v1/customer/auth/password-reset/confirm')
      .set('Origin', 'http://localhost:4173')
      .send({ email: customer.email, token: rawToken, password: 'NovaSenha@1234', confirmPassword: 'NovaSenha@1234' });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('INVALID_TOKEN');
    expect(prismaMock.passwordResetToken.findUnique).toHaveBeenCalledWith(expect.objectContaining({ where: { tokenHash } }));
  });

  it('password reset confirm sets new password, consumes token and invalidates sessions', async () => {
    const rawToken = 's'.repeat(32);
    const tokenHash = createHash('sha256').update(rawToken).digest('hex');
    prismaMock.customer.findUnique.mockResolvedValue({ id: customer.id, isActive: true });
    prismaMock.passwordResetToken.findUnique.mockResolvedValue({ id: 'rt1', customerId: customer.id, expiresAt: new Date(Date.now() + 600000), usedAt: null });
    prismaMock.passwordResetToken.updateMany.mockResolvedValueOnce({ count: 1 }).mockResolvedValueOnce({ count: 0 });
    prismaMock.customer.update.mockResolvedValue({ id: customer.id });
    const res = await request(app)
      .post('/api/v1/customer/auth/password-reset/confirm')
      .set('Origin', 'http://localhost:4173')
      .send({ email: customer.email, token: rawToken, password: 'NovaSenha@1234', confirmPassword: 'NovaSenha@1234' });
    expect(res.status).toBe(200);
    expect(prismaMock.customer.update).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: customer.id },
      data: expect.objectContaining({ sessionVersion: { increment: 1 } }),
    }));
  });

});
