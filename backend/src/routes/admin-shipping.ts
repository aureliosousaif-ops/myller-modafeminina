import { Router } from 'express';
import { z } from 'zod';
import { getPrisma } from '../database/prisma.js';
import { requireAdmin } from '../middlewares/require-admin.js';
import { ADMIN_PANEL_ROLES, requireAdminRoles } from '../middlewares/require-admin-role.js';
import { isTrustedOrigin } from '../shared/security/session.js';

export const adminShippingRouter = Router();
adminShippingRouter.use(requireAdmin, requireAdminRoles(...ADMIN_PANEL_ROLES));

adminShippingRouter.get('/orders/awaiting-shipping', async (_req, res, next) => {
  try {
    const prisma = getPrisma();
    const orders = await prisma.order.findMany({
      where: { status: 'AWAITING_SHIPPING' },
      orderBy: { createdAt: 'asc' },
      select: { id: true, code: true, status: true, subtotalCents: true, shippingCents: true, totalCents: true, createdAt: true, shippingCity: true, shippingState: true, shippingCep: true },
    });
    res.status(200).json({ success: true, data: { items: orders } });
  } catch (err) {
    const message = err instanceof Error ? err.message : '';
    if (message.includes('DATABASE_URL')) return void res.status(503).json({ success: false, error: { code: 'SERVICE_UNAVAILABLE', message: 'Database unavailable.' } });
    next(err);
  }
});

adminShippingRouter.post('/orders/:id/shipping/me-sandbox-quote', async (req: any, res, next) => {
  try {
    if (!isTrustedOrigin(req)) {
      return void res.status(403).json({ success: false, error: { code: 'FORBIDDEN', message: 'Invalid request origin.' } });
    }
    const token = process.env.ME_SANDBOX_TOKEN;
    const userAgent = process.env.ME_USER_AGENT;
    if (!token || !userAgent) {
      return void res.status(503).json({
        success: false,
        error: { code: 'SANDBOX_UNAVAILABLE', message: 'Cotação Sandbox indisponível: credenciais e User-Agent não configurados.' },
      });
    }
    const order = await getPrisma().order.findUnique({
      where: { id: String(req.params.id) },
      select: {
        id: true,
        status: true,
        shippingCep: true,
        items: {
          select: {
            productId: true,
            productNameSnapshot: true,
            unitPriceCents: true,
            quantity: true,
            product: {
              select: {
                weightGrams: true,
                packageHeightMm: true,
                packageWidthMm: true,
                packageLengthMm: true,
              },
            },
          },
        },
      },
    });
    if (!order) return void res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Pedido não encontrado.' } });
    if (order.status !== 'AWAITING_SHIPPING') {
      return void res.status(409).json({ success: false, error: { code: 'INVALID_STATE', message: 'O pedido não aguarda cotação de frete.' } });
    }
    const postalCode = String(order.shippingCep || '').replace(/\D/g, '');
    if (!/^\d{8}$/.test(postalCode)) {
      return void res.status(400).json({ success: false, error: { code: 'INVALID_POSTAL_CODE', message: 'CEP de destino inválido.' } });
    }
    if (!order.items.length || order.items.some((item: any) =>
      !item.productId || !item.product ||
      !item.product.weightGrams || !item.product.packageHeightMm ||
      !item.product.packageWidthMm || !item.product.packageLengthMm ||
      item.product.packageHeightMm % 10 !== 0 ||
      item.product.packageWidthMm % 10 !== 0 ||
      item.product.packageLengthMm % 10 !== 0
    )) {
      return void res.status(422).json({
        success: false,
        error: { code: 'PACKAGE_DATA_REQUIRED', message: 'Cotação bloqueada: todos os produtos precisam de peso e dimensões reais em centímetros inteiros.' },
      });
    }
    const products = order.items.map((item: any) => ({
      id: item.productId,
      width: item.product.packageWidthMm / 10,
      height: item.product.packageHeightMm / 10,
      length: item.product.packageLengthMm / 10,
      weight: item.product.weightGrams / 1000,
      insurance_value: Number((item.unitPriceCents / 100).toFixed(2)),
      quantity: item.quantity,
    }));
    const response = await fetch('https://sandbox.melhorenvio.com.br/api/v2/me/shipment/calculate', {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
        'User-Agent': userAgent,
      },
      body: JSON.stringify({
        from: { postal_code: '77750000' },
        to: { postal_code: postalCode },
        products,
        options: { receipt: false, own_hand: false },
      }),
      signal: AbortSignal.timeout(12_000),
    });
    if (!response.ok) {
      return void res.status(502).json({ success: false, error: { code: 'SANDBOX_QUOTE_FAILED', message: 'Melhor Envio Sandbox não retornou uma cotação válida.' } });
    }
    const raw = await response.json() as any;
    if (!Array.isArray(raw)) {
      return void res.status(502).json({ success: false, error: { code: 'SANDBOX_QUOTE_FAILED', message: 'Resposta de cotação inválida.' } });
    }
    const quotes = raw
      .filter((quote: any) => Number.isFinite(Number(quote.custom_price ?? quote.price)) && Number(quote.custom_price ?? quote.price) >= 0)
      .map((quote: any) => ({
        serviceId: Number(quote.id),
        name: String(quote.name || 'Serviço'),
        company: String(quote.company?.name || ''),
        priceCents: Math.round(Number(quote.custom_price ?? quote.price) * 100),
        deliveryDays: Number(quote.custom_delivery_time ?? quote.delivery_time) || null,
      }));
    res.json({ success: true, data: { environment: 'SANDBOX', originPostalCode: '77750-000', quotes } });
  } catch (err) {
    if (err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError')) {
      return void res.status(504).json({ success: false, error: { code: 'SANDBOX_TIMEOUT', message: 'Tempo limite da cotação Sandbox excedido.' } });
    }
    next(err);
  }
});

