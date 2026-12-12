import { SignJWT, jwtVerify } from 'jose';
import type { Request, Response } from 'express';
import { env, getAdminSessionSecret } from '../../config/env.js';

export const CUSTOMER_SESSION_COOKIE = 'myller_customer_session';
const SESSION_TTL_SECONDS = 30 * 24 * 60 * 60; // 30 days

export type CustomerSessionPayload = {
  sub: string; // customer id
  email: string;
  name: string;
  kind: 'CUSTOMER';
  sv: number; // sessionVersion
};

function getSecretKey(): Uint8Array {
  return new TextEncoder().encode(getAdminSessionSecret());
}

export async function createCustomerSessionToken(payload: Omit<CustomerSessionPayload, 'kind' | 'sv'> & { sv?: number }): Promise<string> {
  return new SignJWT({ email: payload.email, name: payload.name, kind: 'CUSTOMER', sv: payload.sv ?? 0 })
    .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
    .setSubject(payload.sub)
    .setIssuedAt()
    .setExpirationTime(`${SESSION_TTL_SECONDS}s`)
    .sign(getSecretKey());
}

export async function verifyCustomerSessionToken(token: string): Promise<CustomerSessionPayload | null> {
  try {
    const { payload } = await jwtVerify(token, getSecretKey(), { algorithms: ['HS256'] });
    if (typeof payload.sub !== 'string' || !payload.sub) return null;
    if (payload.kind !== 'CUSTOMER') return null;
    if (typeof payload.email !== 'string' || typeof payload.name !== 'string') return null;
    const sv = typeof payload.sv === 'number' && Number.isInteger(payload.sv) && payload.sv >= 0 ? payload.sv : 0;
    return { sub: payload.sub, email: payload.email, name: payload.name, kind: 'CUSTOMER', sv };
  } catch {
    return null;
  }
}

export function parseCookies(header: string | undefined): Record<string, string> {
  if (!header) return {};
  const out: Record<string, string> = {};
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx < 0) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (!key) continue;
    try { out[key] = decodeURIComponent(val); } catch { out[key] = val; }
  }
  return out;
}

export function getCustomerSessionTokenFromRequest(req: Request): string | null {
  const cookies = parseCookies(req.headers.cookie);
  return cookies[CUSTOMER_SESSION_COOKIE] || null;
}

export function setCustomerSessionCookie(res: Response, token: string): void {
  const parts = [
    `${CUSTOMER_SESSION_COOKIE}=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${SESSION_TTL_SECONDS}`,
  ];
  if (env.isProduction) parts.push('Secure');
  res.setHeader('Set-Cookie', parts.join('; '));
}

export function clearCustomerSessionCookie(res: Response): void {
  const parts = [
    `${CUSTOMER_SESSION_COOKIE}=`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    'Max-Age=0',
  ];
  if (env.isProduction) parts.push('Secure');
  res.setHeader('Set-Cookie', parts.join('; '));
}
