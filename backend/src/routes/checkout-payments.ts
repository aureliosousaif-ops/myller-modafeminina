import { Router } from 'express';
import crypto from 'node:crypto';
import { z } from 'zod';
import { getCronSecret } from '../config/env.js';
import { getPrisma } from '../database/prisma.js';
import { isTrustedOrigin } from '../shared/security/session.js';
import { createMercadoPagoPayment, getMercadoPagoPayment, verifyMercadoPagoWebhookSignature } from '../modules/payments/mercadopago.js';
import { resolveMercadoPagoWebhookSecret } from '../modules/payments/mp-config.js';
import { createRateLimit } from '../middlewares/rate-limit-public.js';
import { inspectOptionalCustomer } from '../middlewares/require-customer.js';
import { createHash } from 'node:crypto';
import { extractProviderFeeCents } from '../modules/finance/provider-fees.js';

export const checkoutPaymentsRouter = Router();
const paymentCreateLimiter = createRateLimit({ windowMs: 60_000, max: 30, keyPrefix: 'payment-create' });
const paymentStatusLimiter = createRateLimit({ windowMs: 60_000, max: 120, keyPrefix: 'payment-status' });
const RESERVATION_MINUTES = 10;

function ensureTrustedOrigin(req: any, res: any): boolean {
  if (isTrustedOrigin(req)) return true;
  res.status(403).json({ success: false, error: { code: 'FORBIDDEN', message: 'Invalid request origin.' } });
  return false;
}

const createPaymentSchema = z.object({
  method: z.literal('PIX'),
  idempotencyKey: z.string().trim().min(8).max(120),
  payerEmail: z.string().trim().email().max(254).optional(),
  // Card fields from Payment Brick
  token: z.string().optional(),
  paymentMethodId: z.string().optional(),
  installments: z.number().int().min(1).max(24).optional(),
  issuerId: z.union([z.string(), z.number()]).optional(),
  payerIdentification: z.object({ type: z.string(), number: z.string() }).optional(),
});

function mapMpStatus(status: string): { paymentStatus: any; orderStatus?: any } {
  const s = (status || '').toLowerCase();
  if (s === 'approved') return { paymentStatus: 'PAID', orderStatus: 'PAID' };
  if (s === 'pending' || s === 'in_process' || s === 'authorized') return { paymentStatus: 'PENDING' };
  if (s === 'rejected') return { paymentStatus: 'FAILED' };
  if (s === 'cancelled') return { paymentStatus: 'CANCELED' };
  if (s === 'refunded' || s === 'charged_back') return { paymentStatus: 'REFUNDED' };
  return { paymentStatus: 'PENDING' };
}

function isFinalFailure(status: string) {
  return status === 'FAILED' || status === 'CANCELED';
}

type ReleaseResult = { released: boolean; alreadyReleased: boolean };

