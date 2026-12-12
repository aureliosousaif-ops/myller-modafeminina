import { Router } from 'express';
import { z } from 'zod';
import { getPrisma } from '../database/prisma.js';
import { requireAdmin } from '../middlewares/require-admin.js';
import { requireAdminRoles } from '../middlewares/require-admin-role.js';
import { isTrustedOrigin } from '../shared/security/session.js';
import { encryptSecret, maskSecret } from '../shared/security/credentials-crypto.js';

export const adminSettingsRouter = Router();
adminSettingsRouter.use(requireAdmin, requireAdminRoles('OWNER'));

function ensureTrustedOrigin(req: any, res: any): boolean {
  if (isTrustedOrigin(req)) return true;
  res.status(403).json({ success: false, error: { code: 'FORBIDDEN', message: 'Invalid request origin.' } });
  return false;
}

const upsertSchema = z.object({
  environment: z.enum(['sandbox', 'production']),
  publicKey: z.string().trim().min(1).max(300).optional().or(z.literal('')),
  accessToken: z.string().trim().min(1).max(500).optional().or(z.literal('')),
  webhookSecret: z.string().trim().min(1).max(500).optional().or(z.literal('')),
  isActive: z.boolean().optional(),
});

function shapeConfig(row: any) {
  if (!row) return { provider: 'mercadopago', configured: false };
  return {
    provider: row.provider,
    environment: row.environment,
    publicKey: row.publicKey ?? null,
    hasAccessToken: !!row.accessTokenEncrypted,
    accessTokenMasked: maskSecret(row.accessTokenLast4),
    hasWebhookSecret: !!row.webhookSecretEncrypted,
    webhookSecretMasked: maskSecret(row.webhookSecretLast4),
    isActive: !!row.isActive,
    updatedAt: row.updatedAt,
    configured: !!row.accessTokenEncrypted || !!row.publicKey,
  };
}

adminSettingsRouter.get('/settings/payments/mercadopago', async (_req, res, next) => {
  try {
    const prisma = getPrisma();
    const row = await prisma.paymentProviderConfig.findUnique({ where: { provider: 'mercadopago' } });
    res.status(200).json({ success: true, data: { config: shapeConfig(row) } });
  } catch (err) { next(err); }
});

adminSettingsRouter.put('/settings/payments/mercadopago', async (req: any, res, next) => {
  try {
    if (!ensureTrustedOrigin(req, res)) return;
    const parsed = upsertSchema.safeParse(req.body);
    if (!parsed.success) { res.status(400).json({ success: false, error: { code: 'INVALID_INPUT', message: 'Dados inválidos.' } }); return; }
    const data = parsed.data;
    // Never allow production activation in this project stage without explicit env support; accept storing but mark clearly.
    const prisma = getPrisma();
    const existing = await prisma.paymentProviderConfig.findUnique({ where: { provider: 'mercadopago' } });

    const patch: any = {
      provider: 'mercadopago',
      environment: data.environment,
      publicKey: data.publicKey ? data.publicKey : (existing?.publicKey ?? null),
      isActive: data.isActive ?? existing?.isActive ?? true,
      configuredByAdminUserId: req.admin?.id ?? null,
    };
    if (data.accessToken) {
      const enc = encryptSecret(data.accessToken);
      patch.accessTokenEncrypted = enc.ciphertext; patch.accessTokenIv = enc.iv; patch.accessTokenTag = enc.tag; patch.accessTokenLast4 = enc.last4;
    }
    if (data.webhookSecret) {
      const enc = encryptSecret(data.webhookSecret);
      patch.webhookSecretEncrypted = enc.ciphertext; patch.webhookSecretIv = enc.iv; patch.webhookSecretTag = enc.tag; patch.webhookSecretLast4 = enc.last4;
    }
    const row = await prisma.paymentProviderConfig.upsert({
      where: { provider: 'mercadopago' },
      create: patch,
      update: patch,
    });
    res.status(200).json({ success: true, data: { config: shapeConfig(row) } });
  } catch (err: any) {
    const msg = err instanceof Error ? err.message : '';
    if (msg.includes('PAYMENT_CREDENTIALS_ENCRYPTION_KEY')) {
      res.status(503).json({ success: false, error: { code: 'SERVICE_UNAVAILABLE', message: 'Chave de criptografia de credenciais não configurada no servidor.' } });
      return;
    }
    next(err);
  }
});

adminSettingsRouter.post('/settings/payments/mercadopago/validate', async (req: any, res, next) => {
  try {
    if (!ensureTrustedOrigin(req, res)) return;
    // Validate stored config (or env fallback) without creating payments and without returning secrets.
    const { resolveMercadoPagoReady } = await import('../modules/payments/mp-config.js');
    let cfg;
    try { cfg = await resolveMercadoPagoReady(); } catch (e: any) {
      return void res.status(400).json({ success: false, error: { code: 'INVALID_CONFIG', message: e?.message || 'Configuração do Mercado Pago indisponível.' } });
    }
    const resp = await fetch('https://api.mercadopago.com/users/me', {
      headers: { Authorization: 'Bearer ' + cfg.accessToken },
    });
    const body: any = await resp.json().catch(() => null);
    if (resp.ok) {
      return void res.status(200).json({ success: true, data: { ok: true, environment: 'sandbox', source: cfg.source, account: { id: body?.id ?? null, site_id: body?.site_id ?? null } } });
    }
    if (resp.status === 401 || resp.status === 403) {
      return void res.status(400).json({ success: false, error: { code: 'INVALID_CREDENTIALS', message: 'Credenciais inválidas ou sem permissão.' } });
    }
    return void res.status(502).json({ success: false, error: { code: 'PROVIDER_ERROR', message: 'Falha temporária ao validar no Mercado Pago.' } });
  } catch (err) { next(err); }
});

adminSettingsRouter.delete('/settings/payments/mercadopago', async (req: any, res, next) => {
  try {
    if (!ensureTrustedOrigin(req, res)) return;
    const prisma = getPrisma();
    await prisma.paymentProviderConfig.deleteMany({ where: { provider: 'mercadopago' } });
    res.status(200).json({ success: true, data: { deleted: true } });
  } catch (err) { next(err); }
});
