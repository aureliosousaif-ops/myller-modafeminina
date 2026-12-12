import { describe, expect, it, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import { createRateLimit, UpstashRestRateLimitStore } from '../../src/middlewares/rate-limit-public.js';

describe('A6 rate limit', () => {
  it('limits after max requests (memory fallback/local)', async () => {
    const app = express();
    app.get('/t', createRateLimit({ windowMs: 60_000, max: 2, keyPrefix: 't1' }), (_req, res) => res.json({ ok: true }));
    const a = await request(app).get('/t');
    const b = await request(app).get('/t');
    const c = await request(app).get('/t');
    expect(a.status).toBe(200);
    expect(b.status).toBe(200);
    expect(c.status).toBe(429);
    expect(c.body.error.code).toBe('RATE_LIMITED');
  });

  it('does not allow bypass by rotating idempotencyKey payload', async () => {
    const app = express();
    app.use(express.json());
    app.post('/t', createRateLimit({ windowMs: 60_000, max: 2, keyPrefix: 't2' }), (_req, res) => res.json({ ok: true }));
    const a = await request(app).post('/t').send({ idempotencyKey: 'a' });
    const b = await request(app).post('/t').send({ idempotencyKey: 'b' });
    const c = await request(app).post('/t').send({ idempotencyKey: 'c' });
    expect(a.status).toBe(200);
    expect(b.status).toBe(200);
    expect(c.status).toBe(429);
  });

  it('Upstash adapter increments atomically via EVAL and returns TTL', async () => {
    const fetchFn = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ result: [1, 60000] }),
    });
    const store = new UpstashRestRateLimitStore('https://example.upstash.io', 'token', fetchFn as any);
    const r = await store.increment('k', 60000);
    expect(r.count).toBe(1);
    expect(r.resetAt).toBeGreaterThan(Date.now());
    expect(fetchFn).toHaveBeenCalledTimes(1);
    const body = JSON.parse((fetchFn.mock.calls[0] as any)[1].body);
    expect(body[0]).toBe('EVAL');
    expect(body[3]).toBe('k');
  });

  it('Upstash adapter fails closed on HTTP error', async () => {
    const fetchFn = vi.fn().mockResolvedValue({ ok: false, json: async () => ({}) });
    const store = new UpstashRestRateLimitStore('https://example.upstash.io', 'token', fetchFn as any);
    await expect(store.increment('k', 60000)).rejects.toThrow();
  });

  it('Upstash adapter fails closed on invalid response', async () => {
    const fetchFn = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ result: 'bad' }) });
    const store = new UpstashRestRateLimitStore('https://example.upstash.io', 'token', fetchFn as any);
    await expect(store.increment('k', 60000)).rejects.toThrow();
  });

  it('Upstash adapter fails closed on redis error payload', async () => {
    const fetchFn = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ error: 'ERR something' }) });
    const store = new UpstashRestRateLimitStore('https://example.upstash.io', 'token', fetchFn as any);
    await expect(store.increment('k', 60000)).rejects.toThrow();
  });

  it('middleware returns 503 when store unavailable (fail-closed)', async () => {
    const app = express();
    const badStore = { increment: vi.fn().mockRejectedValue(new Error('down')) };
    app.get('/t', createRateLimit({ windowMs: 60000, max: 2, keyPrefix: 't3', store: badStore as any }), (_req, res) => res.json({ ok: true }));
    const res = await request(app).get('/t');
    expect(res.status).toBe(503);
    expect(res.body.error.code).toBe('RATE_LIMIT_UNAVAILABLE');
  });
});
