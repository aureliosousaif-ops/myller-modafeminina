import { beforeEach, describe, expect, it, vi } from 'vitest';

process.env.NODE_ENV = 'test';

const { prismaMock, getPrismaMock } = vi.hoisted(() => {
  const prismaMock = {
    adminUser: { findFirst: vi.fn(), findUnique: vi.fn(), create: vi.fn() },
    $transaction: vi.fn(),
  };
  return { prismaMock, getPrismaMock: vi.fn(() => prismaMock) };
});

vi.mock('../../src/database/prisma.js', () => ({
  getPrisma: () => getPrismaMock(),
}));

import { bootstrapOwner } from '../../src/scripts/bootstrap-owner.js';

const base = {
  email: 'owner@myller.com',
  password: 'SenhaForte@1234',
  name: 'Owner Myller',
  targetEnv: 'preview' as const,
  databaseUrl: 'postgresql://user:secret@db.preview.example.com:5432/myller_preview?sslmode=require',
  skipContextChecks: true,
};

describe('bootstrap-owner', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    prismaMock.$transaction.mockImplementation(async (fn: any) => fn(prismaMock));
  });

  it('creates first OWNER when none exists', async () => {
    prismaMock.adminUser.findFirst.mockResolvedValue(null);
    prismaMock.adminUser.findUnique.mockResolvedValue(null);
    prismaMock.adminUser.create.mockResolvedValue({ id: 'owner-1', role: 'OWNER', createdAt: new Date('2026-01-01T00:00:00Z') });

    const res = await bootstrapOwner(base);

    expect(res.role).toBe('OWNER');
    expect(prismaMock.adminUser.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ email: 'owner@myller.com', role: 'OWNER', isActive: true, name: 'Owner Myller' }),
    }));
    const arg = prismaMock.adminUser.create.mock.calls[0]![0] as any;
    expect(arg.data.passwordHash).toMatch(/^scrypt\$/);
    expect(arg.data.passwordHash).not.toContain(base.password);
  });

  it('blocks when an active OWNER already exists', async () => {
    prismaMock.adminUser.findFirst.mockResolvedValue({ id: 'existing-owner' });
    await expect(bootstrapOwner(base)).rejects.toThrow('OWNER_ALREADY_EXISTS');
    expect(prismaMock.adminUser.create).not.toHaveBeenCalled();
  });

  it('blocks duplicate admin email', async () => {
    prismaMock.adminUser.findFirst.mockResolvedValue(null);
    prismaMock.adminUser.findUnique.mockResolvedValue({ id: 'existing-admin' });
    await expect(bootstrapOwner(base)).rejects.toThrow('EMAIL_ALREADY_EXISTS');
    expect(prismaMock.adminUser.create).not.toHaveBeenCalled();
  });

  it('rejects invalid email', async () => {
    await expect(bootstrapOwner({ ...base, email: 'invalido' })).rejects.toThrow(/E-mail inválido/);
  });

  it('rejects weak password', async () => {
    await expect(bootstrapOwner({ ...base, password: '123' })).rejects.toThrow();
    expect(prismaMock.$transaction).not.toHaveBeenCalled();
  });

  it('fails when DATABASE_URL is missing', async () => {
    await expect(bootstrapOwner({ ...base, databaseUrl: undefined as any })).rejects.toThrow(/DATABASE_URL/);
  });

  it('fails when target env is invalid', async () => {
    await expect(bootstrapOwner({ ...base, targetEnv: 'staging' as any })).rejects.toThrow(/BOOTSTRAP_TARGET_ENV/);
  });

  it('is safe on repeated execution (second run sees OWNER)', async () => {
    prismaMock.adminUser.findFirst.mockResolvedValue(null);
    prismaMock.adminUser.findUnique.mockResolvedValue(null);
    prismaMock.adminUser.create.mockResolvedValue({ id: 'owner-1', role: 'OWNER', createdAt: new Date() });
    await bootstrapOwner(base);

    prismaMock.adminUser.findFirst.mockResolvedValue({ id: 'owner-1' });
    await expect(bootstrapOwner(base)).rejects.toThrow('OWNER_ALREADY_EXISTS');
  });

  it('does not overwrite existing admin and surfaces transactional failure', async () => {
    prismaMock.adminUser.findFirst.mockResolvedValue(null);
    prismaMock.adminUser.findUnique.mockResolvedValue(null);
    prismaMock.$transaction.mockRejectedValueOnce(new Error('db failure'));
    await expect(bootstrapOwner(base)).rejects.toThrow('db failure');
  });

  it('requires explicit confirmation in guarded mode', async () => {
    const prev = { ...process.env };
    delete process.env.BOOTSTRAP_CONFIRM;
    delete process.env.CI;
    delete process.env.VERCEL;
    process.env.BOOTSTRAP_TARGET_ENV = 'preview';
    await expect(bootstrapOwner({ ...base, skipContextChecks: false })).rejects.toThrow(/Confirmação ausente/);
    process.env = prev;
  });

  it('blocks wrong target env confirmation', async () => {
    const prev = { ...process.env };
    delete process.env.CI;
    delete process.env.VERCEL;
    process.env.BOOTSTRAP_CONFIRM = 'CREATE_FIRST_OWNER';
    process.env.BOOTSTRAP_TARGET_ENV = 'production';
    await expect(bootstrapOwner({ ...base, targetEnv: 'preview', skipContextChecks: false })).rejects.toThrow(/BOOTSTRAP_TARGET_ENV/);
    process.env = prev;
  });

  it('blocks execution in CI', async () => {
    const prev = { ...process.env };
    process.env.CI = 'true';
    process.env.BOOTSTRAP_CONFIRM = 'CREATE_FIRST_OWNER';
    process.env.BOOTSTRAP_TARGET_ENV = 'preview';
    await expect(bootstrapOwner({ ...base, skipContextChecks: false })).rejects.toThrow(/CI/);
    process.env = prev;
  });
});
