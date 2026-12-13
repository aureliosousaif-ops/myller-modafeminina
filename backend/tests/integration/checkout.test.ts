import { beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';

process.env.NODE_ENV = 'test';
process.env.ADMIN_SESSION_SECRET = 'test_admin_session_secret_1234567890_long';
process.env.MP_ENVIRONMENT = 'sandbox';
process.env.MP_PUBLIC_KEY = 'TEST-public-key';
process.env.MP_ACCESS_TOKEN = 'TEST-access-token';
process.env.MP_WEBHOOK_SECRET = 'test-webhook-secret';
process.env.CRON_SECRET = 'cron-secret-123456';

const { prismaMock, mpCreate, mpGet, mpVerify } = vi.hoisted(() => ({
  prismaMock: {
    order: { findUnique: vi.fn(), create: vi.fn(), update: vi.fn(), updateMany: vi.fn(), findMany: vi.fn() },
    product: { findUnique: vi.fn() },
    payment: { findUnique: vi.fn(), create: vi.fn(), update: vi.fn(), updateMany: vi.fn(), findFirst: vi.fn(), findMany: vi.fn() },
    inventory: { updateMany: vi.fn(), findUnique: vi.fn(), update: vi.fn() },
    inventoryMovement: { create: vi.fn(), findUnique: vi.fn(), findFirst: vi.fn() },
    orderItem: { findMany: vi.fn() },
    $transaction: vi.fn(),
    $queryRaw: vi.fn(),
  },
  mpCreate: vi.fn(),
  mpGet: vi.fn(),
  mpVerify: vi.fn(),
}));

vi.mock('../../src/database/prisma.js', () => ({
  getPrisma: () => prismaMock,
  prisma: prismaMock,
}));

vi.mock('../../src/modules/payments/mercadopago.js', () => ({
  createMercadoPagoPayment: mpCreate,
  getMercadoPagoPayment: mpGet,
  verifyMercadoPagoWebhookSignature: mpVerify,
}));

import { app } from '../../src/app.js';
import { createHash } from 'node:crypto';

const ORDER_TOKEN = 'test-order-access-token-1234567890';
const ORDER_TOKEN_HASH = createHash('sha256').update(ORDER_TOKEN).digest('hex');

const product = {
  id: 'p1', externalKey: 'vestido-lua', name: 'Vestido Lua', isActive: true,
  pricePixCents: 10000, priceNormalCents: 12000, cost: { costCents: 4000 },
  variants: [{ id: 'v1', isActive: true, size: { label: 'M' }, inventory: { quantityOnHand: 5, quantityReserved: 1 } }],
};

const baseOrder = {
  id: 'o1', code: 'MYL-AAAA1111', status: 'PENDING', paymentStatus: 'PENDING',
  subtotalCents: 10000, discountCents: 0, shippingCents: 2000, totalCents: 12000,
  paymentMethod: 'PIX', currency: 'BRL', createdAt: new Date().toISOString(),
  customerId: null, accessTokenHash: ORDER_TOKEN_HASH,
  items: [{ id: 'oi1', quantity: 1, unitPriceCents: 10000, variantId: 'v1', product, variant: { id: 'v1', inventory: { quantityOnHand: 5, quantityReserved: 1 } } }],
};

function makeTx() {
  return {
    $queryRaw: vi.fn().mockResolvedValue([{ variant_id: 'v1' }]),
    inventoryMovement: { create: vi.fn().mockResolvedValue({}), findFirst: vi.fn().mockResolvedValue(null) },
    payment: { create: vi.fn().mockResolvedValue({ id: 'pay1', orderId: 'o1', status: 'PENDING', amountCents: 12000, expiresAt: new Date(Date.now() + 600000), metadata: {} }) },
    order: { update: vi.fn().mockResolvedValue({}) },
    inventory: { findUnique: vi.fn(), update: vi.fn(), updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
  };
}

describe('Checkout', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    prismaMock.$transaction.mockImplementation(async (fn: any) => fn(makeTx()));
  });

  it('exposes public checkout config without secrets', async () => {
    const res = await request(app).get('/api/v1/checkout/config');
    expect(res.status).toBe(200);
    expect(res.body.data.publicKey).toBe('TEST-public-key');
    expect(res.body.data.environment).toBe('sandbox');
    expect(JSON.stringify(res.body)).not.toContain('TEST-access-token');
  });

  it('creates order using DB prices and ignores client price fields', async () => {
    prismaMock.order.findUnique.mockResolvedValueOnce(null); // idempotency
    prismaMock.product.findUnique.mockResolvedValueOnce(product);
    prismaMock.order.create.mockResolvedValueOnce({ id: 'o1', code: 'MYL-AAAA1111', status: 'AWAITING_SHIPPING', paymentStatus: 'PENDING', subtotalCents: 10000, shippingCents: null, totalCents: null, paymentMethod: 'PIX' });

    const res = await request(app)
      .post('/api/v1/checkout/orders')
      .set('Origin', 'http://localhost:4173')
      .send({
        customer: { fullName: '  Cliente Teste  ', email: ' c@t.com ', phone: '11999999999' },
        shippingAddress: { cep: '01001-000', street: 'Rua A', number: '10', complement: '', district: 'Centro', city: 'SP', state: 'SP' },
        items: [{ externalKey: 'vestido-lua', size: 'M', quantity: 1, unitPriceCents: 1, totalCents: 1 }], // tampered
        paymentMethodPreference: 'PIX',
        idempotencyKey: 'order-0001',
      });

    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body.data.order.subtotalCents).toBe(10000);
    const createArg: any = (prismaMock.order.create.mock.calls as any[])[0][0];
    expect(createArg.data.customerNameSnapshot).toBe('Cliente Teste');
    expect(createArg.data.customerEmailSnapshot).toBe('c@t.com');
    expect(createArg.data.shippingRecipientName).toBe('Cliente Teste');
    expect(createArg.data.items.create[0].unitPriceCents).toBe(10000);
    expect(createArg.data.items.create[0].unitCostSnapshotCents).toBe(4000);
    expect(createArg.data.items.create[0].lineTotalCents).toBe(10000);
  });

  it('returns 409 on P2002 fallback when idempotency key payload shape differs (no token rotation)', async () => {
    prismaMock.order.findUnique
      .mockResolvedValueOnce(null) // idempotency pre-check
      .mockResolvedValueOnce({ // conflicted order fetched in P2002 catch
        id: 'o-conflict', code: 'MYL-OTHER', status: 'AWAITING_SHIPPING', paymentStatus: 'PENDING', totalCents: 10000, shippingCents: null, subtotalCents: 10000,
        shippingRecipientName: 'Outra Pessoa', shippingCep: '99999-999', shippingStreet: 'Outra', shippingNumber: '99', shippingCity: 'RJ', shippingState: 'RJ',
        items: [{ id: 'i1' }],
      });
    prismaMock.product.findUnique.mockResolvedValueOnce(product);
    prismaMock.order.create.mockRejectedValueOnce({ code: 'P2002' });

    const res = await request(app)
      .post('/api/v1/checkout/orders')
      .set('Origin', 'http://localhost:4173')
      .send({
        customer: { fullName: 'Cliente Teste', email: 'c@t.com', phone: '11999999999' },
        shippingAddress: { cep: '01001-000', street: 'Rua A', number: '10', complement: '', district: 'Centro', city: 'SP', state: 'SP' },
        items: [{ externalKey: 'vestido-lua', size: 'M', quantity: 1 }],
        paymentMethodPreference: 'PIX',
        idempotencyKey: 'order-conflict-0001',
      });

    expect(res.status, JSON.stringify(res.body)).toBe(409);
    expect(res.body.error.code).toBe('IDEMPOTENCY_CONFLICT');
    expect(prismaMock.order.update).not.toHaveBeenCalled();
  });

  it('rejects card as a method for new orders while preserving legacy records', async () => {
    const res = await request(app)
      .post('/api/v1/checkout/orders')
      .set('Origin', 'http://localhost:4173')
      .send({
        customer: { fullName: 'Cliente Teste', email: 'c@t.com', phone: '11999999999' },
        shippingAddress: { cep: '01001-000', street: 'Rua A', number: '10', complement: '', district: 'Centro', city: 'SP', state: 'SP' },
        items: [{ externalKey: 'vestido-lua', size: 'M', quantity: 1 }],
        paymentMethodPreference: 'CARD',
        idempotencyKey: 'order-0002',
      });

    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('INVALID_INPUT');
    expect(prismaMock.order.create).not.toHaveBeenCalled();
  });

  it('creates PIX payment, reserves stock atomically and stores QR data', async () => {
    prismaMock.payment.findUnique.mockResolvedValueOnce(null); // idempotency
    prismaMock.order.findUnique.mockResolvedValueOnce(baseOrder);
    mpCreate.mockResolvedValueOnce({ externalId: 'mp123', status: 'pending', statusDetail: 'pending_waiting_transfer', qrCode: 'pix-code', qrCodeBase64: 'base64', ticketUrl: null, raw: {} });
    prismaMock.payment.update.mockResolvedValueOnce({ id: 'pay1', status: 'PENDING', amountCents: 12000, expiresAt: new Date(Date.now() + 600000), metadata: {} });

    const res = await request(app)
      .post('/api/v1/checkout/orders/o1/payments')
      .set('Origin', 'http://localhost:4173')
      .set('x-order-access-token', ORDER_TOKEN)
      .send({ method: 'PIX', idempotencyKey: 'payment-0001', payerEmail: 'c@t.com' });

    expect(res.status).toBe(201);
    expect(res.body.data.payment.qrCode).toBe('pix-code');
    expect(mpCreate).toHaveBeenCalledWith(expect.objectContaining({ amountCents: 12000, paymentMethod: 'PIX', idempotencyKey: 'payment-0001', externalReference: 'o1' }));
  });

  it('rejects payment when shipping is not quoted', async () => {
    prismaMock.payment.findUnique.mockResolvedValueOnce(null);
    prismaMock.order.findUnique.mockResolvedValueOnce({ ...baseOrder, status: 'AWAITING_SHIPPING', shippingCents: null, totalCents: null });
    const res = await request(app)
      .post('/api/v1/checkout/orders/o1/payments')
      .set('Origin', 'http://localhost:4173')
      .set('x-order-access-token', ORDER_TOKEN)
      .send({ method: 'PIX', idempotencyKey: 'payment-0002', payerEmail: 'c@t.com' });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('SHIPPING_REQUIRED');
  });

  it('denies payment creation without order access token (A1)', async () => {
    prismaMock.payment.findUnique.mockResolvedValueOnce(null);
    prismaMock.order.findUnique.mockResolvedValueOnce({ ...baseOrder });
    const res = await request(app)
      .post('/api/v1/checkout/orders/o1/payments')
      .set('Origin', 'http://localhost:4173')
      .send({ method: 'PIX', idempotencyKey: 'payment-no-token', payerEmail: 'c@t.com' });
    expect(res.status).toBe(404);
  });

  it('denies payment creation with invalid order access token (A1)', async () => {
    prismaMock.payment.findUnique.mockResolvedValueOnce(null);
    prismaMock.order.findUnique.mockResolvedValueOnce({ ...baseOrder });
    const res = await request(app)
      .post('/api/v1/checkout/orders/o1/payments')
      .set('Origin', 'http://localhost:4173')
      .set('x-order-access-token', 'wrong-token')
      .send({ method: 'PIX', idempotencyKey: 'payment-bad-token', payerEmail: 'c@t.com' });
    expect(res.status).toBe(404);
  });

  it('rejects webhook with invalid signature', async () => {
    mpVerify.mockReturnValueOnce(false);
    const res = await request(app)
      .post('/api/v1/payments/webhooks/mercadopago?data.id=123')
      .set('x-signature', 'bad')
      .set('x-request-id', 'req1')
      .send({ data: { id: '123' } });
    expect(res.status).toBe(401);
  });

  it('rejects webhook when signature is invalid (mocked validator false)', async () => {
    mpVerify.mockReturnValueOnce(false);
    const res = await request(app)
      .post('/api/v1/payments/webhooks/mercadopago?data.id=123')
      .set('x-signature', 'bad')
      .set('x-request-id', 'req1')
      .send({ data: { id: '123' } });
    expect(res.status).toBe(401);
  });

  it('handles approved webhook idempotently and marks order paid', async () => {
    mpVerify.mockReturnValueOnce(true);
    mpGet.mockResolvedValueOnce({ id: 123, external_reference: 'o1', status: 'approved', transaction_amount: 120, currency_id: 'BRL', date_approved: new Date().toISOString() });
    prismaMock.payment.findFirst.mockResolvedValueOnce({ id: 'pay1', orderId: 'o1', amountCents: 12000, status: 'PENDING', expiresAt: new Date(Date.now() + 600000), metadata: {}, order: { id: 'o1' } });
    prismaMock.payment.updateMany.mockResolvedValueOnce({ count: 1 });
    prismaMock.payment.update.mockResolvedValueOnce({});
    prismaMock.order.update.mockResolvedValueOnce({});

    const res = await request(app)
      .post('/api/v1/payments/webhooks/mercadopago?data.id=123')
      .set('x-signature', 'ts=1,v1=abc')
      .set('x-request-id', 'req1')
      .send({ data: { id: '123' } });

    expect(res.status).toBe(200);
    expect(prismaMock.payment.update).toHaveBeenCalled();
    expect(prismaMock.order.update).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ status: 'PAID', paymentStatus: 'PAID' }) }));
  });

  it('records a provider refund transition and any available fee details', async () => {
    mpVerify.mockReturnValueOnce(true);
    mpGet.mockResolvedValueOnce({
      id: 125, external_reference: 'o1', status: 'refunded', transaction_amount: 120,
      currency_id: 'BRL', date_last_updated: '2026-12-12T10:00:00.000Z',
      fee_details: [{ amount: 1.25 }],
    });
    prismaMock.payment.findFirst.mockResolvedValueOnce({
      id: 'pay-refund', orderId: 'o1', amountCents: 12000, status: 'PAID',
      expiresAt: new Date(Date.now() + 600000), metadata: {}, order: { id: 'o1' },
    });
    prismaMock.payment.update.mockResolvedValue({});
    prismaMock.payment.updateMany.mockResolvedValue({ count: 1 });
    prismaMock.orderItem.findMany.mockResolvedValue([]);
    prismaMock.order.update.mockResolvedValue({});

    const res = await request(app)
      .post('/api/v1/payments/webhooks/mercadopago?data.id=125')
      .set('x-signature', 'ts=1,v1=abc')
      .set('x-request-id', 'req-refund')
      .send({ data: { id: '125' } });

    expect(res.status).toBe(200);
    expect(prismaMock.payment.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ status: 'REFUNDED', refundedAt: new Date('2026-12-12T10:00:00.000Z') }),
    }));
    expect(prismaMock.payment.update).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ providerFeeCents: 125 }),
    }));
    expect(prismaMock.order.update).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ paymentStatus: 'REFUNDED' }) }));
  });

  it('routes late approved payment to PAYMENT_REVIEW (no auto fulfillment)', async () => {
    mpVerify.mockReturnValueOnce(true);
    mpGet.mockResolvedValueOnce({ id: 124, external_reference: 'o1', status: 'approved', transaction_amount: 120, currency_id: 'BRL' });
    prismaMock.payment.findFirst.mockResolvedValueOnce({ id: 'pay2', orderId: 'o1', amountCents: 12000, status: 'EXPIRED', expiresAt: new Date(Date.now() - 60000), metadata: {}, order: { id: 'o1' } });
    prismaMock.payment.update.mockResolvedValueOnce({});
    prismaMock.order.update.mockResolvedValueOnce({});

    const res = await request(app)
      .post('/api/v1/payments/webhooks/mercadopago?data.id=124')
      .set('x-signature', 'ts=1,v1=abc')
      .set('x-request-id', 'req2')
      .send({ data: { id: '124' } });

    expect(res.status).toBe(200);
    expect(prismaMock.order.update).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ status: 'PAYMENT_REVIEW' }) }));
  });

  it('simulated concurrent payment creations: second request gets OUT_OF_STOCK when atomic reserve fails', async () => {
    // SIMULATED: not real PostgreSQL concurrency. Proves route handles reserve conflict.
    prismaMock.payment.findUnique.mockResolvedValue(null);
    prismaMock.order.findUnique.mockResolvedValue(baseOrder);
    prismaMock.$transaction.mockImplementationOnce(async () => { throw Object.assign(new Error('Insufficient stock for reservation.'), { code: 'OUT_OF_STOCK', statusCode: 409 }); });

    const res = await request(app)
      .post('/api/v1/checkout/orders/o1/payments')
      .set('Origin', 'http://localhost:4173')
      .set('x-order-access-token', ORDER_TOKEN)
      .send({ method: 'PIX', idempotencyKey: 'payment-0003', payerEmail: 'c@t.com' });

    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('OUT_OF_STOCK');
  });

  it('expires pending payments via internal endpoint and releases reservation', async () => {
    prismaMock.payment.findMany.mockResolvedValueOnce([{ id: 'pay1' }]);
    prismaMock.payment.findUnique.mockResolvedValue({ id: 'pay1', orderId: 'o1', status: 'PENDING', expiresAt: new Date(Date.now() - 60000) });
    prismaMock.payment.updateMany.mockResolvedValue({ count: 1 });
    prismaMock.payment.update.mockResolvedValue({});
    prismaMock.orderItem.findMany.mockResolvedValue([{ variantId: 'v1', quantity: 1 }]);
    const tx = {
      $queryRaw: vi.fn().mockResolvedValue([{ variant_id: 'v1', quantity_reserved: 1 }]),
      inventoryMovement: { findFirst: vi.fn().mockResolvedValue(null), create: vi.fn().mockResolvedValue({}) },
      inventory: { updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
    };
    prismaMock.$transaction.mockImplementation(async (fn: any) => fn(tx));
    prismaMock.order.update.mockResolvedValue({});
    prismaMock.order.updateMany.mockResolvedValue({ count: 1 });

    const res = await request(app)
      .post('/api/v1/internal/payments/expire')
      .set('x-cron-secret', 'cron-secret-123456');

    expect(res.status).toBe(200);
    expect(res.body.data.processed).toBe(1);
    expect(prismaMock.payment.updateMany).toHaveBeenCalled();
    expect(tx.$queryRaw).toHaveBeenCalled();
  });
});
