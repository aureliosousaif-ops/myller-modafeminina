import { Router } from 'express';
import { randomBytes, createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import { resolveMercadoPagoPublicConfig } from '../modules/payments/mp-config.js';
import { getPrisma } from '../database/prisma.js';
import { isTrustedOrigin } from '../shared/security/session.js';
import { createRateLimit } from '../middlewares/rate-limit-public.js';
import { inspectOptionalCustomer } from '../middlewares/require-customer.js';

export const checkoutRouter = Router();
const checkoutCreateLimiter = createRateLimit({ windowMs: 60_000, max: 30, keyPrefix: 'checkout-create' });
const checkoutReadLimiter = createRateLimit({ windowMs: 60_000, max: 120, keyPrefix: 'checkout-read' });

function ensureTrustedOrigin(req: any, res: any): boolean {
  if (isTrustedOrigin(req)) return true;
  res.status(403).json({ success: false, error: { code: 'FORBIDDEN', message: 'Invalid request origin.' } });
  return false;
}

function moneyCents(value: number): number {
  if (!Number.isInteger(value) || value < 0) throw new Error('Invalid money value.');
  return value;
}

function makeOrderCode(): string {
  return `MYL-${randomUUID().slice(0, 8).toUpperCase()}`;
}

function createOrderAccessToken(): string {
  return randomBytes(32).toString('base64url');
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

async function canAccessOrder(req: any, order: { id: string; customerId: string | null; accessTokenHash: string | null }): Promise<boolean> {
  // A1: do not rely on UUID alone. Allow authenticated owner session OR valid order access token.
  const auth = await inspectOptionalCustomer(req);
  if (auth.state === 'infra_error') throw Object.assign(new Error('CUSTOMER_SESSION_INFRA_ERROR'), { code: 'CUSTOMER_SESSION_INFRA_ERROR' });
  if (auth.state === 'authenticated' && order.customerId && auth.customer.id === order.customerId) return true;

  const token = getOrderAccessTokenFromReq(req);
  if (token && order.accessTokenHash) {
    return safeEqualHex(hashOrderAccessToken(token), order.accessTokenHash);
  }
  // Legacy orders with no accessTokenHash: deny public UUID-only access (safe default).
  return false;
}

const createOrderSchema = z.object({
  customer: z.object({
    fullName: z.string().trim().min(2).max(120),
    email: z.string().trim().email().max(254),
    phone: z.string().trim().min(8).max(30),
  }),
  shippingAddress: z.object({
    cep: z.string().trim().min(8).max(12),
    street: z.string().trim().min(2).max(120),
    number: z.string().trim().min(1).max(20),
    complement: z.string().trim().max(80).optional().or(z.literal('')),
    district: z.string().trim().min(2).max(80),
    city: z.string().trim().min(2).max(80),
    state: z.string().trim().min(2).max(2),
  }),
  items: z.array(z.object({
    externalKey: z.string().trim().min(1).max(120),
    size: z.string().trim().min(1).max(20),
    quantity: z.number().int().min(1).max(20),
  })).min(1).max(30),
  paymentMethodPreference: z.enum(['PIX', 'CARD']).optional(),
  idempotencyKey: z.string().trim().min(8).max(120),
});

checkoutRouter.get('/checkout/config', async (_req, res) => {
  const mp = await resolveMercadoPagoPublicConfig();
  res.status(200).json({
    success: true,
    data: {
      environment: mp.environment,
      publicKey: mp.publicKey,
      enabled: mp.enabled,
      methods: ['PIX', 'CARD'],
      note: 'Sandbox only. Card availability depends on Mercado Pago and product normal price registration.',
    },
  });
});

checkoutRouter.post('/checkout/orders', checkoutCreateLimiter, async (req, res, next) => {
  try {
    if (!ensureTrustedOrigin(req, res)) return;
    const parsed = createOrderSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ success: false, error: { code: 'INVALID_INPUT', message: 'Invalid checkout data.' } });
      return;
    }
    const input = parsed.data;
    const prisma = getPrisma();

    // Idempotency: if same key exists, return existing order summary (after payload compatibility check).
    const existing = await prisma.order.findUnique({ where: { idempotencyKey: input.idempotencyKey }, include: { items: true } });
    if (existing) {
      const sameShape = existing.items.length === input.items.length &&
        existing.shippingRecipientName === input.customer.fullName &&
        existing.shippingCep === input.shippingAddress.cep &&
        existing.shippingStreet === input.shippingAddress.street &&
        existing.shippingNumber === input.shippingAddress.number &&
        existing.shippingCity === input.shippingAddress.city &&
        existing.shippingState === input.shippingAddress.state.toUpperCase();
      if (!sameShape) {
        res.status(409).json({ success: false, error: { code: 'IDEMPOTENCY_CONFLICT', message: 'Idempotency key already used with different payload.' } });
        return;
      }
      // Rotate/issue access token for idempotent replay so frontend can recover it.
      const orderAccessToken = createOrderAccessToken();
      await prisma.order.update({ where: { id: existing.id }, data: { accessTokenHash: hashOrderAccessToken(orderAccessToken) } });
      res.status(200).json({ success: true, data: { order: { id: existing.id, code: existing.code, status: existing.status, paymentStatus: existing.paymentStatus, totalCents: existing.totalCents, shippingCents: existing.shippingCents }, orderAccessToken, idempotent: true } });
      return;
    }

    // Optional authenticated customer link (never trust customerId from payload).
    // A2: distinguish no-cookie/invalid session (guest) from infra failure (do not silently lose linkage).
    const authResult = await inspectOptionalCustomer(req);
    if (authResult.state === 'infra_error') {
      res.status(503).json({ success: false, error: { code: 'SERVICE_UNAVAILABLE', message: 'Não foi possível validar a sessão do cliente. Tente novamente.' } });
      return;
    }
    const authCustomer = authResult.state === 'authenticated' ? authResult.customer : null;

    // Resolve items from DB (backend is authority)
    const resolvedItems = [] as Array<any>;
    for (const item of input.items) {
      const product = await prisma.product.findUnique({
        where: { externalKey: item.externalKey },
        include: { variants: { include: { size: true, inventory: true } } },
      });
      if (!product || !product.isActive) {
        res.status(400).json({ success: false, error: { code: 'INVALID_PRODUCT', message: `Product unavailable: ${item.externalKey}` } });
        return;
      }
      const variant = product.variants.find((v) => v.size.label === item.size && v.isActive);
      if (!variant) {
        res.status(400).json({ success: false, error: { code: 'INVALID_VARIANT', message: `Invalid size for ${product.name}.` } });
        return;
      }
      // No stock reservation here; but block obviously unavailable stock.
      const available = (variant.inventory?.quantityOnHand ?? 0) - (variant.inventory?.quantityReserved ?? 0);
      if (available < item.quantity) {
        res.status(409).json({ success: false, error: { code: 'OUT_OF_STOCK', message: `Insufficient stock for ${product.name} (${item.size}).` } });
        return;
      }
      resolvedItems.push({ product, variant, quantity: item.quantity, sizeLabel: item.size });
    }

    // Compute totals based on requested payment method preference (default PIX)
    const method = input.paymentMethodPreference === 'CARD' ? 'CARD' : 'PIX';
    let subtotal = 0;
    for (const it of resolvedItems) {
      const unit = method === 'CARD' ? it.product.priceNormalCents : it.product.pricePixCents;
      if (unit === null || unit === undefined) {
        res.status(400).json({ success: false, error: { code: 'PRICE_UNAVAILABLE', message: `Card price not configured for ${it.product.name}. Use Pix or update catalog.` } });
        return;
      }
      subtotal += moneyCents(unit) * it.quantity;
    }

    // Shipping not calculated in this stage: create order awaiting shipping.
    let order;
    const orderAccessToken = createOrderAccessToken();
    const accessTokenHash = hashOrderAccessToken(orderAccessToken);
    try {
      order = await prisma.order.create({
      data: {
        code: makeOrderCode(),
        customerId: authCustomer?.id ?? null,
        customerNameSnapshot: input.customer.fullName,
        customerEmailSnapshot: input.customer.email,
        status: 'AWAITING_SHIPPING',
        channel: 'WEB',
        currency: 'BRL',
        subtotalCents: subtotal,
        discountCents: 0,
        shippingCents: null,
        totalCents: null,
        paymentMethod: method === 'CARD' ? 'CARD' : 'PIX',
        paymentStatus: 'PENDING',
        idempotencyKey: input.idempotencyKey,
        accessTokenHash,
        customerNote: null,
        adminNote: null,
        shippingRecipientName: input.customer.fullName,
        shippingPhone: input.customer.phone,
        shippingCep: input.shippingAddress.cep,
        shippingStreet: input.shippingAddress.street,
        shippingNumber: input.shippingAddress.number,
        shippingComplement: input.shippingAddress.complement || null,
        shippingDistrict: input.shippingAddress.district,
        shippingCity: input.shippingAddress.city,
        shippingState: input.shippingAddress.state.toUpperCase(),
        shippingCountry: 'BR',
        items: {
          create: resolvedItems.map((it) => {
            const unit = method === 'CARD' ? it.product.priceNormalCents! : it.product.pricePixCents;
            return {
              productId: it.product.id,
              variantId: it.variant.id,
              productNameSnapshot: it.product.name,
              sizeSnapshot: it.sizeLabel,
              unitPriceCents: unit,
              quantity: it.quantity,
              lineTotalCents: unit * it.quantity,
            };
          }),
        },
      },
      select: { id: true, code: true, status: true, paymentStatus: true, subtotalCents: true, shippingCents: true, totalCents: true, paymentMethod: true },
      });
    } catch (err: any) {
      if (err?.code === 'P2002') {
        const conflicted = await prisma.order.findUnique({
          where: { idempotencyKey: input.idempotencyKey },
          include: { items: true },
        });
        if (conflicted) {
          const sameShape = conflicted.items.length === input.items.length &&
            conflicted.shippingRecipientName === input.customer.fullName &&
            conflicted.shippingCep === input.shippingAddress.cep &&
            conflicted.shippingStreet === input.shippingAddress.street &&
            conflicted.shippingNumber === input.shippingAddress.number &&
            conflicted.shippingCity === input.shippingAddress.city &&
            conflicted.shippingState === input.shippingAddress.state.toUpperCase();
          if (!sameShape) {
            res.status(409).json({ success: false, error: { code: 'IDEMPOTENCY_CONFLICT', message: 'Idempotency key already used with different payload.' } });
            return;
          }
          await prisma.order.update({ where: { id: conflicted.id }, data: { accessTokenHash } });
          res.status(200).json({
            success: true,
            data: {
              order: { id: conflicted.id, code: conflicted.code, status: conflicted.status, paymentStatus: conflicted.paymentStatus, totalCents: conflicted.totalCents, shippingCents: conflicted.shippingCents, subtotalCents: conflicted.subtotalCents },
              orderAccessToken,
              idempotent: true,
            },
          });
          return;
        }
      }
      throw err;
    }

    res.status(201).json({
      success: true,
      data: {
        order,
        orderAccessToken,
        nextStep: 'AWAITING_SHIPPING_QUOTE',
        message: 'Order created. Shipping quote is required before payment.',
      },
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : '';
    if (message.includes('DATABASE_URL')) {
      res.status(503).json({ success: false, error: { code: 'SERVICE_UNAVAILABLE', message: 'Database unavailable.' } });
      return;
    }
    next(err);
  }
});

checkoutRouter.get('/checkout/orders/:id', checkoutReadLimiter, async (req, res, next) => {
  try {
    const id = String(req.params.id);
    const prisma = getPrisma();
    const order = await prisma.order.findUnique({
      where: { id },
      select: { id: true, code: true, status: true, paymentStatus: true, shippingCents: true, totalCents: true, subtotalCents: true, currency: true, paymentMethod: true, createdAt: true, customerId: true, accessTokenHash: true },
    });
    if (!order) {
      res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Order not found.' } });
      return;
    }
    const allowed = await canAccessOrder(req, order);
    if (!allowed) {
      res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Order not found.' } });
      return;
    }
    const safeOrder = {
      id: order.id,
      code: order.code,
      status: order.status,
      paymentStatus: order.paymentStatus,
      shippingCents: order.shippingCents,
      totalCents: order.totalCents,
      subtotalCents: order.subtotalCents,
      currency: order.currency,
      paymentMethod: order.paymentMethod,
      createdAt: order.createdAt,
    };
    res.status(200).json({ success: true, data: { order: { ...safeOrder, canPay: safeOrder.status !== 'AWAITING_SHIPPING' && safeOrder.totalCents !== null } } });
  } catch (err) {
    const message = err instanceof Error ? err.message : '';
    if ((err as any)?.code === 'CUSTOMER_SESSION_INFRA_ERROR' || message.includes('ADMIN_SESSION_SECRET')) {
      res.status(503).json({ success: false, error: { code: 'SERVICE_UNAVAILABLE', message: 'Serviço temporariamente indisponível.' } });
      return;
    }
    if (message.includes('DATABASE_URL')) {
      res.status(503).json({ success: false, error: { code: 'SERVICE_UNAVAILABLE', message: 'Database unavailable.' } });
      return;
    }
    next(err);
  }
});

checkoutRouter.get('/checkout/orders/:id/payment-options', checkoutReadLimiter, async (req, res, next) => {
  try {
    const id = String(req.params.id);
    const prisma = getPrisma();
    const order = await prisma.order.findUnique({
      where: { id },
      include: { items: { include: { product: true } } },
    });
    if (!order) {
      res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Order not found.' } });
      return;
    }
    const allowed = await canAccessOrder(req, order);
    if (!allowed) {
      res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Order not found.' } });
      return;
    }
    if (order.status === 'AWAITING_SHIPPING' || order.totalCents === null || order.shippingCents === null) {
      res.status(409).json({ success: false, error: { code: 'SHIPPING_REQUIRED', message: 'Shipping quote required before payment.' } });
      return;
    }
    const pixAvailable = order.items.every((i) => (i.product?.pricePixCents ?? i.unitPriceCents) !== null);
    const cardAvailable = order.items.every((i) => i.product?.priceNormalCents !== null && i.product?.priceNormalCents !== undefined);
    // Recalculate totals from DB prices
    let pixSubtotal = 0;
    let cardSubtotal: number | null = 0;
    for (const i of order.items) {
      if (!i.product) { cardSubtotal = null; pixSubtotal += i.unitPriceCents * i.quantity; continue; }
      pixSubtotal += i.product.pricePixCents * i.quantity;
      if (cardSubtotal !== null && i.product.priceNormalCents !== null) cardSubtotal += i.product.priceNormalCents * i.quantity;
      else cardSubtotal = null;
    }
    res.status(200).json({
      success: true,
      data: {
        currency: order.currency,
        shippingCents: order.shippingCents,
        options: {
          pix: pixAvailable ? { available: true, subtotalCents: pixSubtotal, totalCents: pixSubtotal + order.shippingCents } : { available: false, reason: 'Pix price unavailable.' },
          card: cardAvailable && cardSubtotal !== null ? { available: true, subtotalCents: cardSubtotal, totalCents: cardSubtotal + order.shippingCents } : { available: false, reason: 'Card price (priceNormalCents) not configured for one or more items.' },
        },
      },
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : '';
    if ((err as any)?.code === 'CUSTOMER_SESSION_INFRA_ERROR' || message.includes('ADMIN_SESSION_SECRET')) {
      res.status(503).json({ success: false, error: { code: 'SERVICE_UNAVAILABLE', message: 'Serviço temporariamente indisponível.' } });
      return;
    }
    next(err);
  }
});
