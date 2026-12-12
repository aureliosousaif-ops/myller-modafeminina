import { SignJWT, jwtVerify } from 'jose';
import type { Request, Response } from 'express';
import { env, getAdminSessionSecret } from '../../config/env.js';

export const ADMIN_SESSION_COOKIE = 'myller_admin_session';
const SESSION_TTL_SECONDS = 8 * 60 * 60; // 8 hours

export type AdminSessionPayload = {
  sub: string; // admin user id
  email: string;
  role: 'OWNER' | 'ADMIN' | 'MANAGER' | 'OPERATOR';
  name: string;
  sv: number; // sessionVersion
};

function getSecretKey(): Uint8Array {
  return new TextEncoder().encode(getAdminSessionSecret());
}

export async function createAdminSessionToken(payload: Omit<AdminSessionPayload, 'sv'> & { sv?: number }): Promise<string> {
  return new SignJWT({ email: payload.email, role: payload.role, name: payload.name, sv: payload.sv ?? 0 })
    .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
    .setSubject(payload.sub)
    .setIssuedAt()
    .setExpirationTime(`${SESSION_TTL_SECONDS}s`)
    .sign(getSecretKey());
}

export async function verifyAdminSessionToken(token: string): Promise<AdminSessionPayload | null> {
  try {
    const { payload } = await jwtVerify(token, getSecretKey(), { algorithms: ['HS256'] });
    if (typeof payload.sub !== 'string' || !payload.sub) return null;
    if (typeof payload.email !== 'string' || typeof payload.role !== 'string' || typeof payload.name !== 'string') return null;
    if (!['OWNER', 'ADMIN', 'MANAGER', 'OPERATOR'].includes(payload.role)) return null;
    const sv = typeof payload.sv === 'number' && Number.isInteger(payload.sv) && payload.sv >= 0 ? payload.sv : 0;
    return {
      sub: payload.sub,
      email: payload.email,
      role: payload.role as AdminSessionPayload['role'],
      name: payload.name,
      sv,
    };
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
    try {
      out[key] = decodeURIComponent(val);
    } catch {
      out[key] = val;
    }
  }
  return out;
}

export function getSessionTokenFromRequest(req: Request): string | null {
  const cookies = parseCookies(req.headers.cookie);
  return cookies[ADMIN_SESSION_COOKIE] || null;
}

export function setAdminSessionCookie(res: Response, token: string): void {
  const parts = [
    `${ADMIN_SESSION_COOKIE}=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${SESSION_TTL_SECONDS}`,
  ];
  // Secure in production; also safe behind Vercel HTTPS. In local dev http, omit to allow testing.
  if (env.isProduction) parts.push('Secure');
  res.setHeader('Set-Cookie', parts.join('; '));
}

export function clearAdminSessionCookie(res: Response): void {
  const parts = [
    `${ADMIN_SESSION_COOKIE}=`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    'Max-Age=0',
  ];
  if (env.isProduction) parts.push('Secure');
  res.setHeader('Set-Cookie', parts.join('; '));
}

export function isTrustedOrigin(req: Request): boolean {
  const secFetchSite = req.headers['sec-fetch-site'];
  if (typeof secFetchSite === 'string') {
    // Allow only same-origin browser navigations/requests. "none" is not expected for API POSTs.
    if (secFetchSite.toLowerCase() === 'same-origin') return true;
    if (['same-site', 'cross-site', 'none'].includes(secFetchSite.toLowerCase())) return false;
  }

  const origin = req.headers.origin;
  if (!origin) {
    // Deny by default when Origin is absent (no X-Requested-With fallback).
    return false;
  }

  try {
    const u = new URL(origin);
    if (env.corsOrigins.includes(origin)) return true;
    const host = req.headers.host;
    if (host && u.host === host) return true;
    // Also allow matching protocol+host against trusted configured origins
    return false;
  } catch {
    return false;
  }
}
