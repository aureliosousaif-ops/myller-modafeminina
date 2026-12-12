import { beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';

process.env.NODE_ENV = 'test';
process.env.ADMIN_SESSION_SECRET = 'test_admin_session_secret_1234567890_long';

const { prismaMock, getPrismaMock } = vi.hoisted(() => {
  const prismaMock = {
    customer: { findUnique: vi.fn(), update: vi.fn() },
    order: { findUnique: vi.fn(), update: vi.fn() },
    payment: { findUnique: vi.fn() },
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
import { createHash } from 'node:crypto';

const token = 'tokentest_1234567890_abcdefghijklmnopqrstuvwxyz';
const tokenHash = createHash('sha256').update(token).digest('hex');
const baseOrder = {
  id: '11111111-1111-4111-8111-111111111111',
  code: 'MYL-TEST1234',
  status: 'PENDING',
  paymentStatus: 'PENDING',
  shippingCents: 1500,
  totalCents: 11500,
  subtotalCents: 10000,
  currency: 'BRL',
  paymentMethod: 'PIX',
  createdAt: new Date('2026-01-01T00:00:00Z'),
  customerId: null,
  accessTokenHash: tokenHash,
};

describe('A1 order access protection', () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    _resetLoginRateLimitForTests();
  });

  it('denies order read without token (UUID alone not enough)', async () => {
    prismaMock.order.findUnique.mockResolvedValue({ ...baseOrder });
    const res = await request(app).get(`/api/v1/checkout/orders/${baseOrder.id}`);
    expect(res.status).toBe(404);
  });

  it('denies order read with invalid token', async () => {
    prismaMock.order.findUnique.mockResolvedValue({ ...baseOrder });
    const res = await request(app)
      .get(`/api/v1/checkout/orders/${baseOrder.id}`)
      .set('x-order-access-token', 'wrong-token');
    expect(res.status).toBe(404);
  });

  it('allows order read with valid token and returns minimal safe fields', async () => {
    prismaMock.order.findUnique.mockResolvedValue({ ...baseOrder, shippingRecipientName: 'Nome', shippingPhone: '11999', shippingStreet: 'Rua X' });
    const res = await request(app)
      .get(`/api/v1/checkout/orders/${baseOrder.id}`)
      .set('x-order-access-token', token);
    expect(res.status).toBe(200);
    expect(res.body.data.order.id).toBe(baseOrder.id);
    expect(res.body.data.order.code).toBe(baseOrder.code);
    expect(res.body.data.order).not.toHaveProperty('accessTokenHash');
    expect(res.body.data.order).not.toHaveProperty('customerId');
    expect(res.body.data.order).not.toHaveProperty('shippingRecipientName');
    expect(res.body.data.order).not.toHaveProperty('shippingPhone');
    expect(res.body.data.order).not.toHaveProperty('shippingStreet');
  });

  it('allows authenticated owner session to read own order without token', async () => {
    const passwordHash = await hashPassword('Senha@123456');
    // login
    prismaMock.customer.findUnique.mockResolvedValueOnce({ id: 'c1', fullName: 'Cliente', email: 'cliente@myller.com', phone: '11999', isActive: true, passwordHash, sessionVersion: 0 });
    prismaMock.customer.update.mockResolvedValueOnce({});
    const login = await request(app).post('/api/v1/customer/auth/login').set('Origin', 'http://localhost:4173').send({ email: 'cliente@myller.com', password: 'Senha@123456' });
    const setCookie = login.headers['set-cookie'];
    const cookie = (Array.isArray(setCookie) ? setCookie : [setCookie]).find((c: string | undefined) => c?.startsWith('myller_customer_session='))?.split(';')[0] as string;
    expect(login.status).toBe(200);

    // require-customer / inspectOptionalCustomer lookup
    prismaMock.customer.findUnique.mockResolvedValueOnce({ id: 'c1', email: 'cliente@myller.com', fullName: 'Cliente', isActive: true, passwordHash, sessionVersion: 0 });
    prismaMock.order.findUnique.mockResolvedValue({ ...baseOrder, customerId: 'c1' });
    const res = await request(app).get(`/api/v1/checkout/orders/${baseOrder.id}`).set('Cookie', cookie);
    expect(res.status).toBe(200);
    expect(res.body.data.order.id).toBe(baseOrder.id);
  });

  it('denies payment status without token', async () => {
    prismaMock.payment.findUnique.mockResolvedValue({
      id: 'pay1', status: 'PENDING', expiresAt: new Date(Date.now() + 600000), orderId: baseOrder.id,
      order: { ...baseOrder },
      amountCents: 11500, paidAt: null, metadata: {},
    });
    const res = await request(app).get('/api/v1/checkout/payments/pay1/status');
    expect(res.status).toBe(404);
  });

  it('denies order read when token is provided only in URL query (?t=)', async () => {
    prismaMock.order.findUnique.mockResolvedValue({ ...baseOrder });
    const res = await request(app).get(`/api/v1/checkout/orders/${baseOrder.id}?t=${encodeURIComponent(token)}`);
    expect(res.status).toBe(404);
  });

  it('denies payment-options without token', async () => {
    prismaMock.order.findUnique.mockResolvedValue({ ...baseOrder, items: [] });
    const res = await request(app).get(`/api/v1/checkout/orders/${baseOrder.id}/payment-options`);
    expect(res.status).toBe(404);
  });

  it('allows payment-options with valid header token', async () => {
    prismaMock.order.findUnique.mockResolvedValue({
      ...baseOrder,
      items: [{ quantity: 1, unitPriceCents: 10000, product: { pricePixCents: 10000, priceNormalCents: 12000 } }],
    });
    const res = await request(app)
      .get(`/api/v1/checkout/orders/${baseOrder.id}/payment-options`)
      .set('x-order-access-token', token);
    expect(res.status).toBe(200);
    expect(res.body.data.options.pix.available).toBe(true);
  });

  it('denies payment status when token is provided only in URL query (?t=)', async () => {
    prismaMock.payment.findUnique.mockResolvedValue({
      id: 'pay1', status: 'PENDING', expiresAt: new Date(Date.now() + 600000), orderId: baseOrder.id,
      order: { ...baseOrder },
      amountCents: 11500, paidAt: null, metadata: {},
    });
    const res = await request(app).get(`/api/v1/checkout/payments/pay1/status?t=${encodeURIComponent(token)}`);
    expect(res.status).toBe(404);
  });

  it('CORS preflight allows x-order-access-token header for trusted origin', async () => {
    const res = await request(app)
      .options('/api/v1/checkout/orders/11111111-1111-4111-8111-111111111111')
      .set('Origin', 'http://localhost:4173')
      .set('Access-Control-Request-Method', 'GET')
      .set('Access-Control-Request-Headers', 'content-type,x-order-access-token');
    expect(res.status).toBe(204);
    expect(String(res.headers['access-control-allow-headers'] || '').toLowerCase()).toContain('x-order-access-token');
  });
});