async function releaseReservation(prisma: any, orderId: string, paymentId: string, movementKeyPrefix: string): Promise<ReleaseResult> {
  const items = await prisma.orderItem.findMany({ where: { orderId }, select: { variantId: true, quantity: true } });
  const normalized = items
    .filter((i: any) => i.variantId)
    .map((i: any) => ({ variantId: String(i.variantId), quantity: Number(i.quantity) }))
    .sort((a: any, b: any) => a.variantId.localeCompare(b.variantId));

  try {
    return await prisma.$transaction(async (tx: any) => {
      // Lock payment row to serialize release/expiry/webhook decisions for the same attempt.
      await tx.$queryRaw`SELECT "id" FROM "payments" WHERE "id" = ${paymentId}::uuid FOR UPDATE`;

      // Lock inventory rows in deterministic order.
      for (const item of normalized) {
        await tx.$queryRaw`
          SELECT "variant_id", "quantity_reserved"
          FROM "inventory"
          WHERE "variant_id" = ${item.variantId}::uuid
          FOR UPDATE
        `;
      }

      let alreadyReleasedCount = 0;
      for (const item of normalized) {
        const idemKey = `${movementKeyPrefix}:${item.variantId}`;
        const existingForPayment = await tx.inventoryMovement.findFirst({
          where: { paymentId, variantId: item.variantId, type: 'RELEASE' },
          select: { id: true, idempotencyKey: true, quantity: true, orderId: true, paymentId: true, type: true },
        });

        if (existingForPayment) {
          const same =
            existingForPayment.idempotencyKey === idemKey &&
            existingForPayment.quantity === item.quantity &&
            existingForPayment.orderId === orderId &&
            (existingForPayment.paymentId ?? null) === (paymentId ?? null) &&
            existingForPayment.type === 'RELEASE';
          if (!same) {
            throw Object.assign(new Error('RELEASE_ALREADY_EXISTS'), { code: 'RELEASE_ALREADY_EXISTS', variantId: item.variantId });
          }
          alreadyReleasedCount++;
          continue;
        }

        await tx.inventoryMovement.create({
          data: {
            variantId: item.variantId,
            orderId,
            paymentId,
            type: 'RELEASE',
            quantity: item.quantity,
            reason: 'Reservation released',
            idempotencyKey: idemKey,
          },
        });

        const updated = await tx.inventory.updateMany({
          where: { variantId: item.variantId, quantityReserved: { gte: item.quantity } },
          data: { quantityReserved: { decrement: item.quantity } },
        });
        if (updated.count !== 1) {
          throw Object.assign(new Error('RESERVATION_RELEASE_INCONSISTENCY'), { code: 'RESERVATION_RELEASE_INCONSISTENCY', variantId: item.variantId, quantity: item.quantity });
        }
      }

      const allAlready = normalized.length > 0 && alreadyReleasedCount === normalized.length;
      return { released: !allAlready, alreadyReleased: allAlready };
    });
  } catch (err: any) {
    if (err?.code === 'P2002') {
      // Concurrent equivalent release: verify all movements match expected shape.
      for (const item of normalized) {
        const idemKey = `${movementKeyPrefix}:${item.variantId}`;
        const existing = await prisma.inventoryMovement.findUnique({ where: { idempotencyKey: idemKey } });
        const same =
          existing &&
          existing.type === 'RELEASE' &&
          existing.variantId === item.variantId &&
          existing.orderId === orderId &&
          (existing.paymentId ?? null) === (paymentId ?? null) &&
          existing.quantity === item.quantity;
        if (!same) {
          throw Object.assign(new Error('RELEASE_IDEMPOTENCY_CONFLICT'), { code: 'RELEASE_IDEMPOTENCY_CONFLICT', idempotencyKey: idemKey });
        }
      }
      return { released: false, alreadyReleased: true };
    }
    throw err;
  }
}

async function expirePaymentById(prisma: any, paymentId: string) {
  const payment = await prisma.payment.findUnique({ where: { id: paymentId } });
  if (!payment || payment.status !== 'PENDING') return;
  if (payment.expiresAt >= new Date()) return;

  // Conditional transition: only one worker/request may expire a still-pending payment.
  const claimed = await prisma.payment.updateMany({
    where: { id: paymentId, status: 'PENDING' },
    data: { status: 'EXPIRED' },
  });
  if (claimed.count !== 1) return;

  await releaseReservation(prisma, payment.orderId, paymentId, `release:${paymentId}:expired`);
  await prisma.order.updateMany({ where: { id: payment.orderId, paymentStatus: { not: 'PAID' } }, data: { paymentStatus: 'EXPIRED' } }).catch(() => undefined);
}

function hashOrderAccessToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}
function safeEqualHex(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let out = 0;
  for (let i = 0; i < a.length; i++) out |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return out === 0;
}
function getOrderAccessTokenFromReq(req: any): string | null {
  const header = req.header?.('x-order-access-token');
  if (typeof header === 'string' && header.trim()) return header.trim();
  // A1 hardening: do not accept tokens via query string (?t=) to avoid URL/log/referrer leakage.
  return null;
}
async function canAccessOrderById(req: any, order: { id: string; customerId: string | null; accessTokenHash: string | null }): Promise<boolean> {
  const auth = await inspectOptionalCustomer(req);
  if (auth.state === 'infra_error') throw Object.assign(new Error('CUSTOMER_SESSION_INFRA_ERROR'), { code: 'CUSTOMER_SESSION_INFRA_ERROR' });
  if (auth.state === 'authenticated' && order.customerId && auth.customer.id === order.customerId) return true;
  const token = getOrderAccessTokenFromReq(req);
  if (token && order.accessTokenHash) return safeEqualHex(hashOrderAccessToken(token), order.accessTokenHash);
  return false;
}

