import { describe, expect, it } from 'vitest';
import { aggregateFinance } from '../../src/modules/finance/aggregate.js';

const payment = (overrides: Record<string, any> = {}) => ({
  id: 'pay-1',
  orderId: 'order-1',
  status: 'PAID' as const,
  amountCents: 9500,
  providerFeeCents: 300,
  paidAt: new Date('2026-12-10T12:00:00Z'),
  refundedAt: null,
  updatedAt: new Date('2026-12-10T12:01:00Z'),
  order: {
    id: 'order-1',
    subtotalCents: 10000,
    discountCents: 1000,
    shippingCents: 500,
    items: [{
      productId: 'product-1',
      productNameSnapshot: 'Vestido Lua',
      collectionNameSnapshot: 'Verão',
      collectionSlugSnapshot: 'verao',
      unitPriceCents: 10000,
      unitCostSnapshotCents: 3000,
      quantity: 1,
      lineTotalCents: 10000,
    }],
  },
  ...overrides,
});

describe('finance aggregation', () => {
  it('uses paid totals, discount, cost snapshots, provider fees and recorded expenses', () => {
    const result = aggregateFinance([payment()], [{ amountCents: 200 }]);
    expect(result.summary.grossBillingCents).toBe(10500);
    expect(result.summary.paidOrderCount).toBe(1);
    expect(result.summary.discountsCents).toBe(1000);
    expect(result.summary.revenueNetOfDiscountsCents).toBe(9500);
    expect(result.summary.knownCostOfGoodsCents).toBe(3000);
    expect(result.summary.grossProfitCents).toBe(6500);
    expect(result.summary.netProfitCents).toBe(6000);
    expect(result.summary.marginPercent).toBe(63.16);
    expect(result.products[0]!.grossProfitCents).toBe(6000);
    expect(result.collections[0]!.name).toBe('Verão');
  });

  it('does not count refunds as sales and never estimates missing historical cost or fee', () => {
    const refunded = payment({ id: 'pay-refund', status: 'REFUNDED', amountCents: 9500, providerFeeCents: null, refundedAt: new Date('2026-12-11T12:00:00Z') });
    const legacy = payment({
      id: 'pay-legacy',
      orderId: 'order-legacy',
      providerFeeCents: null,
      order: {
        ...payment().order,
        id: 'order-legacy',
        items: [{ ...payment().order.items[0], unitCostSnapshotCents: null }],
      },
    });
    const result = aggregateFinance([refunded, legacy], []);
    expect(result.summary.paidOrderCount).toBe(1);
    expect(result.summary.refundedOrderCount).toBe(1);
    expect(result.summary.refundedCents).toBe(9500);
    expect(result.summary.unknownCostLines).toBe(1);
    expect(result.summary.costCoverageComplete).toBe(false);
    expect(result.summary.feeCoverageComplete).toBe(false);
    expect(result.summary.grossProfitCents).toBeNull();
    expect(result.summary.netProfitCents).toBeNull();
    expect(result.products[0]!.grossProfitCents).toBeNull();
  });

  it('avoids division by zero in margin calculations', () => {
    const zero = payment({
      amountCents: 0,
      order: { ...payment().order, subtotalCents: 0, discountCents: 0, shippingCents: 0, items: [] },
    });
    expect(aggregateFinance([zero], []).summary.marginPercent).toBeNull();
  });

  it('deduplicates repeated paid attempts for a single order', () => {
    const latest = payment({ id: 'pay-latest', amountCents: 9500 });
    const previous = payment({ id: 'pay-previous', amountCents: 9500, updatedAt: new Date('2026-12-09T12:00:00Z') });
    const result = aggregateFinance([latest, previous], []);
    expect(result.summary.paidOrderCount).toBe(1);
    expect(result.summary.collectedCents).toBe(9500);
  });

  it('allocates order discounts exactly across product lines', () => {
    const order = payment().order;
    const threeLines = {
      ...order,
      subtotalCents: 3,
      discountCents: 1,
      items: [0, 1, 2].map((index) => ({
        ...order.items[0]!,
        productId: `product-${index}`,
        productNameSnapshot: `Item ${index}`,
        lineTotalCents: 1,
        unitPriceCents: 1,
      })),
    };
    const result = aggregateFinance([payment({ amountCents: 2, order: threeLines })], []);
    expect(result.products.reduce((sum, item) => sum + item.revenueCents, 0)).toBe(2);
  });
});
