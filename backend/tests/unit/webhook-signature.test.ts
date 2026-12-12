import crypto from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { verifyMercadoPagoWebhookSignature } from '../../src/modules/payments/mercadopago.js';

function sign(params: { dataId: string; requestId: string; ts: string; secret: string }) {
  const manifest = `id:${params.dataId};request-id:${params.requestId};ts:${params.ts};`;
  const v1 = crypto.createHmac('sha256', params.secret).update(manifest).digest('hex');
  return { xSignature: `ts=${params.ts},v1=${v1}`, xRequestId: params.requestId };
}

describe('verifyMercadoPagoWebhookSignature', () => {
  const secret = 'test-webhook-secret';
  const dataId = '123456';
  const requestId = 'req-abc';
  const ts = String(Math.floor(Date.now() / 1000));

  it('accepts a valid signature', () => {
    const { xSignature, xRequestId } = sign({ dataId, requestId, ts, secret });
    expect(verifyMercadoPagoWebhookSignature({ xSignature, xRequestId, dataId, secret, nowMs: Number(ts) * 1000 })).toBe(true);
  });

  it('rejects invalid signature', () => {
    const { xRequestId } = sign({ dataId, requestId, ts, secret });
    expect(verifyMercadoPagoWebhookSignature({ xSignature: `ts=${ts},v1=deadbeef`, xRequestId, dataId, secret, nowMs: Number(ts) * 1000 })).toBe(false);
  });

  it('rejects expired timestamp', () => {
    const oldTs = String(Math.floor((Date.now() - 1000 * 1000) / 1000));
    const { xSignature, xRequestId } = sign({ dataId, requestId, ts: oldTs, secret });
    expect(verifyMercadoPagoWebhookSignature({ xSignature, xRequestId, dataId, secret, nowMs: Date.now() })).toBe(false);
  });

  it('rejects tampered request id', () => {
    const { xSignature } = sign({ dataId, requestId, ts, secret });
    expect(verifyMercadoPagoWebhookSignature({ xSignature, xRequestId: 'other', dataId, secret, nowMs: Number(ts) * 1000 })).toBe(false);
  });

  it('rejects missing fields', () => {
    const { xSignature, xRequestId } = sign({ dataId, requestId, ts, secret });
    expect(verifyMercadoPagoWebhookSignature({ xSignature, xRequestId, dataId: undefined, secret })).toBe(false);
  });
});