function publicPayment(p: any) {
  const meta: any = p?.metadata || {};
  return {
    id: p.id,
    orderId: p.orderId,
    orderCode: p.order?.code,
    status: p.status,
    amountCents: p.amountCents,
    expiresAt: p.expiresAt,
    paidAt: p.paidAt,
    qrCode: meta?.mp?.qrCode ?? null,
    qrCodeBase64: meta?.mp?.qrCodeBase64 ?? null,
    ticketUrl: meta?.mp?.ticketUrl ?? null,
    reservationMinutes: RESERVATION_MINUTES,
  };
}

checkoutPaymentsRouter.post('/checkout/orders/:id/payments', paymentCreateLimiter, async (req, res, next) => {
  try {
    if (!ensureTrustedOrigin(req, res)) return;
    const orderId = String(req.params.id);
    const parsed = createPaymentSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ success: false, error: { code: 'INVALID_INPUT', message: 'Invalid payment data.' } });
      return;
    }
    const input = parsed.data;
    const prisma = getPrisma();

    // Idempotent by payment idempotency key
    const existingPayment = await prisma.payment.findUnique({ where: { idempotencyKey: input.idempotencyKey }, include: { order: { select: { code: true } } } });
    if (existingPayment) {
      // If pending without externalId (uncertain provider creation), allow retry below only when same order/method.
      const canRetry = existingPayment.status === 'PENDING' && !existingPayment.externalId && existingPayment.orderId === orderId && existingPayment.method === input.method && existingPayment.expiresAt > new Date();
      if (!canRetry) {
        res.status(200).json({ success: true, data: { payment: publicPayment(existingPayment), idempotent: true } });
        return;
      }
      // fallthrough to retry provider creation using same idempotency key/payment row
    }

    const order = await prisma.order.findUnique({ where: { id: orderId }, include: { items: { include: { product: true, variant: { include: { inventory: true } } } } } });
    if (!order) return void res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Order not found.' } });
    const allowed = await canAccessOrderById(req, order as any);
    if (!allowed) return void res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Order not found.' } });
    if (order.status === 'AWAITING_SHIPPING' || order.totalCents === null || order.shippingCents === null) {
      return void res.status(409).json({ success: false, error: { code: 'SHIPPING_REQUIRED', message: 'Shipping quote required before payment.' } });
    }
    if (order.paymentStatus === 'PAID') {
      return void res.status(409).json({ success: false, error: { code: 'ALREADY_PAID', message: 'Order already paid.' } });
    }
    // Method must match the order pricing snapshot (totals were calculated for that method).
    if (order.paymentMethod && order.paymentMethod !== input.method) {
      return void res.status(409).json({ success: false, error: { code: 'PAYMENT_METHOD_MISMATCH', message: 'Selected payment method differs from the order pricing method. Create a new checkout for the desired method.' } });
    }

    // Recalculate amount server-side
    let subtotal = 0;
    for (const item of order.items) {
      const product = item.product;
      if (!product) return void res.status(400).json({ success: false, error: { code: 'INVALID_PRODUCT', message: 'Product unavailable.' } });
      const unit = product.pricePixCents;
      if (unit === null || unit === undefined) return void res.status(400).json({ success: false, error: { code: 'PRICE_UNAVAILABLE', message: 'Selected payment method unavailable for this cart.' } });
      subtotal += unit * item.quantity;
    }
    const amountCents = subtotal + (order.shippingCents ?? 0);
    if (amountCents !== order.totalCents) {
      return void res.status(409).json({ success: false, error: { code: 'TOTAL_MISMATCH', message: 'Order total must be recalculated. Please refresh checkout.' } });
    }

    const now = new Date();
    const expiresAt = new Date(now.getTime() + RESERVATION_MINUTES * 60 * 1000);

    let payment = existingPayment && existingPayment.orderId === orderId && existingPayment.status === 'PENDING' && !existingPayment.externalId
      ? existingPayment
      : null;

    if (!payment) {
      // Atomic reservation transaction (no external network call inside)
      try {
      payment = await prisma.$transaction(async (tx: any) => {
        for (const item of order.items) {
          if (!item.variantId) throw Object.assign(new Error('Missing variant.'), { code: 'INVALID_VARIANT' });
          // Atomic conditional increment: only when available stock is enough.
          const updatedRows: any[] = await tx.$queryRaw`
            UPDATE "inventory"
            SET "quantity_reserved" = "quantity_reserved" + ${item.quantity}, "updated_at" = NOW()
            WHERE "variant_id" = ${item.variantId}::uuid
              AND ("quantity_on_hand" - "quantity_reserved") >= ${item.quantity}
            RETURNING "variant_id";
          `;
          if (!updatedRows || updatedRows.length === 0) {
            throw Object.assign(new Error('Insufficient stock for reservation.'), { statusCode: 409, code: 'OUT_OF_STOCK' });
          }
          await tx.inventoryMovement.create({
            data: {
              variantId: item.variantId,
              orderId: order.id,
              type: 'RESERVE',
              quantity: item.quantity,
              reason: 'Payment attempt reservation',
              idempotencyKey: `reserve:${order.id}:${input.idempotencyKey}:${item.variantId}`,
            },
          });
        }

        const created = await tx.payment.create({
          data: {
            orderId: order.id,
            provider: 'MERCADOPAGO',
            method: input.method,
            status: 'PENDING',
            amountCents,
            idempotencyKey: input.idempotencyKey,
            generatedAt: now,
            expiresAt,
            metadata: { reservationMinutes: RESERVATION_MINUTES, environment: 'sandbox' },
          },
        });

        await tx.order.update({ where: { id: order.id }, data: { paymentMethod: input.method, paymentStatus: 'PENDING' } });
        return created;
      });
      } catch (err: any) {
        if (err?.code === 'P2002') {
          const conflicted = await prisma.payment.findUnique({ where: { idempotencyKey: input.idempotencyKey } });
          if (conflicted) {
            if (conflicted.orderId !== orderId || conflicted.method !== input.method) {
              return void res.status(409).json({ success: false, error: { code: 'IDEMPOTENCY_CONFLICT', message: 'Idempotency key already used for a different payment attempt.' } });
            }
            res.status(200).json({ success: true, data: { payment: publicPayment(conflicted), idempotent: true } });
            return;
          }
        }
        throw err;
      }
    }

    // External call after DB reservation. Use same idempotency key for retries.
    try {
      const mpInput: any = {
        amountCents,
        description: `Pedido MYLLER ${order.code}`,
        payerEmail: input.payerEmail || 'comprador@example.com',
        externalReference: order.id,
        idempotencyKey: input.idempotencyKey,
        paymentMethod: input.method,
      };
      if (input.token) mpInput.token = input.token;
      if (input.installments) mpInput.installments = input.installments;
      if (input.paymentMethodId) mpInput.paymentMethodId = input.paymentMethodId;
      if (input.issuerId !== undefined) mpInput.issuerId = input.issuerId;
      if (input.payerIdentification) mpInput.payerIdentification = input.payerIdentification;
      const mpResult = await createMercadoPagoPayment(mpInput);

      const mapped = mapMpStatus(mpResult.status);
      const paymentId = payment!.id;
      const providerFeeCents = extractProviderFeeCents(mpResult.raw);
      const updated = await prisma.payment.update({
        where: { id: paymentId },
        data: {
          externalId: mpResult.externalId || null,
          status: mapped.paymentStatus,
          ...(providerFeeCents !== null ? { providerFeeCents } : {}),
          ...(mapped.paymentStatus === 'REFUNDED' ? { refundedAt: new Date() } : {}),
          metadata: { ...(((payment as any).metadata as any) || {}), mp: { status: mpResult.status, statusDetail: mpResult.statusDetail, qrCode: mpResult.qrCode, qrCodeBase64: mpResult.qrCodeBase64, ticketUrl: mpResult.ticketUrl } },
          paidAt: mapped.paymentStatus === 'PAID' ? new Date() : null,
        },
      });

      if (mapped.paymentStatus === 'PAID') {
        await prisma.order.update({ where: { id: order.id }, data: { paymentStatus: 'PAID', status: 'PAID' } });
      } else if (isFinalFailure(mapped.paymentStatus)) {
        await releaseReservation(prisma, order.id, payment!.id, `release:${payment!.id}:failed`);
        await prisma.order.update({ where: { id: order.id }, data: { paymentStatus: mapped.paymentStatus } });
      }

      res.status(201).json({
        success: true,
        data: {
          payment: {
            id: updated.id,
            status: updated.status,
            amountCents: updated.amountCents,
            expiresAt: updated.expiresAt,
            qrCode: mpResult.qrCode,
            qrCodeBase64: mpResult.qrCodeBase64,
            ticketUrl: mpResult.ticketUrl,
            reservationMinutes: RESERVATION_MINUTES,
          },
        },
      });
    } catch (mpErr) {
      // Uncertain provider error (timeout etc.): keep reservation + pending payment and let client poll/retry with same idempotency key.
      if (payment) {
        await prisma.payment.update({ where: { id: payment.id }, data: { metadata: { ...((payment.metadata as any) || {}), providerCreateState: 'uncertain', providerCreateError: 'request_failed' } } }).catch(() => undefined);
        res.status(502).json({ success: false, error: { code: 'PAYMENT_PROVIDER_ERROR', message: 'Payment provider request failed. Do not retry with a different idempotency key; check payment status.' }, data: { paymentId: payment.id, idempotencyKey: input.idempotencyKey } });
        return;
      }
      throw mpErr;
    }
  } catch (err: any) {
    if (err?.code === 'OUT_OF_STOCK' || err?.statusCode === 409) {
      res.status(409).json({ success: false, error: { code: 'OUT_OF_STOCK', message: 'Insufficient stock for reservation.' } });
      return;
    }
    const message = err instanceof Error ? err.message : '';
    if (message.includes('DATABASE_URL')) return void res.status(503).json({ success: false, error: { code: 'SERVICE_UNAVAILABLE', message: 'Database unavailable.' } });
    if (message.includes('MP_ENVIRONMENT') || message.includes('Mercado Pago')) return void res.status(503).json({ success: false, error: { code: 'PAYMENT_PROVIDER_UNAVAILABLE', message: message } });
    next(err);
  }
});

