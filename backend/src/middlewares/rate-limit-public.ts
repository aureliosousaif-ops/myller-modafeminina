import type { Request, Response, NextFunction } from 'express';

type Entry = { count: number; resetAt: number };

export interface RateLimitStore {
  increment(key: string, windowMs: number): Promise<{ count: number; resetAt: number }>;
  reset?(): Promise<void> | void;
}

class MemoryRateLimitStore implements RateLimitStore {
  private store = new Map<string, Entry>();
  async increment(key: string, windowMs: number): Promise<{ count: number; resetAt: number }> {
    const now = Date.now();
    const current = this.store.get(key);
    if (!current || current.resetAt <= now) {
      const entry = { count: 1, resetAt: now + windowMs };
      this.store.set(key, entry);
      return entry;
    }
    current.count += 1;
    this.store.set(key, current);
    return current;
  }
  reset() { this.store.clear(); }
}

// Optional shared store via Upstash Redis REST (only when explicitly configured).
// No external service is created/configured here; if env vars are absent, memory fallback is used.
// Uses EVAL for atomic INCR + PEXPIRE to avoid keys without TTL.
const UPSTASH_INCR_EXPIRE_LUA = [
  "local c = redis.call('INCR', KEYS[1])",
  "if c == 1 then redis.call('PEXPIRE', KEYS[1], ARGV[1]) end",
  "local ttl = redis.call('PTTL', KEYS[1])",
  "if ttl < 0 then redis.call('PEXPIRE', KEYS[1], ARGV[1]); ttl = tonumber(ARGV[1]) end",
  "return {c, ttl}",
].join('\n');

export class UpstashRestRateLimitStore implements RateLimitStore {
  constructor(private baseUrl: string, private token: string, private fetchFn: typeof fetch = fetch) {}
  async increment(key: string, windowMs: number): Promise<{ count: number; resetAt: number }> {
    const url = this.baseUrl.replace(/\/$/, '');
    const res = await this.fetchFn(`${url}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${this.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(['EVAL', UPSTASH_INCR_EXPIRE_LUA, '1', key, String(windowMs)]),
    });
    if (!res.ok) throw new Error('rate_limit_store_unavailable');
    const data = await res.json() as { result?: unknown; error?: string };
    if (data && typeof data.error === 'string' && data.error) throw new Error('rate_limit_store_unavailable');
    const result = data?.result;
    if (!Array.isArray(result) || result.length < 2) throw new Error('rate_limit_store_invalid_response');
    const count = Number(result[0]);
    const ttlMs = Number(result[1]);
    if (!Number.isFinite(count) || count < 1 || !Number.isFinite(ttlMs) || ttlMs < 0) {
      throw new Error('rate_limit_store_invalid_response');
    }
    return { count, resetAt: Date.now() + ttlMs };
  }
}

function createDefaultStore(): RateLimitStore {
  const url = process.env.UPSTASH_REDIS_REST_URL?.trim();
  const token = process.env.UPSTASH_REDIS_REST_TOKEN?.trim();
  if (url && token) return new UpstashRestRateLimitStore(url, token);
  return new MemoryRateLimitStore();
}

const defaultStore = createDefaultStore();

export interface RateLimitOptions {
  windowMs: number;
  max: number;
  keyPrefix: string;
  store?: RateLimitStore;
}

function getClientIp(req: Request): string {
  return req.ip || req.socket.remoteAddress || 'unknown';
}

export function createRateLimit(options: RateLimitOptions) {
  const store = options.store ?? defaultStore;
  return async (req: Request, res: Response, next: NextFunction) => {
    const now = Date.now();
    const ip = getClientIp(req);
    // Key by route + client IP only. Do NOT include idempotencyKey or arbitrary payload fields,
    // otherwise attackers can rotate payload values to bypass limits.
    const key = `${options.keyPrefix}:${ip}`;
    try {
      const current = await store.increment(key, options.windowMs);
      if (current.count > options.max) {
        const retryAfter = Math.max(1, Math.ceil((current.resetAt - now) / 1000));
        res.setHeader('Retry-After', String(retryAfter));
        res.status(429).json({ success: false, error: { code: 'RATE_LIMITED', message: 'Too many requests. Please try again later.' } });
        return;
      }
      next();
    } catch {
      // Fail-closed when the configured store is unavailable (do not silently weaken protection).
      res.status(503).json({ success: false, error: { code: 'RATE_LIMIT_UNAVAILABLE', message: 'Serviço temporariamente indisponível. Tente novamente.' } });
    }
  };
}

export function _resetPublicRateLimitForTests() {
  if (defaultStore instanceof MemoryRateLimitStore) defaultStore.reset();
}
