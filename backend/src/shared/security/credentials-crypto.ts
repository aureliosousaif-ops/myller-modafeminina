import crypto from 'node:crypto';
import { getPaymentCredentialsEncryptionKey } from '../../config/env.js';

function parseKey(raw: string): Buffer {
  const s = raw.trim();
  // hex (64 chars)
  if (/^[0-9a-fA-F]{64}$/.test(s)) return Buffer.from(s, 'hex');
  // base64
  try {
    const b = Buffer.from(s, 'base64');
    if (b.length === 32) return b;
  } catch { /* ignore */ }
  // utf-8 only if exactly 32 bytes (explicit; avoid weak passphrases)
  const utf = Buffer.from(s, 'utf8');
  if (utf.length === 32) return utf;
  throw new Error('PAYMENT_CREDENTIALS_ENCRYPTION_KEY must be 32 bytes (base64 or hex).');
}

export type EncryptedValue = { ciphertext: string; iv: string; tag: string; last4: string };

export function encryptSecret(plain: string): EncryptedValue {
  const key = parseKey(getPaymentCredentialsEncryptionKey());
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const ciphertext = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return {
    ciphertext: ciphertext.toString('base64'),
    iv: iv.toString('base64'),
    tag: tag.toString('base64'),
    last4: plain.slice(-4),
  };
}

export function decryptSecret(enc: { ciphertext: string; iv: string; tag: string }): string {
  const key = parseKey(getPaymentCredentialsEncryptionKey());
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(enc.iv, 'base64'));
  decipher.setAuthTag(Buffer.from(enc.tag, 'base64'));
  const plain = Buffer.concat([decipher.update(Buffer.from(enc.ciphertext, 'base64')), decipher.final()]);
  return plain.toString('utf8');
}

export function maskSecret(last4: string | null | undefined): string | null {
  if (!last4) return null;
  return '****' + last4;
}