const quoteSchema = z.object({
  shippingCents: z.number().int().min(0).max(1000000),
  quoteSource: z.enum(['MANUAL', 'ME_SANDBOX']).optional(),
  quoteServiceName: z.string().trim().max(120).optional(),
  quoteDeliveryDays: z.number().int().min(1).max(365).optional(),
});

adminShippingRouter.patch('/orders/:id/shipping', async (req: any, res, next) => {
  try {
    if (!['OWNER','ADMIN','MANAGER'].includes(req.admin?.role)) {
      return void res.status(403).json({ success: false, error: { code: 'FORBIDDEN', message: 'Sem permissão para cotar frete.' } });
    }
    const parsed = quoteSchema.safeParse(req.body);
    if (!parsed.success) return void res.status(400).json({ success: false, error: { code: 'INVALID_INPUT', message: 'Invalid shipping amount.' } });
    const prisma = getPrisma();
    const order = await prisma.order.findUnique({ where: { id: String(req.params.id) } });
    if (!order) return void res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Order not found.' } });
    if (order.status !== 'AWAITING_SHIPPING') return void res.status(409).json({ success: false, error: { code: 'INVALID_STATE', message: 'Order is not awaiting shipping.' } });
    const shippingCents = parsed.data.shippingCents;
    const totalCents = order.subtotalCents - order.discountCents + shippingCents;
    const quoteSource = parsed.data.quoteSource ?? 'MANUAL';
    const adminNote = quoteSource === 'ME_SANDBOX'
      ? `Frete cotado em Melhor Envio Sandbox${parsed.data.quoteServiceName ? ` (${parsed.data.quoteServiceName})` : ''}${parsed.data.quoteDeliveryDays ? `; prazo ${parsed.data.quoteDeliveryDays} dias` : ''}: R$ ${(shippingCents/100).toFixed(2)}. Nenhuma etiqueta contratada.`
      : `Frete cotado manualmente: R$ ${(shippingCents/100).toFixed(2)}.`;
    const updated = await prisma.order.update({
      where: { id: order.id },
      data: { shippingCents, totalCents, status: 'PENDING', adminNote },
      select: { id: true, code: true, status: true, shippingCents: true, totalCents: true },
    });
    res.status(200).json({ success: true, data: { order: updated } });
  } catch (err) {
    const message = err instanceof Error ? err.message : '';
    if (message.includes('DATABASE_URL')) return void res.status(503).json({ success: false, error: { code: 'SERVICE_UNAVAILABLE', message: 'Database unavailable.' } });
    next(err);
  }
});
