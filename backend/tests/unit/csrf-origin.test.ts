import { describe, expect, it, vi } from 'vitest';
import { requireTrustedOrigin } from '../../src/middlewares/require-trusted-origin.js';

function mockRes() {
  const res: any = {};
  res.statusCode = 200;
  res.status = vi.fn((code: number) => { res.statusCode = code; return res; });
  res.json = vi.fn((body: any) => { res.body = body; return res; });
  return res;
}

function mockReq(overrides: Record<string, any> = {}) {
  return {
    method: 'POST',
    headers: {},
    ...overrides,
  } as any;
}

describe('requireTrustedOrigin middleware', () => {
  it('allows GET requests without origin', () => {
    const req = mockReq({ method: 'GET', headers: {} });
    const res = mockRes();
    const next = vi.fn();
    requireTrustedOrigin(req, res, next);
    expect(next).toHaveBeenCalledOnce();
    expect(res.status).not.toHaveBeenCalled();
  });

  it('blocks mutating request with missing origin and no sec-fetch-site', () => {
    const req = mockReq({ method: 'POST', headers: { host: 'localhost:3000' } });
    const res = mockRes();
    const next = vi.fn();
    requireTrustedOrigin(req, res, next);
    expect(next).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(403);
    expect(res.body?.error?.code).toBe('FORBIDDEN');
  });

  it('blocks mutating request with untrusted origin', () => {
    const req = mockReq({ method: 'DELETE', headers: { origin: 'https://evil.test', host: 'localhost:3000' } });
    const res = mockRes();
    const next = vi.fn();
    requireTrustedOrigin(req, res, next);
    expect(next).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(403);
  });

  it('allows mutating request when origin host matches host header (same-origin)', () => {
    const req = mockReq({ method: 'PATCH', headers: { origin: 'http://localhost:3000', host: 'localhost:3000' } });
    const res = mockRes();
    const next = vi.fn();
    requireTrustedOrigin(req, res, next);
    expect(next).toHaveBeenCalledOnce();
  });

  it('allows mutating request with same-origin sec-fetch-site', () => {
    const req = mockReq({ method: 'PUT', headers: { 'sec-fetch-site': 'same-origin' } });
    const res = mockRes();
    const next = vi.fn();
    requireTrustedOrigin(req, res, next);
    expect(next).toHaveBeenCalledOnce();
  });

  it('blocks cross-site sec-fetch-site', () => {
    const req = mockReq({ method: 'POST', headers: { 'sec-fetch-site': 'cross-site' } });
    const res = mockRes();
    const next = vi.fn();
    requireTrustedOrigin(req, res, next);
    expect(next).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(403);
  });
});
