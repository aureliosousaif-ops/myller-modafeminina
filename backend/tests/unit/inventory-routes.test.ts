import { beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import request from 'supertest';

const prismaMock = {
  productVariant: {
    count: vi.fn(),
    findMany: vi.fn(),
    findUnique: vi.fn(),
  },
  inventory: {
    create: vi.fn(),
    update: vi.fn(),
  },
  inventoryMovement: {
    count: vi.fn(),
    findMany: vi.fn(),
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

import { adminInventoryRouter } from '../../src/routes/admin-inventory.js';

function makeApp() {
  const app = express();
  app.use(express.json());
  app.use('/api/v1/admin', adminInventoryRouter);
  return app;
}

describe('admin inventory routes (unit)', () => {
  beforeEach(() => { vi.clearAllMocks(); });

  it('GET /inventory lists variants with stock summary', async () => {
    prismaMock.productVariant.count.mockResolvedValue(1);
    prismaMock.productVariant.findMany.mockResolvedValue([
      {
        id: 'v1', productId: 'p1', sizeId: 's1', isActive: true,
        product: { id: 'p1', name: 'Vestido', slug: 'vestido', isActive: true },
        size: { id: 's1', label: 'M', sortOrder: 1 },
        inventory: { quantityOnHand: 10, quantityReserved: 2, minStock: 1 },
      },
    ]);
    const res = await request(makeApp()).get('/api/v1/admin/inventory');
    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.data.items[0].quantityAvailable).toBe(8);
  });

  it('POST /inventory/movements rejects invalid payload', async () => {
    const res = await request(makeApp()).post('/api/v1/admin/inventory/movements').set('sec-fetch-site','same-origin').send({});
    expect(res.status).toBe(400);
  });

  it('POST /inventory/movements rejects negative-resulting movement', async () => {
    prismaMock.$transaction.mockImplementation(async (fn: (tx: typeof prismaMock) => unknown) => fn(prismaMock));
    prismaMock.productVariant.findUnique.mockResolvedValue({
      id: 'v1', inventory: { id: 'i1', quantityOnHand: 1, quantityReserved: 0, minStock: 0 },
      product: { id: 'p1', name: 'Vestido' }, size: { label: 'M' },
    });
    const res = await request(makeApp()).post('/api/v1/admin/inventory/movements').set('sec-fetch-site','same-origin').send({
      variantId: 'v1', type: 'OUT', quantity: 5,
    });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('NEGATIVE_STOCK');
  });

  it('POST /inventory/movements creates IN movement', async () => {
    prismaMock.$transaction.mockImplementation(async (fn: (tx: typeof prismaMock) => unknown) => fn(prismaMock));
    prismaMock.productVariant.findUnique.mockResolvedValue({
      id: 'v1', inventory: { id: 'i1', quantityOnHand: 1, quantityReserved: 0, minStock: 0 },
      product: { id: 'p1', name: 'Vestido' }, size: { label: 'M' },
    });
    prismaMock.inventory.update.mockResolvedValue({ id: 'i1', variantId: 'v1', quantityOnHand: 6, quantityReserved: 0, minStock: 0 });
    prismaMock.inventoryMovement.create.mockResolvedValue({ id: 'm1', variantId: 'v1', type: 'IN', quantity: 5, reason: null });
    const res = await request(makeApp()).post('/api/v1/admin/inventory/movements').set('sec-fetch-site','same-origin').send({
      variantId: 'v1', type: 'IN', quantity: 5,
    });
    expect(res.status).toBe(201);
    expect(res.body.success).toBe(true);
    expect(res.body.data.inventory.quantityOnHand).toBe(6);
  });

  it('GET /inventory/movements lists movements', async () => {
    prismaMock.inventoryMovement.count.mockResolvedValue(0);
    prismaMock.inventoryMovement.findMany.mockResolvedValue([]);
    const res = await request(makeApp()).get('/api/v1/admin/inventory/movements');
    expect(res.status).toBe(200);
    expect(res.body.data.items).toEqual([]);
  });
});
