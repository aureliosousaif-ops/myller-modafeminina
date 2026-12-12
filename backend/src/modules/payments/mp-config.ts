import { getPrisma } from '../../database/prisma.js';
import { getMercadoPagoPublicConfig as envPublic, assertMercadoPagoSandboxReady as envAssert } from '../../config/env.js';
import { decryptSecret } from '../../shared/security/credentials-crypto.js';

type MpResolved = { accessToken: string; publicKey: string; webhookSecret?: string; notificationUrl?: string; source: 'db' | 'env' };

async function readDbConfig(): Promise<any | null> {
  try {
    const prisma = getPrisma();
    const row = await (prisma as any).paymentProviderConfig.findUnique({ where: { provider: 'mercadopago' } });
    if (!row || !row.isActive) return null;
    return row;
  } catch {
    return null; // table may not exist yet / DB unavailable
  }
}

export async function resolveMercadoPagoPublicConfig() {
  const row = await readDbConfig();
  if (row && row.publicKey) {
    const env = row.environment === 'production' ? 'production' : 'sandbox';
    // Only sandbox is supported by checkout flow in this stage.
    if (env !== 'sandbox') {
      return { enabled: false, environment: 'sandbox' as const, publicKey: null as string | null, reason: 'Configuração do provedor está em produção; este ambiente suporta apenas sandbox.' };
    }
    return { enabled: true, environment: 'sandbox' as const, publicKey: String(row.publicKey), reason: null as string | null };
  }
  return envPublic();
}

export async function resolveMercadoPagoWebhookSecret(): Promise<string | undefined> {
  const row = await readDbConfig();
  if (row && row.webhookSecretEncrypted && row.webhookSecretIv && row.webhookSecretTag) {
    try { return decryptSecret({ ciphertext: row.webhookSecretEncrypted, iv: row.webhookSecretIv, tag: row.webhookSecretTag }); } catch { /* fall back */ }
  }
  const v = process.env.MP_WEBHOOK_SECRET;
  if (typeof v === 'string' && v.trim()) return v.trim();
  return undefined;
}

export async function resolveMercadoPagoReady(): Promise<MpResolved> {
  const row = await readDbConfig();
  if (row && row.accessTokenEncrypted && row.accessTokenIv && row.accessTokenTag && row.publicKey) {
    if (row.environment !== 'sandbox') {
      throw new Error('Mercado Pago payments are disabled: configured environment is not sandbox.');
    }
    const accessToken = decryptSecret({ ciphertext: row.accessTokenEncrypted, iv: row.accessTokenIv, tag: row.accessTokenTag });
    const cfg: MpResolved = { accessToken, publicKey: String(row.publicKey), source: 'db' };
    if (row.webhookSecretEncrypted && row.webhookSecretIv && row.webhookSecretTag) {
      cfg.webhookSecret = decryptSecret({ ciphertext: row.webhookSecretEncrypted, iv: row.webhookSecretIv, tag: row.webhookSecretTag });
    }
    return cfg;
  }
  const env = envAssert();
  return { ...env, source: 'env' };
}
