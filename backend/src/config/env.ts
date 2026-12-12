import { z } from 'zod';

const emptyToUndefined = (value: unknown) => {
  if (typeof value !== 'string') return value;
  const trimmed = value.trim();
  return trimmed === '' ? undefined : trimmed;
};

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(3333),
  CORS_ORIGIN: z
    .string()
    .optional()
    .default('http://127.0.0.1:4173,http://localhost:4173'),
  // Prepared for external PostgreSQL (provider defined later). Not required for /health.
  DATABASE_URL: z.preprocess(emptyToUndefined, z.string().min(1).optional()),
  // Optional at boot/health; required for admin auth operations.
  ADMIN_SESSION_SECRET: z.preprocess(
    emptyToUndefined,
    z.string().min(32, 'ADMIN_SESSION_SECRET must be at least 32 characters').optional(),
  ),
  // Mercado Pago (Sandbox only in this stage). Optional at boot/health.
  MP_ENVIRONMENT: z.preprocess(emptyToUndefined, z.enum(['sandbox']).optional()),
  MP_PUBLIC_KEY: z.preprocess(emptyToUndefined, z.string().min(1).optional()),
  MP_ACCESS_TOKEN: z.preprocess(emptyToUndefined, z.string().min(1).optional()),
  MP_WEBHOOK_SECRET: z.preprocess(emptyToUndefined, z.string().min(1).optional()),
  MP_NOTIFICATION_URL: z.preprocess(emptyToUndefined, z.string().url().optional()),
  // Internal cron/expiration endpoint secret.
  CRON_SECRET: z.preprocess(emptyToUndefined, z.string().min(16).optional()),
});

const parsed = envSchema.safeParse(process.env);

if (!parsed.success) {
  const issues = parsed.error.issues
    .map((issue) => `${issue.path.join('.')}: ${issue.message}`)
    .join('; ');
  throw new Error(`Invalid environment variables: ${issues}`);
}

const raw = parsed.data;

const corsOrigins = raw.CORS_ORIGIN.split(',')
  .map((origin) => origin.trim())
  .filter(Boolean);

export const env = {
  ...raw,
  corsOrigins,
  isProduction: raw.NODE_ENV === 'production',
  isTest: raw.NODE_ENV === 'test',
};

export function getAdminSessionSecret(): string {
  const fromEnv = env.ADMIN_SESSION_SECRET;
  const fromProcess = typeof process.env.ADMIN_SESSION_SECRET === 'string' ? process.env.ADMIN_SESSION_SECRET.trim() : '';
  const secret = fromEnv || (fromProcess.length > 0 ? fromProcess : undefined);
  if (!secret) {
    throw new Error('ADMIN_SESSION_SECRET is required for admin authentication operations.');
  }
  // Require >= 32 chars; operationally generate with CSPRNG (32+ bytes, e.g. openssl rand -base64 48).
  if (secret.length < 32) {
    throw new Error('ADMIN_SESSION_SECRET must be at least 32 characters.');
  }
  const blocked = new Set(['', 'changeme', 'change-me', 'default', 'password', 'secret', 'admin', '123456']);
  if (blocked.has(secret.trim().toLowerCase())) {
    throw new Error('ADMIN_SESSION_SECRET is too weak.');
  }
  return secret;
}

function readEnv(name: string): string | undefined {
  const v = process.env[name];
  if (typeof v !== 'string') return undefined;
  const t = v.trim();
  return t ? t : undefined;
}

export function getMercadoPagoPublicConfig() {
  const mpEnv = readEnv('MP_ENVIRONMENT');
  const publicKey = readEnv('MP_PUBLIC_KEY');
  if (mpEnv !== 'sandbox') {
    return { enabled: false, environment: 'sandbox' as const, publicKey: null as string | null, reason: 'MP_ENVIRONMENT must be sandbox in this stage.' };
  }
  return {
    enabled: Boolean(publicKey),
    environment: 'sandbox' as const,
    publicKey: publicKey ?? null,
    reason: publicKey ? null : 'MP_PUBLIC_KEY is not configured.',
  };
}

export function assertMercadoPagoSandboxReady(): { accessToken: string; publicKey: string; webhookSecret?: string; notificationUrl?: string } {
  const mpEnv = readEnv('MP_ENVIRONMENT');
  const publicKey = readEnv('MP_PUBLIC_KEY');
  const accessToken = readEnv('MP_ACCESS_TOKEN');
  const webhookSecret = readEnv('MP_WEBHOOK_SECRET');
  const notificationUrl = readEnv('MP_NOTIFICATION_URL');
  if (mpEnv !== 'sandbox') {
    throw new Error('Mercado Pago payments are disabled: MP_ENVIRONMENT must be set to sandbox.');
  }
  const missing: string[] = [];
  if (!publicKey) missing.push('MP_PUBLIC_KEY');
  if (!accessToken) missing.push('MP_ACCESS_TOKEN');
  if (missing.length) {
    throw new Error(`Mercado Pago sandbox is not configured. Missing: ${missing.join(', ')}`);
  }
  const cfg: { accessToken: string; publicKey: string; webhookSecret?: string; notificationUrl?: string } = {
    accessToken: accessToken as string,
    publicKey: publicKey as string,
  };
  if (webhookSecret) cfg.webhookSecret = webhookSecret;
  if (notificationUrl) cfg.notificationUrl = notificationUrl;
  return cfg;
}

export function getCronSecret(): string {
  const secret = readEnv('CRON_SECRET');
  if (!secret) throw new Error('CRON_SECRET is required for internal payment expiration.');
  return secret;
}


export function getPaymentCredentialsEncryptionKey(): string {
  const secret = readEnv('PAYMENT_CREDENTIALS_ENCRYPTION_KEY');
  if (!secret) throw new Error('PAYMENT_CREDENTIALS_ENCRYPTION_KEY is required for payment credential management.');
  return secret;
}

export type Env = typeof env;
