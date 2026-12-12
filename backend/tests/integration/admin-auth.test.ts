import { beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';

process.env.NODE_ENV = 'test';
process.env.ADMIN_SESSION_SECRET = 'test_admin_session_secret_1234567890_long';

const { prismaMock } = vi.hoisted(() => ({
  prismaMock: {
    adminUser: { findUnique: vi.fn(), update: vi.fn() },
    product: { count: vi.fn() },
    order: { count: vi.fn(), aggregate: vi.fn(), findMany: vi.fn() },
  },
}));

vi.mock('../../src/database/prisma.js', () => ({
  getPrisma: () => prismaMock,
  prisma: prismaMock,
}));

import { hashPassword } from '../../src/shared/security/password.js';
import { app } from '../../src/app.mjs';
import { _resetLoginRateLimitForTests } from '../../src/middlewares/rate-limit-login.js';

const mockAdmin = {
  id: '11111111-1111-1111-1111-111111111111',
  name: 'Admin Teste',
  email: 'admin@myller.com',
  role: 'ADMIN' as const,
  isActive: true,
  passwordHash: '',
};

function loginBody(overrides: Record<string, unknown> = {}) {
  return { email: 'admin@myller.com', password: 'Senha12345678', ...overrides };
}

function cookieHeader(res: request.Response): string {
  const set = (res.headers['set-cookie'] ?? []) as string[];
  return set.map((c) => c.split(';')[0]).join('; ');
}

describe('Admin auth', () => {
  beforeEach(() => {
    _resetLoginRateLimitForTests();
    vi.clearAllMocks();
    mockAdmin.passwordHash = hashPassword('Senha12345678');
    prismaMock.adminUser.findUnique.mockResolvedValue({ ...mockAdmin });
    prismaMock.adminUser.update.mockResolvedValue({ ...mockAdmin, lastLoginAt: new Date() });
  });

  it('logs in with valid credentials and sets HttpOnly session cookie', async () => {
    const res = await request(app)
      .post('/api/v1/admin/auth/login')
      .set('Origin', 'http://localhost:4173')
      .send(loginBody());

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.data.admin.email).toBe('admin@myller.com');
    expect(res.body.data.admin).not.toHaveProperty('passwordHash');
    const cookieStr = ((res.headers['set-cookie'] ?? []) as string[]).join(';');
    expect(cookieStr).toContain('myller_admin_session=');
    expect(cookieStr.toLowerCase()).toContain('httponly');
    expect(cookieStr).toContain('Path=/');
    expect(cookieStr).toContain('SameSite=Lax');
  });

  it('normalizes email before lookup', async () => {
    const res = await request(app)
      .post('/api/v1/admin/auth/login')
      .set('Origin', 'http://localhost:4173')
      .send(loginBody({ email: '  ADMIN@MYLLER.COM  ' }));

    expect(res.status).toBe(200);
    expect(prismaMock.adminUser.findUnique).toHaveBeenCalledWith(expect.objectContaining({ where: { email: 'admin@myller.com' } }));
  });

  it('returns generic 401 for invalid password', async () => {
    const res = await request(app)
      .post('/api/v1/admin/auth/login')
      .set('Origin', 'http://localhost:4173')
      .send(loginBody({ password: 'Errada12345678' }));

    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('INVALID_CREDENTIALS');
    expect(res.body.error.message).toBe('Invalid email or password.');
  });

  it('returns generic 401 for unknown email', async () => {
    prismaMock.adminUser.findUnique.mockResolvedValue(null);
    const res = await request(app)
      .post('/api/v1/admin/auth/login')
      .set('Origin', 'http://localhost:4173')
      .send(loginBody({ email: 'naoexiste@myller.com' }));

    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('INVALID_CREDENTIALS');
  });

  it('returns generic 401 for inactive admin', async () => {
    prismaMock.adminUser.findUnique.mockResolvedValue({ ...mockAdmin, isActive: false });
    const res = await request(app)
      .post('/api/v1/admin/auth/login')
      .set('Origin', 'http://localhost:4173')
      .send(loginBody());

    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('INVALID_CREDENTIALS');
  });

  it('rejects login without trusted origin', async () => {
    const res = await request(app)
      .post('/api/v1/admin/auth/login')
      .set('Origin', 'https://evil.example.com')
      .send(loginBody());

    expect(res.status).toBe(403);
  });

  it('rejects login when Origin is missing (no CSRF fallback)', async () => {
    const res = await request(app)
      .post('/api/v1/admin/auth/login')
      .send(loginBody());

    expect(res.status).toBe(403);
  });

  it('rejects login with cross-site Sec-Fetch-Site', async () => {
    const res = await request(app)
      .post('/api/v1/admin/auth/login')
      .set('Origin', 'http://localhost:4173')
      .set('Sec-Fetch-Site', 'cross-site')
      .send(loginBody());

    expect(res.status).toBe(403);
  });

  it('rate limits repeated login attempts', async () => {
    let lastStatus = 0;
    for (let i = 0; i < 11; i++) {
      const res = await request(app)
        .post('/api/v1/admin/auth/login')
        .set('Origin', 'http://localhost:4173')
        .send(loginBody({ password: 'Errada12345678' }));
      lastStatus = res.status;
    }
    expect(lastStatus).toBe(429);
  });

  it('returns current admin on /me with valid session cookie', async () => {
    const login = await request(app)
      .post('/api/v1/admin/auth/login')
      .set('Origin', 'http://localhost:4173')
      .send(loginBody());
    const cookie = cookieHeader(login);

    prismaMock.adminUser.findUnique.mockResolvedValue({ id: mockAdmin.id, name: mockAdmin.name, email: mockAdmin.email, role: mockAdmin.role, isActive: true });

    const res = await request(app).get('/api/v1/admin/auth/me').set('Cookie', cookie);
    expect(res.status).toBe(200);
    expect(res.body.data.admin.email).toBe('admin@myller.com');
    expect(res.body.data.admin.role).toBe('ADMIN');
  });

  it('returns 401 on /me without session', async () => {
    const res = await request(app).get('/api/v1/admin/auth/me');
    expect(res.status).toBe(401);
  });

  it('returns 401 on /me for invalid session', async () => {
    const res = await request(app).get('/api/v1/admin/auth/me').set('Cookie', 'myller_admin_session=invalid');
    expect(res.status).toBe(401);
  });

  it('returns 403 on /me when admin is disabled', async () => {
    const login = await request(app)
      .post('/api/v1/admin/auth/login')
      .set('Origin', 'http://localhost:4173')
      .send(loginBody());
    const cookie = cookieHeader(login);

    prismaMock.adminUser.findUnique.mockResolvedValue({ id: mockAdmin.id, name: mockAdmin.name, email: mockAdmin.email, role: mockAdmin.role, isActive: false });
    const res = await request(app).get('/api/v1/admin/auth/me').set('Cookie', cookie);
    expect(res.status).toBe(403);
  });

  it('clears cookie on logout', async () => {
    const res = await request(app)
      .post('/api/v1/admin/auth/logout')
      .set('Origin', 'http://localhost:4173');
    expect(res.status).toBe(200);
    const cookieStr = ((res.headers['set-cookie'] ?? []) as string[]).join(';');
    expect(cookieStr).toContain('myller_admin_session=');
    expect(cookieStr).toContain('Max-Age=0');
  });

  it('rejects old admin session when sessionVersion changed (A5)', async () => {
    const login = await request(app)
      .post('/api/v1/admin/auth/login')
      .set('Origin', 'http://localhost:4173')
      .send(loginBody());
    const cookie = cookieHeader(login);

    prismaMock.adminUser.findUnique.mockResolvedValue({
      id: mockAdmin.id, name: mockAdmin.name, email: mockAdmin.email, role: mockAdmin.role, isActive: true, sessionVersion: 1,
    });
    const res = await request(app).get('/api/v1/admin/auth/me').set('Cookie', cookie);
    expect(res.status).toBe(401);
  });
});


