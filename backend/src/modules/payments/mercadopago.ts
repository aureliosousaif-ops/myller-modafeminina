import crypto from 'node:crypto';
import { MercadoPagoConfig, Payment } from 'mercadopago';
import { resolveMercadoPagoReady } from './mp-config.js';

export type MpPaymentCreateInput = {
  amountCents: number;
  description: string;
  payerEmail: string;
  externalReference: string;
  idempotencyKey: string;
  paymentMethod: 'PIX' | 'CARD';
  // PIX
  // CARD
  token?: string;
  installments?: number;
  paymentMethodId?: string;
  issuerId?: string | number;
  payerIdentification?: { type: string; number: string };
};

export type MpPaymentResult = {
  externalId: string;
  status: string;
  statusDetail?: string | null;
  qrCode?: string | null;
  qrCodeBase64?: string | null;
  ticketUrl?: string | null;
  raw: unknown;
};

export async function getMpPaymentClient() {
  const cfg = await resolveMercadoPagoReady();
  const client = new MercadoPagoConfig({ accessToken: cfg.accessToken, options: { timeout: 10000 } });
  return { payment: new Payment(client), cfg };
}

export async function createMercadoPagoPayment(input: MpPaymentCreateInput): Promise<MpPaymentResult> {
  const { payment } = await getMpPaymentClient();
  const transactionAmount = Number((input.amountCents / 100).toFixed(2));

  const body: any = {
    transaction_amount: transactionAmount,
    description: input.description,
    external_reference: input.externalReference,
    payer: { email: input.payerEmail },
  };

  if (input.paymentMethod === 'PIX') {
    body.payment_method_id = 'pix';
  } else {
    if (!input.token || !input.paymentMethodId) {
      throw new Error('Card payment requires token and payment_method_id.');
    }
    body.token = input.token;
    body.installments = input.installments && input.installments > 0 ? input.installments : 1;
    body.payment_method_id = input.paymentMethodId;
    if (input.issuerId) body.issuer_id = input.issuerId;
    if (input.payerIdentification) body.payer = { ...body.payer, identification: input.payerIdentification };
  }

  // The SDK v2 accepts requestOptions.idempotencyKey in newer versions; also pass via header fallback.
  const result: any = await (payment as any).create({
    body,
    requestOptions: { idempotencyKey: input.idempotencyKey },
  });

  const poi = result?.point_of_interaction?.transaction_data;
  return {
    externalId: String(result?.id ?? ''),
    status: String(result?.status ?? 'pending'),
    statusDetail: result?.status_detail ?? null,
    qrCode: poi?.qr_code ?? null,
    qrCodeBase64: poi?.qr_code_base64 ?? null,
    ticketUrl: poi?.ticket_url ?? null,
    raw: result,
  };
}

export async function getMercadoPagoPayment(externalId: string): Promise<any> {
  const { payment } = await getMpPaymentClient();
  return await (payment as any).get({ id: externalId });
}

export function verifyMercadoPagoWebhookSignature(params: {
  xSignature: string | undefined;
  xRequestId: string | undefined;
  dataId: string | undefined;
  secret: string | undefined;
  nowMs?: number;
  toleranceSeconds?: number;
}): boolean {
  const { xSignature, xRequestId, dataId, secret } = params;
  if (!xSignature || !xRequestId || !dataId || !secret) return false;

  // Mercado Pago format: ts=...,v1=...
  const parts: Record<string, string> = {};
  for (const p of xSignature.split(',')) {
    const [k, ...rest] = p.split('=');
    const key = (k ?? '').trim();
    const value = rest.join('=').trim();
    if (key) parts[key] = value;
  }
  const ts = parts.ts;
  const v1 = parts.v1;
  if (!ts || !v1) return false;
  if (!/^\d+$/.test(ts)) return false;
  if (!/^[a-fA-F0-9]+$/.test(v1)) return false;

  const tsMs = Number(ts) * 1000;
  const nowMs = params.nowMs ?? Date.now();
  const toleranceSeconds = params.toleranceSeconds ?? 300;
  if (!Number.isFinite(tsMs) || Math.abs(nowMs - tsMs) > toleranceSeconds * 1000) {
    return false;
  }

  // Manifest must use the original signed values (no normalization).
  const manifest = `id:${dataId};request-id:${xRequestId};ts:${ts};`;
  const expected = crypto.createHmac('sha256', secret).update(manifest).digest('hex');
  try {
    const a = Buffer.from(expected, 'hex');
    const b = Buffer.from(v1, 'hex');
    if (a.length !== b.length) return false;
    return crypto.timingSafeEqual(a, b);
  } catch {
    return false;
  }
}
