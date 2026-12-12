import { describe, expect, it } from 'vitest';
import { hashPassword, isValidEmail, normalizeEmail, validatePasswordStrength, verifyPassword } from '../../src/shared/security/password.js';

describe('password/security utils', () => {
  it('normalizes email', () => {
    expect(normalizeEmail('  ADMIN@Myller.COM  ')).toBe('admin@myller.com');
  });

  it('validates email format', () => {
    expect(isValidEmail('admin@myller.com')).toBe(true);
    expect(isValidEmail('invalid')).toBe(false);
  });

  it('validates password strength', () => {
    expect(validatePasswordStrength('Short1!Aa')).toContain('12');
    // Missing symbol/number/upper etc should fail
    expect(validatePasswordStrength('somenteletrasminusculas')).toBeTruthy();
    // Meets policy: 12+ chars, upper, lower, number, symbol
    expect(validatePasswordStrength('Senha@123456')).toBeNull();
  });

  it('hashes and verifies password', () => {
    const hash = hashPassword('Senha@123456');
    expect(hash).toMatch(/^scrypt\$/);
    expect(hash).not.toContain('Senha@123456');
    expect(verifyPassword('Senha@123456', hash)).toBe(true);
    expect(verifyPassword('SenhaErrada@999', hash)).toBe(false);
  });
});