checkoutPaymentsRouter.get('/checkout/payments/:id/status', paymentStatusLimiter, async (req, res, next) => {
  try {
    const id = String(req.params.id);
    const prisma = getPrisma();
    const payment = await prisma.payment.findUnique({ where: { id }, include: { order: { select: { id: true, code: true, status: true, paymentStatus: true, totalCents: true, customerId: true, accessTokenHash: true } } } });
    if (!payment) return void res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Payment not found.' } });
    const allowed = await canAccessOrderById(req, payment.order);
    if (!allowed) return void res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Payment not found.' } });
    // Lazy expiration handling
    if (payment.status === 'PENDING' && payment.expiresAt < new Date()) {
      await expirePaymentById(prisma, payment.id);
      const refreshed = await prisma.payment.findUnique({ where: { id }, include: { order: { select: { code: true, status: true, paymentStatus: true, totalCents: true } } } });
      return void res.status(200).json({ success: true, data: { payment: publicPayment(refreshed) } });
    }
    res.status(200).json({ success: true, data: { payment: publicPayment(payment) } });
  } catch (err) {
    const message = err instanceof Error ? err.message : '';
    if ((err as any)?.code === 'CUSTOMER_SESSION_INFRA_ERROR' || message.includes('ADMIN_SESSION_SECRET')) {
      res.status(503).json({ success: false, error: { code: 'SERVICE_UNAVAILABLE', message: 'Serviço temporariamente indisponível.' } });
      return;
    }
    next(err);
  }
});

