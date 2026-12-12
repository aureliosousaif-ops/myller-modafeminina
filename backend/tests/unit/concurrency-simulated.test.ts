import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * SIMULATED concurrency tests (mocks only).
 * These validate code-path decisions, NOT real PostgreSQL row locking/serialization.
 * Real concurrency must be validated with TEST_DATABASE_URL + parallel transactions.
 */

const { prismaMock } = vi.hoisted(() => ({
  prismaMock: {
    orderItem: { findMany: vi.fn() },
    inventoryMovement: { findUnique: vi.fn() },
    $transaction: vi.fn(),
  },
}));

import { releaseReservation } from '../../src/routes/checkout-payments.js';

describe('releaseReservation (simulated concurrency, mocked)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    prismaMock.orderItem.findMany.mockResolvedValue([{ variantId: 'v1', quantity: 1 }]);
  });

  it('does not decrement twice when same idempotency key is retried (simulated)', async () => {
    // First call: no existing movement, lock row, create movement, decrement succeeds.
    const tx1 = {
      $queryRaw: vi.fn().mockResolvedValue([{ variant_id: 'v1', quantity_reserved: 1 }]),
      inventoryMovement: { findFirst: vi.fn().mockResolvedValue(null), create: vi.fn().mockResolvedValue({}) },
      inventory: { updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
    };
    prismaMock.$transaction.mockImplementationOnce(async (fn: any) => fn(tx1));
    await releaseReservation(prismaMock as any, 'o1', 'pay1', 'release:pay1:expired');
    expect(tx1.inventory.updateMany).toHaveBeenCalledTimes(1);

    // Second call: movement already exists with same key => idempotent, no decrement.
    const tx2 = {
      $queryRaw: vi.fn().mockResolvedValue([{ variant_id: 'v1', quantity_reserved: 0 }]),
      inventoryMovement: { findFirst: vi.fn().mockResolvedValue({ id: 'm1', idempotencyKey: 'release:pay1:expired:v1', quantity: 1, orderId: 'o1', paymentId: 'pay1', type: 'RELEASE' }), create: vi.fn() },
      inventory: { updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
    };
    prismaMock.$transaction.mockImplementationOnce(async (fn: any) => fn(tx2));
    await releaseReservation(prismaMock as any, 'o1', 'pay1', 'release:pay1:expired');
    expect(tx2.inventory.updateMany).not.toHaveBeenCalled();
    expect(tx2.inventoryMovement.create).not.toHaveBeenCalled();
  });

  it('rejects different release key for same payment+variant (simulated)', async () => {
    const tx = {
      $queryRaw: vi.fn().mockResolvedValue([{ variant_id: 'v1', quantity_reserved: 1 }]),
      inventoryMovement: { findFirst: vi.fn().mockResolvedValue({ id: 'm1', idempotencyKey: 'release:pay1:expired:v1', quantity: 1, orderId: 'o1', paymentId: 'pay1', type: 'RELEASE' }), create: vi.fn() },
      inventory: { updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
    };
    prismaMock.$transaction.mockImplementation(async (fn: any) => fn(tx));

    await expect(releaseReservation(prismaMock as any, 'o1', 'pay1', 'release:pay1:manual')).rejects.toMatchObject({ code: 'RELEASE_ALREADY_EXISTS' });
    expect(tx.inventory.updateMany).not.toHaveBeenCalled();
  });

  it('fails when conditional decrement cannot be applied (simulated insufficient reserved qty)', async () => {
    const tx = {
      $queryRaw: vi.fn().mockResolvedValue([{ variant_id: 'v1', quantity_reserved: 0 }]),
      inventoryMovement: { findFirst: vi.fn().mockResolvedValue(null), create: vi.fn().mockResolvedValue({}) },
      inventory: { updateMany: vi.fn().mockResolvedValue({ count: 0 }) },
    };
    prismaMock.$transaction.mockImplementation(async (fn: any) => fn(tx));
    await expect(releaseReservation(prismaMock as any, 'o1', 'pay1', 'release:pay1:expired')).rejects.toMatchObject({ code: 'RESERVATION_RELEASE_INCONSISTENCY' });
  });
});
