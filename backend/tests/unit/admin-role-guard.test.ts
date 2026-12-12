import { describe, expect, it, vi } from 'vitest';
import { requireAdminRoles } from '../../src/middlewares/require-admin-role.js';

function mockRes() {
  const res: any = {};
  res.status = vi.fn().mockReturnValue(res);
  res.json = vi.fn().mockReturnValue(res);
  return res;
}

describe('requireAdminRoles', () => {
  it('denies when admin role is not allowed', () => {
    const mw = requireAdminRoles('OWNER', 'ADMIN', 'MANAGER');
    const req: any = { admin: { id: '1', role: 'OPERATOR', email: 'o@x.com', name: 'Op' } };
    const res = mockRes();
    const next = vi.fn();
    mw(req, res, next);
    expect(res.status).toHaveBeenCalledWith(403);
    expect(next).not.toHaveBeenCalled();
  });

  it('allows OWNER/ADMIN/MANAGER', () => {
    for (const role of ['OWNER', 'ADMIN', 'MANAGER'] as const) {
      const mw = requireAdminRoles('OWNER', 'ADMIN', 'MANAGER');
      const req: any = { admin: { id: '1', role, email: 'a@x.com', name: 'A' } };
      const res = mockRes();
      const next = vi.fn();
      mw(req, res, next);
      expect(next).toHaveBeenCalled();
    }
  });
});