// Webhook (Mercado Pago)
checkoutPaymentsRouter.post('/payments/webhooks/mercadopago', async (req, res) => {
  try {
    const xSignature = req.header('x-signature');
    const xRequestId = req.header('x-request-id');
    const dataId = String((req.query['data.id'] as string) || req.body?.data?.id || '');
    const secret = await resolveMercadoPagoWebhookSecret();
    const valid = verifyMercadoPagoWebhookSignature({ xSignature, xRequestId, dataId: dataId || undefined, secret });
    if (!valid) {
      res.status(401).json({ success: false, error: { code: 'INVALID_SIGNATURE', message: 'Invalid webhook signature.' } });
      return;
    }

    const prisma = getPrisma();
    const mpPayment = await getMercadoPagoPayment(dataId);
    const externalId = String(mpPayment?.id ?? dataId);
    const externalRef = String(mpPayment?.external_reference ?? '');
    const status = String(mpPayment?.status ?? '');

    const local = await prisma.payment.findFirst({ where: { externalId, provider: 'MERCADOPAGO' }, include: { order: true } });
    if (!local) {
      // Unknown payment; acknowledge to avoid noisy retries.
      res.status(200).json({ success: true, data: { ignored: true } });
      return;
    }
    const providerFeeCents = extractProviderFeeCents(mpPayment);
    if (providerFeeCents !== null) {
      await prisma.payment.update({ where: { id: local.id }, data: { providerFeeCents } });
    }
    if (externalRef && externalRef !== local.orderId) {
      await prisma.payment.update({ where: { id: local.id }, data: { status: 'FAILED', metadata: { ...((local.metadata as any) || {}), review: 'external_reference_mismatch', mpStatus: status } } });
      await releaseReservation(prisma, local.orderId, local.id, `release:${local.id}:ref_mismatch`).catch(() => undefined);
      await prisma.order.update({ where: { id: local.orderId }, data: { paymentStatus: 'FAILED', status: 'PAYMENT_REVIEW' } }).catch(() => undefined);
      res.status(200).json({ success: true, data: { review: true } });
      return;
    }
    const mpAmountCents = Math.round(Number(mpPayment?.transaction_amount ?? 0) * 100);
    const mapped = mapMpStatus(status);
    const statusDateRaw = mpPayment?.date_last_updated || mpPayment?.date_approved || mpPayment?.date_created;
    const statusDateValue = statusDateRaw ? new Date(String(statusDateRaw)) : new Date();
    const providerStatusAt = Number.isNaN(statusDateValue.getTime()) ? new Date() : statusDateValue;
    if (mpAmountCents !== local.amountCents || String(mpPayment?.currency_id ?? 'BRL') !== 'BRL') {
      if (mapped.paymentStatus === 'PAID') {
        // Provider approved but amount/currency mismatch: preserve evidence, do not auto-fulfill, do not release reservation.
        await prisma.payment.update({ where: { id: local.id }, data: { status: 'PAID', paidAt: local.paidAt ?? new Date(), metadata: { ...((local.metadata as any) || {}), review: 'amount_or_currency_mismatch', mpStatus: status, mpAmountCents, mpCurrency: String(mpPayment?.currency_id ?? '') } } });
        await prisma.order.update({ where: { id: local.orderId }, data: { paymentStatus: 'PAID', status: 'PAYMENT_REVIEW', adminNote: 'Pagamento aprovado no provedor com divergência de valor/moeda; revisão manual necessária.' } }).catch(() => undefined);
      } else {
        await prisma.payment.update({ where: { id: local.id }, data: { metadata: { ...((local.metadata as any) || {}), review: 'amount_or_currency_mismatch', mpStatus: status, mpAmountCents, mpCurrency: String(mpPayment?.currency_id ?? '') } } }).catch(() => undefined);
        await prisma.order.update({ where: { id: local.orderId }, data: { status: 'PAYMENT_REVIEW' } }).catch(() => undefined);
      }
      res.status(200).json({ success: true, data: { review: true } });
      return;
    }

    if (local.status === mapped.paymentStatus) {
      res.status(200).json({ success: true, data: { idempotent: true } });
      return;
    }

    // Late approval after internal expiry: use provider approval time when available.
    const approvedAtRaw = mpPayment?.date_approved || mpPayment?.date_last_updated || mpPayment?.date_created;
    const approvedAt = approvedAtRaw ? new Date(String(approvedAtRaw)) : new Date();
    const approvedAtValid = !Number.isNaN(approvedAt.getTime()) ? approvedAt : new Date();
    const wasExpired = local.status === 'EXPIRED' || local.expiresAt < approvedAtValid;
    if (mapped.paymentStatus === 'PAID' && wasExpired && local.status !== 'PAID') {
      await prisma.payment.update({ where: { id: local.id }, data: { status: 'PAID', paidAt: approvedAtValid, metadata: { ...((local.metadata as any) || {}), lateApproval: true, mpStatus: status, mpApprovedAt: approvedAtValid.toISOString() } } });
      await prisma.order.update({ where: { id: local.orderId }, data: { paymentStatus: 'PAID', status: 'PAYMENT_REVIEW', adminNote: 'Pagamento aprovado após expiração da reserva interna; revisão manual necessária.' } });
      // Reservation was (or will be) released by expiry flow; do not OUT stock / do not auto-fulfill.
      res.status(200).json({ success: true, data: { review: true, lateApproval: true } });
      return;
    }

    // If expiration already won, do not revert to PENDING.
    if (local.status === 'EXPIRED' && mapped.paymentStatus !== 'PAID') {
      res.status(200).json({ success: true, data: { ignored: true, expired: true } });
      return;
    }

    // Conditional status transition for active pending payments.
    if (mapped.paymentStatus === 'REFUNDED' && (local.status === 'PAID' || local.status === 'PENDING')) {
      await prisma.payment.updateMany({
        where: { id: local.id, status: { in: ['PAID', 'PENDING'] } },
        data: { status: 'REFUNDED', refundedAt: providerStatusAt },
      });
      await prisma.payment.update({ where: { id: local.id }, data: { metadata: { ...((local.metadata as any) || {}), mpStatus: status } } }).catch(() => undefined);
    } else if (local.status === 'PENDING') {
      await prisma.payment.updateMany({
        where: { id: local.id, status: 'PENDING' },
        data: {
          status: mapped.paymentStatus,
          ...(mapped.paymentStatus === 'PAID' ? { paidAt: approvedAtValid } : {}),
          ...(mapped.paymentStatus === 'REFUNDED' ? { refundedAt: providerStatusAt } : {}),
        },
      });
      await prisma.payment.update({ where: { id: local.id }, data: { metadata: { ...((local.metadata as any) || {}), mpStatus: status } } }).catch(() => undefined);
    } else {
      await prisma.payment.update({ where: { id: local.id }, data: { metadata: { ...((local.metadata as any) || {}), mpStatus: status } } }).catch(() => undefined);
    }
    if (mapped.paymentStatus === 'PAID') {
      await prisma.order.update({ where: { id: local.orderId }, data: { paymentStatus: 'PAID', status: 'PAID' } });
    } else if (isFinalFailure(mapped.paymentStatus) || mapped.paymentStatus === 'REFUNDED') {
      await releaseReservation(prisma, local.orderId, local.id, `release:${local.id}:${mapped.paymentStatus.toLowerCase()}`);
      await prisma.order.update({ where: { id: local.orderId }, data: { paymentStatus: mapped.paymentStatus } }).catch(() => undefined);
    } else {
      await prisma.order.update({ where: { id: local.orderId }, data: { paymentStatus: mapped.paymentStatus } }).catch(() => undefined);
    }

    res.status(200).json({ success: true });
  } catch (_err) {
    res.status(500).json({ success: false, error: { code: 'WEBHOOK_ERROR', message: 'Webhook processing failed.' } });
  }
});

