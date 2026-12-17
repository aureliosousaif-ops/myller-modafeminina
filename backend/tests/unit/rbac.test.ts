import { describe, expect, it } from 'vitest';

// Matriz de permissões por role (igual ao implementado no require-permission.ts)
const permissionMatrix: Record<
  | 'dashboard:view'
  | 'orders:read:recent'
  | 'orders:read:awaiting-shipping'
  | 'shipping:quote'
  | 'auth:manage'
  | 'products:read'
  | 'products:create'
  | 'products:update'
  | 'products:delete'
  | 'products:toggle',
  ('ADMIN' | 'MANAGER' | 'OPERATOR')[]
> = {
  'dashboard:view': ['ADMIN', 'MANAGER', 'OPERATOR'],
  'orders:read:recent': ['ADMIN', 'MANAGER', 'OPERATOR'],
  'orders:read:awaiting-shipping': ['ADMIN', 'MANAGER'],
  'shipping:quote': ['ADMIN'],
  'auth:manage': ['ADMIN'],
  'products:read': ['ADMIN', 'MANAGER', 'OPERATOR'],
  'products:create': ['ADMIN', 'MANAGER'],
  'products:update': ['ADMIN', 'MANAGER'],
  'products:delete': ['ADMIN'],
  'products:toggle': ['ADMIN', 'MANAGER'],
};

function hasPermission(
  role: 'ADMIN' | 'MANAGER' | 'OPERATOR',
  key:
    | 'dashboard:view'
    | 'orders:read:recent'
    | 'orders:read:awaiting-shipping'
    | 'shipping:quote'
    | 'auth:manage'
    | 'products:read'
    | 'products:create'
    | 'products:update'
    | 'products:delete'
    | 'products:toggle',
): boolean {
  const allowedRoles = permissionMatrix[key];
  if (!allowedRoles || allowedRoles.length === 0) {
    return false;
  }
  return allowedRoles.includes(role);
}

describe('RBAC - Lógica da Matriz de Permissões', () => {
  describe('dashboard:view', () => {
    it('ADMIN tem permissão', () => { expect(hasPermission('ADMIN', 'dashboard:view')).toBe(true); });
    it('MANAGER tem permissão', () => { expect(hasPermission('MANAGER', 'dashboard:view')).toBe(true); });
    it('OPERATOR tem permissão', () => { expect(hasPermission('OPERATOR', 'dashboard:view')).toBe(true); });
  });

  describe('orders:read:recent', () => {
    it('ADMIN tem permissão', () => { expect(hasPermission('ADMIN', 'orders:read:recent')).toBe(true); });
    it('MANAGER tem permissão', () => { expect(hasPermission('MANAGER', 'orders:read:recent')).toBe(true); });
    it('OPERATOR tem permissão', () => { expect(hasPermission('OPERATOR', 'orders:read:recent')).toBe(true); });
  });

  describe('orders:read:awaiting-shipping', () => {
    it('ADMIN tem permissão', () => { expect(hasPermission('ADMIN', 'orders:read:awaiting-shipping')).toBe(true); });
    it('MANAGER tem permissão', () => { expect(hasPermission('MANAGER', 'orders:read:awaiting-shipping')).toBe(true); });
    it('OPERATOR NÃO tem permissão', () => { expect(hasPermission('OPERATOR', 'orders:read:awaiting-shipping')).toBe(false); });
  });

  describe('shipping:quote', () => {
    it('ADMIN tem permissão', () => { expect(hasPermission('ADMIN', 'shipping:quote')).toBe(true); });
    it('MANAGER NÃO tem permissão', () => { expect(hasPermission('MANAGER', 'shipping:quote')).toBe(false); });
    it('OPERATOR NÃO tem permissão', () => { expect(hasPermission('OPERATOR', 'shipping:quote')).toBe(false); });
  });

  describe('auth:manage', () => {
    it('APENAS ADMIN tem permissão', () => {
      expect(hasPermission('ADMIN', 'auth:manage')).toBe(true);
      expect(hasPermission('MANAGER', 'auth:manage')).toBe(false);
      expect(hasPermission('OPERATOR', 'auth:manage')).toBe(false);
    });
  });

  describe('products:read', () => {
    it('ADMIN/MANAGER/OPERATOR têm permissão', () => {
      expect(hasPermission('ADMIN', 'products:read')).toBe(true);
      expect(hasPermission('MANAGER', 'products:read')).toBe(true);
      expect(hasPermission('OPERATOR', 'products:read')).toBe(true);
    });
  });

  describe('products:create', () => {
    it('ADMIN e MANAGER têm permissão; OPERATOR não', () => {
      expect(hasPermission('ADMIN', 'products:create')).toBe(true);
      expect(hasPermission('MANAGER', 'products:create')).toBe(true);
      expect(hasPermission('OPERATOR', 'products:create')).toBe(false);
    });
  });

  describe('products:update', () => {
    it('ADMIN e MANAGER têm permissão; OPERATOR não', () => {
      expect(hasPermission('ADMIN', 'products:update')).toBe(true);
      expect(hasPermission('MANAGER', 'products:update')).toBe(true);
      expect(hasPermission('OPERATOR', 'products:update')).toBe(false);
    });
  });

  describe('products:delete', () => {
    it('somente ADMIN tem permissão', () => {
      expect(hasPermission('ADMIN', 'products:delete')).toBe(true);
      expect(hasPermission('MANAGER', 'products:delete')).toBe(false);
      expect(hasPermission('OPERATOR', 'products:delete')).toBe(false);
    });
  });

  describe('products:toggle', () => {
    it('ADMIN e MANAGER têm permissão; OPERATOR não', () => {
      expect(hasPermission('ADMIN', 'products:toggle')).toBe(true);
      expect(hasPermission('MANAGER', 'products:toggle')).toBe(true);
      expect(hasPermission('OPERATOR', 'products:toggle')).toBe(false);
    });
  });
});
