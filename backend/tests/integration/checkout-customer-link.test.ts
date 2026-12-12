import { beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';

process.env.NODE_ENV = 'test';
process.env.ADMIN_SESSION_SECRET = 'test_admin_session_secret_1234567890_long';

const { prismaMock, getPrismaMock } = vi.hoisted(() => {
  const prismaMock = {
    customer: { findUnique: vi.fn(), update: vi.fn() },
    order: { findUnique: vi.fn(), create: vi.fn(), update: vi.fn() },
    product: { findUnique: vi.fn() },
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

const customer = {
  id: '22222222-2222-4222-8222-222222222222',
  fullName: 'Cliente Teste',
  email: 'cliente@myller.com',
  phone: '11999999999',
  isActive: true,
  passwordHash: '',
  sessionVersion: 0,
};

const product = {
  id: 'p1', externalKey: 'vestido-lua', name: 'Vestido Lua', isActive: true,
  pricePixCents: 10000, priceNormalCents: 12000,
  variants: [{ id: 'v1', isActive: true, size: { label: 'M' }, inventory: { quantityOnHand: 5, quantityReserved: 1 } }],
};

function orderPayload(overrides: any = {}) {
  return {
    customer: { fullName: 'Cliente Teste', email: 'cliente@myller.com', phone: '11999999999' },
    shippingAddress: { cep: '01001-000', street: 'Rua A', number: '10', complement: '', district: 'Centro', city: 'SP', state: 'SP' },
    items: [{ externalKey: 'vestido-lua', size: 'M', quantity: 1 }],
    paymentMethodPreference: 'PIX',
    idempotencyKey: 'order-link-0001',
    ...overrides,
  };
}

async function loginCustomerCookie() {
  prismaMock.customer.findUnique.mockResolvedValue({ ...customer });
  prismaMock.customer.update.mockResolvedValue({ ...customer });
  const res = await request(app)
    .post('/api/v1/customer/auth/login')
    .set('Origin', 'http://localhost:4173')
    .send({ email: customer.email, password: 'Senha@123456' });
  const setCookie = res.headers['set-cookie'];
  const cookie = (Array.isArray(setCookie) ? setCookie : [setCookie]).find((c: string | undefined) => c?.startsWith('myller_customer_session='));
  return cookie?.split(';')[0] as string;
}

describe('Checkout customer linkage (A2)', () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    _resetLoginRateLimitForTests();
    customer.passwordHash = await hashPassword('Senha@123456');
  });

  it('links order to authenticated customer session (never from payload)', async () => {
    const cookie = await loginCustomerCookie();
    prismaMock.customer.findUnique.mockResolvedValue({ ...customer });
    prismaMock.order.findUnique.mockResolvedValueOnce(null); // idempotency
    prismaMock.product.findUnique.mockResolvedValueOnce(product);
    prismaMock.order.create.mockResolvedValueOnce({ id: 'o1', code: 'MYL-AAAA1111', status: 'AWAITING_SHIPPING', paymentStatus: 'PENDING', subtotalCents: 10000, shippingCents: null, totalCents: null, paymentMethod: 'PIX' });

    const res = await request(app)
      .post('/api/v1/checkout/orders')
      .set('Origin', 'http://localhost:4173')
      .set('Cookie', cookie)
      .send({ ...orderPayload(), customerId: 'hacker-id' }); // must be ignored

    expect(res.status).toBe(201);
    expect(res.body.data.orderAccessToken).toBeTruthy();
    const createArg = prismaMock.order.create.mock.calls[0]![0] as any;
    expect(createArg.data.customerId).toBe(customer.id);
    expect(createArg.data.customerId).not.toBe('hacker-id');
    expect(createArg.data.accessTokenHash).toMatch(/^[a-f0-9]{64}$/);
  });

  it('keeps guest checkout working without customer session', async () => {
    prismaMock.order.findUnique.mockResolvedValueOnce(null);
    prismaMock.product.findUnique.mockResolvedValueOnce(product);
    prismaMock.order.create.mockResolvedValueOnce({ id: 'o2', code: 'MYL-AAAA2222', status: 'AWAITING_SHIPPING', paymentStatus: 'PENDING', subtotalCents: 10000, shippingCents: null, totalCents: null, paymentMethod: 'PIX' });

    const res = await request(app)
      .post('/api/v1/checkout/orders')
      .set('Origin', 'http://localhost:4173')
      .send({ ...orderPayload(), idempotencyKey: 'order-link-0002' });

    expect(res.status).toBe(201);
    const createArg = prismaMock.order.create.mock.calls[0]![0] as any;
    expect(createArg.data.customerId).toBeNull();
  });

  it('treats invalid/expired customer session as guest (no wrong linkage)', async () => {
    prismaMock.order.findUnique.mockResolvedValueOnce(null);
    prismaMock.product.findUnique.mockResolvedValueOnce(product);
    prismaMock.order.create.mockResolvedValueOnce({ id: 'o3', code: 'MYL-AAAA3333', status: 'AWAITING_SHIPPING', paymentStatus: 'PENDING', subtotalCents: 10000, shippingCents: null, totalCents: null, paymentMethod: 'PIX' });

    const res = await request(app)
      .post('/api/v1/checkout/orders')
      .set('Origin', 'http://localhost:4173')
      .set('Cookie', 'myller_customer_session=invalid.token.value')
      .send({ ...orderPayload(), idempotencyKey: 'order-link-0003' });

    expect(res.status).toBe(201);
    const createArg = prismaMock.order.create.mock.calls[0]![0] as any;
    expect(createArg.data.customerId).toBeNull();
  });

  it('fails with 503 when session validation infra fails (does not create unlinked order)', async () => {
    // Create a valid customer session cookie, then force DB failure during session validation.
    const cookie = await loginCustomerCookie();
    prismaMock.customer.findUnique.mockReset();
    prismaMock.customer.findUnique.mockRejectedValueOnce(new Error('db down'));
    const res = await request(app)
      .post('/api/v1/checkout/orders')
      .set('Origin', 'http://localhost:4173')
      .set('Cookie', cookie)
      .send({ ...orderPayload(), idempotencyKey: 'order-link-0004' });

    expect(res.status).toBe(503);
    expect(prismaMock.order.create).not.toHaveBeenCalled();
  });
});