// Internal expiration endpoint (protected by CRON_SECRET)
checkoutPaymentsRouter.post('/internal/payments/expire', async (req, res) => {
  try {
    const provided = req.header('x-cron-secret');
    const expected = getCronSecret();
    const ok = (() => {
      if (!provided || !expected) return false;
      const a = Buffer.from(provided);
      const b = Buffer.from(expected);
      if (a.length !== b.length) return false;
      return crypto.timingSafeEqual(a, b);
    })();
    if (!ok) {
      res.status(401).json({ success: false, error: { code: 'UNAUTHORIZED', message: 'Unauthorized.' } });
      return;
    }
    const prisma = getPrisma();
    const now = new Date();
    const expired = await prisma.payment.findMany({ where: { status: 'PENDING', expiresAt: { lt: now } }, select: { id: true } });
    let processed = 0;
    for (const p of expired) {
      await expirePaymentById(prisma, p.id);
      processed++;
    }
    res.status(200).json({ success: true, data: { processed } });
  } catch (err) {
    const message = err instanceof Error ? err.message : '';
    if (message.includes('CRON_SECRET')) {
      res.status(503).json({ success: false, error: { code: 'SERVICE_UNAVAILABLE', message: 'CRON_SECRET not configured.' } });
      return;
    }
    res.status(500).json({ success: false, error: { code: 'INTERNAL_ERROR', message: 'Expiration processing failed.' } });
  }
});

export { releaseReservation, expirePaymentById };
