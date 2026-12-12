import type { Request, Response, NextFunction } from 'express';

type Entry = { count: number; resetAt: number };

const WINDOW_MS = 10 * 60 * 1000; // 10 minutes
const MAX_ATTEMPTS = 10;
const store = new Map<string, Entry>();

function getClientIp(req: Request): string {
  const ip = (req.ip || '').trim();
  if (ip) return ip;
  const remote = (req.socket.remoteAddress || '').trim();
  return remote || 'unknown';
}

const UPSTASH_INCR_EXPIRE_LUA = [
  "local c = redis.call('INCR', KEYS[1])",
  "if c == 1 then redis.call('PEXPIRE', KEYS[1], ARGV[1]) end",
  "local ttl = redis.call('PTTL', KEYS[1])",
  "if ttl < 0 then redis.call('PEXPIRE', KEYS[1], ARGV[1]); ttl = tonumber(ARGV[1]) end",
  "return {c, ttl}",
].join('\n');

async function incrementShared(key: string): Promise<{ count: number; resetAt: number }> {
  const url = process.env.UPSTASH_REDIS_REST_URL?.trim();
  const token = process.env.UPSTASH_REDIS_REST_TOKEN?.trim();
  if (url && token) {
    const base = url.replace(/\/$/, '');
    const res = await fetch(`${base}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(['EVAL', UPSTASH_INCR_EXPIRE_LUA, '1', key, String(WINDOW_MS)]),
    });
    if (!res.ok) throw new Error('rate_limit_store_unavailable');
    const data = await res.json() as { result?: unknown; error?: string };
    if (data && typeof data.error === 'string' && data.error) throw new Error('rate_limit_store_unavailable');
    const result = data?.result;
    if (!Array.isArray(result) || result.length < 2) throw new Error('rate_limit_store_invalid_response');
    const count = Number(result[0]);
    const ttlMs = Number(result[1]);
    if (!Number.isFinite(count) || count < 1 || !Number.isFinite(ttlMs) || ttlMs < 0) throw new Error('rate_limit_store_invalid_response');
    return { count, resetAt: Date.now() + ttlMs };
  }
  const now = Date.now();
  const existing = store.get(key);
  if (!existing || existing.resetAt <= now) {
    const entry = { count: 1, resetAt: now + WINDOW_MS };
    store.set(key, entry);
    return entry;
  }
  existing.count += 1;
  store.set(key, existing);
  return existing;
}

export async function loginRateLimit(req: Request, res: Response, next: NextFunction): Promise<void> {
  const ip = getClientIp(req);
  // Key by route + IP only (no payload fields).
  const key = `login:${ip}`;
  try {
    const current = await incrementShared(key);
    if (current.count > MAX_ATTEMPTS) {
      const retryAfter = Math.max(1, Math.ceil((current.resetAt - Date.now()) / 1000));
      res.setHeader('Retry-After', String(retryAfter));
      res.status(429).json({
        success: false,
        error: { code: 'RATE_LIMITED', message: 'Too many login attempts. Please try again later.' },
      });
      return;
    }
    next();
  } catch {
    res.status(503).json({ success: false, error: { code: 'RATE_LIMIT_UNAVAILABLE', message: 'Serviço temporariamente indisponível. Tente novamente.' } });
  }
}

export function _resetLoginRateLimitForTests(): void {
  store.clear();
}
