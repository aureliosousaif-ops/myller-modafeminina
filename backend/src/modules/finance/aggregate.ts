type FinancePayment = {
  id: string;
  orderId: string;
  status: 'PAID' | 'REFUNDED';
  amountCents: number;
  providerFeeCents: number | null;
  paidAt: Date | null;
  refundedAt: Date | null;
  updatedAt: Date;
  order: {
    id: string;
    subtotalCents: number;
    discountCents: number;
    shippingCents: number | null;
    items: Array<{
      productId: string | null;
      productNameSnapshot: string;
      collectionNameSnapshot: string | null;
      collectionSlugSnapshot: string | null;
      unitPriceCents: number;
      unitCostSnapshotCents: number | null;
      quantity: number;
      lineTotalCents: number;
    }>;
  };
};

type FinanceExpense = { amountCents: number };

type RankingRow = {
  name: string;
  slug?: string | null;
  unitsSold: number;
  revenueCents: number;
  costCents: number;
  unknownCostLines: number;
};

function upsertRanking(map: Map<string, RankingRow>, key: string, name: string, slug: string | null, item: FinancePayment['order']['items'][number], revenue: number) {
  const row = map.get(key) ?? { name, slug, unitsSold: 0, revenueCents: 0, costCents: 0, unknownCostLines: 0 };
  row.unitsSold += item.quantity;
  row.revenueCents += revenue;
  if (item.unitCostSnapshotCents == null) row.unknownCostLines += 1;
  else row.costCents += item.unitCostSnapshotCents * item.quantity;
  map.set(key, row);
}

function ranked(map: Map<string, RankingRow>) {
  return [...map.values()]
    .sort((a, b) => b.unitsSold - a.unitsSold || b.revenueCents - a.revenueCents)
    .map((row) => {
      const grossProfitCents = row.unknownCostLines ? null : row.revenueCents - row.costCents;
      return {
        ...row,
        costCents: row.unknownCostLines ? null : row.costCents,
        grossProfitCents,
        marginPercent: grossProfitCents == null || row.revenueCents === 0
          ? null
          : Number(((grossProfitCents / row.revenueCents) * 100).toFixed(2)),
      };
    });
}

function allocateDiscountCents(items: FinancePayment['order']['items'], discountCents: number) {
  const lineGross = items.reduce((total, item) => total + item.lineTotalCents, 0);
  if (lineGross <= 0 || discountCents <= 0) return items.map(() => 0);
  const discount = Math.min(discountCents, lineGross);
  const shares = items.map((item, index) => {
    const exact = discount * item.lineTotalCents / lineGross;
    return { index, cents: Math.floor(exact), remainder: exact - Math.floor(exact) };
  });
  let undistributed = discount - shares.reduce((total, share) => total + share.cents, 0);
  for (const share of [...shares].sort((a, b) => b.remainder - a.remainder || a.index - b.index)) {
    if (undistributed <= 0) break;
    share.cents++;
    undistributed--;
  }
  return shares.sort((a, b) => a.index - b.index).map((share) => share.cents);
}

export function aggregateFinance(payments: FinancePayment[], expenses: FinanceExpense[]) {
  // Only one terminal payment contributes per order, preventing retry attempts from
  // multiplying the order in sales totals. Query order is newest first.
  const terminalByOrder = new Map<string, FinancePayment>();
  for (const payment of payments) {
    if (!terminalByOrder.has(payment.orderId)) terminalByOrder.set(payment.orderId, payment);
  }
  const terminal = [...terminalByOrder.values()];
  const paid = terminal.filter((payment) => payment.status === 'PAID');
  const refunded = terminal.filter((payment) => payment.status === 'REFUNDED');
  const products = new Map<string, RankingRow>();
  const collections = new Map<string, RankingRow>();

  let productSalesGrossCents = 0;
  let shippingCollectedCents = 0;
  let discountsCents = 0;
  let collectedCents = 0;
  let knownCostOfGoodsCents = 0;
  let unknownCostLines = 0;
  let unitsSold = 0;
  let productRevenueNetCents = 0;
  const daily = new Map<string, { date: string; revenueCents: number; orders: number }>();
  for (const payment of paid) {
    const { order } = payment;
    productSalesGrossCents += order.subtotalCents;
    shippingCollectedCents += order.shippingCents ?? 0;
    discountsCents += order.discountCents;
    collectedCents += payment.amountCents;
    const date = new Date(payment.paidAt!).toISOString().slice(0, 10);
    const day = daily.get(date) ?? { date, revenueCents: 0, orders: 0 };
    day.revenueCents += payment.amountCents;
    day.orders++;
    daily.set(date, day);
    const discountShares = allocateDiscountCents(order.items, order.discountCents);
    for (const [index, item] of order.items.entries()) {
      const discountShare = discountShares[index] ?? 0;
      const lineRevenue = Math.max(0, item.lineTotalCents - discountShare);
      productRevenueNetCents += lineRevenue;
      unitsSold += item.quantity;
      if (item.unitCostSnapshotCents == null) unknownCostLines++;
      else knownCostOfGoodsCents += item.unitCostSnapshotCents * item.quantity;
      upsertRanking(products, item.productId || item.productNameSnapshot, item.productNameSnapshot, null, item, lineRevenue);
      const collectionName = item.collectionNameSnapshot || 'Coleção histórica não registrada';
      const collectionSlug = item.collectionSlugSnapshot;
      upsertRanking(collections, collectionSlug || collectionName, collectionName, collectionSlug, item, lineRevenue);
    }
  }

  const grossBillingCents = productSalesGrossCents + shippingCollectedCents;
  const recordedExpensesCents = expenses.reduce((total, expense) => total + expense.amountCents, 0);
  const recordedProviderFeesCents = terminal.reduce((total, payment) => total + (payment.providerFeeCents ?? 0), 0);
  const unknownFeePayments = terminal.filter((payment) => payment.providerFeeCents == null).length;
  const grossProfitCents = unknownCostLines ? null : productRevenueNetCents - knownCostOfGoodsCents;
  const netProfitCents = grossProfitCents == null || unknownFeePayments
    ? null
    : grossProfitCents - recordedProviderFeesCents - recordedExpensesCents;
  // Merchandise revenue excludes collected shipping; its fulfillment cost is not
  // silently assumed and must be entered as an explicit expense if known.
  const revenueNetOfDiscountsCents = productRevenueNetCents;

  return {
    summary: {
      grossBillingCents,
      paidOrderCount: paid.length,
      refundedOrderCount: refunded.length,
      refundedCents: refunded.reduce((total, payment) => total + payment.amountCents, 0),
      unitsSold,
      productSalesGrossCents,
      shippingCollectedCents,
      discountsCents,
      revenueNetOfDiscountsCents,
      collectedCents,
      productRevenueNetCents,
      knownCostOfGoodsCents,
      unknownCostLines,
      costCoverageComplete: unknownCostLines === 0,
      grossProfitCents,
      recordedProviderFeesCents,
      unknownFeePayments,
      feeCoverageComplete: unknownFeePayments === 0,
      recordedExpensesCents,
      netProfitCents,
      marginPercent: netProfitCents == null || revenueNetOfDiscountsCents === 0
        ? null
        : Number(((netProfitCents / revenueNetOfDiscountsCents) * 100).toFixed(2)),
    },
    products: ranked(products),
    collections: ranked(collections),
    revenueByDay: [...daily.values()].sort((a, b) => a.date.localeCompare(b.date)),
  };
}
