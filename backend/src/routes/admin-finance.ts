import { Router } from 'express';
import { z } from 'zod';
import { getPrisma } from '../database/prisma.js';
import { requireAdmin } from '../middlewares/require-admin.js';
import { requireAdminRoles } from '../middlewares/require-admin-role.js';
import { isTrustedOrigin } from '../shared/security/session.js';
import { aggregateFinance } from '../modules/finance/aggregate.js';

export const adminFinanceRouter = Router();
adminFinanceRouter.use(requireAdmin, requireAdminRoles('OWNER', 'ADMIN'));

function getRange(query: Record<string, unknown>) {
  const today = new Date();
  const defaultTo = new Date(today);
  defaultTo.setUTCHours(0, 0, 0, 0);
  defaultTo.setUTCDate(defaultTo.getUTCDate() + 1);
  const defaultFrom = new Date(defaultTo);
  defaultFrom.setUTCDate(defaultFrom.getUTCDate() - 30);
  const fromRaw = typeof query.from === 'string' ? query.from : '';
  const toRaw = typeof query.to === 'string' ? query.to : '';
  const from = fromRaw ? new Date(`${fromRaw}T00:00:00.000Z`) : defaultFrom;
  const toDay = toRaw ? new Date(`${toRaw}T00:00:00.000Z`) : new Date(defaultTo.getTime() - 86_400_000);
  const exclusiveTo = toRaw ? new Date(toDay.getTime() + 86_400_000) : defaultTo;
  if (Number.isNaN(from.getTime()) || Number.isNaN(toDay.getTime()) || from >= exclusiveTo || toDay >= defaultTo) return null;
  return { from, to: toDay, exclusiveTo };
}

const expenseSchema = z.object({
  description: z.string().trim().min(2).max(180),
  category: z.string().trim().max(80).optional().nullable(),
  amountCents: z.number().int().min(1).max(100_000_000),
  incurredAt: z.string().datetime({ offset: true }),
});

async function readFinance(from: Date, to: Date) {
  const prisma = getPrisma();
  const [payments, expenses] = await Promise.all([
    prisma.payment.findMany({
      where: {
        OR: [
          { status: 'PAID', paidAt: { gte: from, lt: to } },
          { status: 'REFUNDED', refundedAt: { gte: from, lt: to } },
        ],
      },
      orderBy: [{ updatedAt: 'desc' }, { paidAt: 'desc' }],
      select: {
        id: true, orderId: true, status: true, amountCents: true, providerFeeCents: true, paidAt: true, refundedAt: true, updatedAt: true,
        order: {
          select: {
            id: true, subtotalCents: true, discountCents: true, shippingCents: true,
            items: { select: {
              productId: true, productNameSnapshot: true, collectionNameSnapshot: true, collectionSlugSnapshot: true,
              unitPriceCents: true, unitCostSnapshotCents: true, quantity: true, lineTotalCents: true,
            } },
          },
        },
      },
    }),
    prisma.adminExpense.findMany({
      where: { incurredAt: { gte: from, lt: to } },
      select: { id: true, description: true, category: true, amountCents: true, incurredAt: true },
      orderBy: { incurredAt: 'desc' },
    }),
  ]);
  return { result: aggregateFinance(payments as any, expenses), expenses };
}

adminFinanceRouter.get('/finance/summary', async (req, res, next) => {
  try {
    const range = getRange(req.query as Record<string, unknown>);
    if (!range) return void res.status(400).json({ success: false, error: { code: 'INVALID_PERIOD', message: 'Período inválido.' } });
    const { result } = await readFinance(range.from, range.exclusiveTo);
    res.json({ success: true, data: { period: { from: range.from, to: range.exclusiveTo }, ...result.summary } });
  } catch (err) { next(err); }
});

adminFinanceRouter.get('/reports/sales', async (req, res, next) => {
  try {
    const range = getRange(req.query as Record<string, unknown>);
    if (!range) return void res.status(400).json({ success: false, error: { code: 'INVALID_PERIOD', message: 'Período inválido.' } });
    const { result } = await readFinance(range.from, range.exclusiveTo);
    const productsByProfit = [...result.products]
      .filter((item) => item.grossProfitCents != null)
      .sort((a, b) => (b.grossProfitCents ?? 0) - (a.grossProfitCents ?? 0));
    const collectionsByRevenue = [...result.collections].sort((a, b) => b.revenueCents - a.revenueCents);
    const collectionsByProfit = [...result.collections]
      .filter((item) => item.grossProfitCents != null)
      .sort((a, b) => (b.grossProfitCents ?? 0) - (a.grossProfitCents ?? 0));
    res.json({
      success: true,
      data: {
        period: { from: range.from, to: range.exclusiveTo },
        unitsSold: result.summary.unitsSold,
        revenueCents: result.summary.revenueNetOfDiscountsCents,
        profitCents: result.summary.netProfitCents,
        marginPercent: result.summary.marginPercent,
        costCoverageComplete: result.summary.costCoverageComplete,
        unknownCostLines: result.summary.unknownCostLines,
        feeCoverageComplete: result.summary.feeCoverageComplete,
        unknownFeePayments: result.summary.unknownFeePayments,
        productsByUnits: result.products,
        productsByProfit,
        collectionsByUnits: result.collections,
        collectionsByRevenue,
        collectionsByProfit,
        revenueByDay: result.revenueByDay,
      },
    });
  } catch (err) { next(err); }
});

adminFinanceRouter.get('/finance/expenses', async (req, res, next) => {
  try {
    const range = getRange(req.query as Record<string, unknown>);
    if (!range) return void res.status(400).json({ success: false, error: { code: 'INVALID_PERIOD', message: 'Período inválido.' } });
    const expenses = await getPrisma().adminExpense.findMany({
      where: { incurredAt: { gte: range.from, lt: range.exclusiveTo } },
      select: { id: true, description: true, category: true, amountCents: true, incurredAt: true, createdAt: true },
      orderBy: { incurredAt: 'desc' },
    });
    res.json({ success: true, data: { items: expenses } });
  } catch (err) { next(err); }
});

adminFinanceRouter.post('/finance/expenses', async (req, res, next) => {
  try {
    if (!isTrustedOrigin(req)) return void res.status(403).json({ success: false, error: { code: 'FORBIDDEN', message: 'Invalid request origin.' } });
    const parsed = expenseSchema.safeParse(req.body);
    if (!parsed.success) return void res.status(400).json({ success: false, error: { code: 'INVALID_INPUT', message: 'Despesa inválida.' } });
    const expense = await getPrisma().adminExpense.create({
      data: {
        description: parsed.data.description,
        category: parsed.data.category ?? null,
        amountCents: parsed.data.amountCents,
        incurredAt: new Date(parsed.data.incurredAt),
        createdByAdminUserId: req.admin!.id,
      },
      select: { id: true, description: true, category: true, amountCents: true, incurredAt: true, createdAt: true },
    });
    res.status(201).json({ success: true, data: { expense } });
  } catch (err) { next(err); }
});
