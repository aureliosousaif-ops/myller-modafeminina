import type { Request, Response, NextFunction } from 'express';

type Entry = { count: number; resetAt: number };
const store = new Map<string, Entry>();

export interface RateLimitOptions {
  windowMs: number;
  max: number;
  keyPrefix: string;
}

function getClientIp(req: Request): string {
  // Express resolves req.ip based on trust proxy config.
  return req.ip || req.socket.remoteAddress || 'unknown';
}

export function createRateLimit(options: RateLimitOptions) {
  return (req: Request, res: Response, next: NextFunction) => {
    const now = Date.now();
    const ip = getClientIp(req);
    const idem = typeof (req.body as any)?.idempotencyKey === 'string' ? String((req.body as any).idempotencyKey) : '';
    // For idempotent retries, do not penalize the same IP+idempotencyKey within window as harshly.
    const key = `${options.keyPrefix}:${ip}:${idem || '-'}`;
    const current = store.get(key);

    if (!current || current.resetAt <= now) {
      store.set(key, { count: 1, resetAt: now + options.windowMs });
      next();
      return;
    }

    if (current.count >= options.max) {
      const retryAfter = Math.max(1, Math.ceil((current.resetAt - now) / 1000));
      res.setHeader('Retry-After', String(retryAfter));
      res.status(429).json({ success: false, error: { code: 'RATE_LIMITED', message: 'Too many requests. Please try again later.' } });
      return;
    }

    current.count += 1;
    store.set(key, current);
    next();
  };
}

export function _resetPublicRateLimitForTests() {
  store.clear();
}
