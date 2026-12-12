import { Router } from 'express';
import { randomBytes, createHash } from 'node:crypto';
import { z } from 'zod';
import { getPrisma } from '../database/prisma.js';
import { loginRateLimit } from '../middlewares/rate-limit-login.js';
import { createRateLimit } from '../middlewares/rate-limit-public.js';
import { requireCustomer } from '../middlewares/require-customer.js';
import { hashPassword, isValidEmail, normalizeEmail, validatePasswordStrength, verifyPassword } from '../shared/security/password.js';
import { clearCustomerSessionCookie, createCustomerSessionToken, setCustomerSessionCookie } from '../shared/security/customer-session.js';
import { isTrustedOrigin } from '../shared/security/session.js';
import { env } from '../config/env.js';

export const customerAuthRouter = Router();
const registerLimiter = createRateLimit({ windowMs: 60_000, max: 10, keyPrefix: 'customer-register' });
const claimRequestLimiter = createRateLimit({ windowMs: 60_000, max: 5, keyPrefix: 'customer-claim-request' });
const claimConfirmLimiter = createRateLimit({ windowMs: 60_000, max: 10, keyPrefix: 'customer-claim-confirm' });

function ensureTrustedOrigin(req: any, res: any): boolean {
  if (isTrustedOrigin(req)) return true;
  res.status(403).json({ success: false, error: { code: 'FORBIDDEN', message: 'Invalid request origin.' } });
  return false;
}

const registerSchema = z.object({
  fullName: z.string().trim().min(2).max(120),
  email: z.string().trim().min(1).max(254),
  phone: z.string().trim().min(8).max(30),
  password: z.string().min(1).max(128),
  confirmPassword: z.string().min(1).max(128),
});

const loginSchema = z.object({
  email: z.string().trim().min(1).max(254),
  password: z.string().min(1).max(128),
});

const updateProfileSchema = z.object({
  fullName: z.string().trim().min(2).max(120),
  phone: z.string().trim().min(8).max(30),
});

const changePasswordSchema = z.object({
  currentPassword: z.string().min(1).max(128),
  newPassword: z.string().min(1).max(128),
  confirmNewPassword: z.string().min(1).max(128),
});

const claimRequestSchema = z.object({
  email: z.string().trim().min(1).max(254),
});

const claimConfirmSchema = z.object({
  email: z.string().trim().min(1).max(254),
  token: z.string().trim().min(16).max(256),
  password: z.string().min(1).max(128),
  confirmPassword: z.string().min(1).max(128),
});

const DUMMY_PASSWORD_HASH = `scrypt$${'0'.repeat(32)}$${'0'.repeat(128)}`;

function publicCustomer(c: { id: string; fullName: string; email: string | null; phone: string | null }) {
  return { id: c.id, fullName: c.fullName, email: c.email, phone: c.phone, role: 'CLIENTE' as const };
}

function hashClaimToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

customerAuthRouter.post('/auth/register', registerLimiter, async (req, res, next) => {
  try {
    if (!ensureTrustedOrigin(req, res)) return;
    const parsed = registerSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ success: false, error: { code: 'INVALID_INPUT', message: 'Dados de cadastro inválidos.' } });
      return;
    }
    const { fullName, phone, password, confirmPassword } = parsed.data;
    const email = normalizeEmail(parsed.data.email);
    if (!isValidEmail(email)) {
      res.status(400).json({ success: false, error: { code: 'INVALID_EMAIL', message: 'Informe um e-mail válido.' } });
      return;
    }
    if (password !== confirmPassword) {
      res.status(400).json({ success: false, error: { code: 'PASSWORD_MISMATCH', message: 'A confirmação de senha não confere.' } });
      return;
    }
    const strengthError = validatePasswordStrength(password);
    if (strengthError) {
      res.status(400).json({ success: false, error: { code: 'WEAK_PASSWORD', message: strengthError } });
      return;
    }

    const prisma = getPrisma();
    const existing = await prisma.customer.findUnique({ where: { email }, select: { id: true, passwordHash: true } });
    if (existing) {
      // Generic response to avoid account enumeration. Legacy accounts without password are handled by claim flow.
      res.status(409).json({ success: false, error: { code: 'EMAIL_ALREADY_IN_USE', message: 'Não foi possível concluir o cadastro com este e-mail.' } });
      return;
    }

    const passwordHash = hashPassword(password);
    const customer = await prisma.customer.create({
      data: { fullName, email, phone, passwordHash, isActive: true, sessionVersion: 0 },
      select: { id: true, fullName: true, email: true, phone: true, sessionVersion: true },
    });

    const token = await createCustomerSessionToken({ sub: customer.id, email: customer.email!, name: customer.fullName, sv: customer.sessionVersion ?? 0 });
    setCustomerSessionCookie(res, token);

    res.status(201).json({ success: true, data: { customer: publicCustomer(customer) } });
  } catch (err) {
    const message = err instanceof Error ? err.message : '';
    if (message.includes('DATABASE_URL') || message.includes('ADMIN_SESSION_SECRET')) {
      res.status(503).json({ success: false, error: { code: 'SERVICE_UNAVAILABLE', message: 'Cadastro indisponível no momento.' } });
      return;
    }
    if ((err as any)?.code === 'P2002') {
      res.status(409).json({ success: false, error: { code: 'EMAIL_ALREADY_IN_USE', message: 'Não foi possível concluir o cadastro com este e-mail.' } });
      return;
    }
    next(err);
  }
});

customerAuthRouter.post('/auth/login', loginRateLimit, async (req, res, next) => {
  try {
    if (!ensureTrustedOrigin(req, res)) return;
    const parsed = loginSchema.safeParse(req.body);
    const invalid = () => res.status(401).json({ success: false, error: { code: 'INVALID_CREDENTIALS', message: 'E-mail ou senha inválidos.' } });
    if (!parsed.success) { invalid(); return; }
    const email = normalizeEmail(parsed.data.email);
    const password = parsed.data.password;

    const prisma = getPrisma();
    const customer = await prisma.customer.findUnique({
      where: { email },
      select: { id: true, fullName: true, email: true, phone: true, isActive: true, passwordHash: true, sessionVersion: true },
    });

    // Always verify against a hash to reduce timing differences.
    const passwordHash = customer?.passwordHash ?? DUMMY_PASSWORD_HASH;
    const passwordOk = verifyPassword(password, passwordHash);
    if (!customer || !customer.isActive || !customer.passwordHash || !passwordOk) {
      invalid();
      return;
    }

    const token = await createCustomerSessionToken({ sub: customer.id, email: customer.email!, name: customer.fullName, sv: customer.sessionVersion ?? 0 });
    setCustomerSessionCookie(res, token);
    prisma.customer.update({ where: { id: customer.id }, data: { lastLoginAt: new Date() } }).catch(() => undefined);

    res.status(200).json({ success: true, data: { customer: publicCustomer(customer) } });
  } catch (err) {
    const message = err instanceof Error ? err.message : '';
    if (message.includes('DATABASE_URL') || message.includes('ADMIN_SESSION_SECRET')) {
      res.status(503).json({ success: false, error: { code: 'SERVICE_UNAVAILABLE', message: 'Login indisponível no momento.' } });
      return;
    }
    next(err);
  }
});

customerAuthRouter.post('/auth/logout', async (req, res) => {
  if (!ensureTrustedOrigin(req, res)) return;
  clearCustomerSessionCookie(res);
  res.status(200).json({ success: true, data: { loggedOut: true } });
});

customerAuthRouter.get('/auth/me', requireCustomer, async (req, res) => {
  res.status(200).json({ success: true, data: { customer: { ...req.customer, role: 'CLIENTE' as const } } });
});

customerAuthRouter.patch('/profile', requireCustomer, async (req, res, next) => {
  try {
    if (!ensureTrustedOrigin(req, res)) return;
    const parsed = updateProfileSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ success: false, error: { code: 'INVALID_INPUT', message: 'Dados inválidos.' } });
      return;
    }
    const prisma = getPrisma();
    const updated = await prisma.customer.update({
      where: { id: req.customer!.id },
      data: { fullName: parsed.data.fullName, phone: parsed.data.phone },
      select: { id: true, fullName: true, email: true, phone: true },
    });
    res.status(200).json({ success: true, data: { customer: publicCustomer(updated) } });
  } catch (err) { next(err); }
});

customerAuthRouter.post('/profile/change-password', requireCustomer, async (req, res, next) => {
  try {
    if (!ensureTrustedOrigin(req, res)) return;
    const parsed = changePasswordSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ success: false, error: { code: 'INVALID_INPUT', message: 'Dados inválidos.' } });
      return;
    }
    const { currentPassword, newPassword, confirmNewPassword } = parsed.data;
    if (newPassword !== confirmNewPassword) {
      res.status(400).json({ success: false, error: { code: 'PASSWORD_MISMATCH', message: 'A confirmação de senha não confere.' } });
      return;
    }
    const strengthError = validatePasswordStrength(newPassword);
    if (strengthError) {
      res.status(400).json({ success: false, error: { code: 'WEAK_PASSWORD', message: strengthError } });
      return;
    }
    const prisma = getPrisma();
    const customer = await prisma.customer.findUnique({ where: { id: req.customer!.id }, select: { id: true, passwordHash: true, sessionVersion: true, email: true, fullName: true } });
    if (!customer?.passwordHash || !verifyPassword(currentPassword, customer.passwordHash)) {
      res.status(401).json({ success: false, error: { code: 'INVALID_CREDENTIALS', message: 'Senha atual inválida.' } });
      return;
    }
    const updated = await prisma.customer.update({
      where: { id: customer.id },
      data: { passwordHash: hashPassword(newPassword), sessionVersion: { increment: 1 } },
      select: { id: true, email: true, fullName: true, sessionVersion: true },
    });
    // Rotate current session; old sessions become invalid due to sessionVersion increment.
    const token = await createCustomerSessionToken({ sub: updated.id, email: updated.email!, name: updated.fullName, sv: updated.sessionVersion ?? 0 });
    setCustomerSessionCookie(res, token);
    res.status(200).json({ success: true, data: { changed: true } });
  } catch (err) { next(err); }
});

// A4: Legacy account claim (no email sending). Always generic response.
customerAuthRouter.post('/auth/claim/request', claimRequestLimiter, async (req, res, next) => {
  try {
    if (!ensureTrustedOrigin(req, res)) return;
    const parsed = claimRequestSchema.safeParse(req.body);
    // Generic response regardless of existence to prevent account enumeration.
    const generic = () => res.status(200).json({ success: true, data: { requested: true, message: 'Se a conta existir e puder ser ativada, as instruções serão processadas.' } });
    if (!parsed.success) { generic(); return; }
    const email = normalizeEmail(parsed.data.email);
    if (!isValidEmail(email)) { generic(); return; }

    const prisma = getPrisma();
    const customer = await prisma.customer.findUnique({ where: { email }, select: { id: true, email: true, passwordHash: true, isActive: true } });
    if (!customer || !customer.isActive || customer.passwordHash) { generic(); return; }

    // Invalidate previous unused tokens for this customer.
    await prisma.accountClaimToken.updateMany({ where: { customerId: customer.id, usedAt: null }, data: { usedAt: new Date() } });
    const rawToken = randomBytes(32).toString('hex');
    const tokenHash = hashClaimToken(rawToken);
    const expiresAt = new Date(Date.now() + 30 * 60 * 1000); // 30 min
    await prisma.accountClaimToken.create({ data: { customerId: customer.id, tokenHash, expiresAt } });

    // No real email sending in this stage. Token is NEVER logged.
    // For local automated tests only (NODE_ENV=test), expose token to allow flow verification.
    if (env.isTest) {
      res.status(200).json({ success: true, data: { requested: true, debugClaimToken: rawToken } });
      return;
    }
    generic();
  } catch (err) {
    const message = err instanceof Error ? err.message : '';
    if (message.includes('DATABASE_URL') || message.includes('ADMIN_SESSION_SECRET')) {
      res.status(503).json({ success: false, error: { code: 'SERVICE_UNAVAILABLE', message: 'Serviço temporariamente indisponível.' } });
      return;
    }
    next(err);
  }
});

customerAuthRouter.post('/auth/claim/confirm', claimConfirmLimiter, async (req, res, next) => {
  try {
    if (!ensureTrustedOrigin(req, res)) return;
    const parsed = claimConfirmSchema.safeParse(req.body);
    const invalid = () => res.status(400).json({ success: false, error: { code: 'INVALID_CLAIM', message: 'Não foi possível ativar a conta com os dados informados.' } });
    if (!parsed.success) { invalid(); return; }
    const email = normalizeEmail(parsed.data.email);
    if (!isValidEmail(email)) { invalid(); return; }
    const { token, password, confirmPassword } = parsed.data;
    if (password !== confirmPassword) {
      res.status(400).json({ success: false, error: { code: 'PASSWORD_MISMATCH', message: 'A confirmação de senha não confere.' } });
      return;
    }
    const strengthError = validatePasswordStrength(password);
    if (strengthError) { res.status(400).json({ success: false, error: { code: 'WEAK_PASSWORD', message: strengthError } }); return; }

    const prisma = getPrisma();
    const tokenHash = hashClaimToken(token);
    const now = new Date();
    const claim = await prisma.accountClaimToken.findUnique({
      where: { tokenHash },
      select: { id: true, customerId: true, expiresAt: true, usedAt: true, customer: { select: { id: true, email: true, fullName: true, passwordHash: true, isActive: true, sessionVersion: true } } },
    });
    if (!claim || claim.usedAt || claim.expiresAt < now) { invalid(); return; }
    if (!claim.customer.isActive || claim.customer.passwordHash) { invalid(); return; }
    if (normalizeEmail(claim.customer.email || '') !== email) { invalid(); return; }

    const updated = await prisma.$transaction(async (tx) => {
      const consumed = await tx.accountClaimToken.updateMany({ where: { id: claim.id, usedAt: null }, data: { usedAt: now } });
      if (consumed.count !== 1) throw Object.assign(new Error('INVALID_CLAIM'), { code: 'INVALID_CLAIM' });
      return tx.customer.update({
        where: { id: claim.customerId },
        data: { passwordHash: hashPassword(password), sessionVersion: { increment: 1 } },
        select: { id: true, fullName: true, email: true, phone: true, sessionVersion: true },
      });
    });

    const sessionToken = await createCustomerSessionToken({ sub: updated.id, email: updated.email!, name: updated.fullName, sv: updated.sessionVersion ?? 0 });
    setCustomerSessionCookie(res, sessionToken);
    res.status(200).json({ success: true, data: { customer: publicCustomer(updated), claimed: true } });
  } catch (err: any) {
    if (err?.code === 'INVALID_CLAIM') {
      res.status(400).json({ success: false, error: { code: 'INVALID_CLAIM', message: 'Não foi possível ativar a conta com os dados informados.' } });
      return;
    }
    const message = err instanceof Error ? err.message : '';
    if (message.includes('DATABASE_URL') || message.includes('ADMIN_SESSION_SECRET')) {
      res.status(503).json({ success: false, error: { code: 'SERVICE_UNAVAILABLE', message: 'Serviço temporariamente indisponível.' } });
      return;
    }
    next(err);
  }
});

const addressSchema = z.object({
  label: z.string().trim().max(40).optional().or(z.literal('')),
  recipientName: z.string().trim().max(120).optional().or(z.literal('')),
  phone: z.string().trim().max(30).optional().or(z.literal('')),
  cep: z.string().trim().min(8).max(12),
  street: z.string().trim().min(2).max(120),
  number: z.string().trim().min(1).max(20),
  complement: z.string().trim().max(80).optional().or(z.literal('')),
  district: z.string().trim().min(2).max(80),
  city: z.string().trim().min(2).max(80),
  state: z.string().trim().min(2).max(2),
  isDefault: z.boolean().optional(),
});

const passwordResetRequestSchema = z.object({ email: z.string().trim().email().max(160) });
const passwordResetConfirmSchema = z.object({
  email: z.string().trim().email().max(160),
  token: z.string().min(16).max(256),
  password: z.string().min(8).max(128),
  confirmPassword: z.string().min(8).max(128),
});

function hashToken(raw: string) { return createHash('sha256').update(raw).digest('hex'); }
function looksLikePasswordHash(value: string | null | undefined) { return typeof value === 'string' && /^scrypt\$/.test(value); }
function getClientIp(req: any): string {
  const xf = req.headers['x-forwarded-for'];
  if (typeof xf === 'string' && xf.trim()) return xf.split(',')[0]!.trim();
  return req.ip || req.socket?.remoteAddress || 'unknown';
}

const passwordResetRequestLimiter = createRateLimit({ windowMs: 60_000, max: 5, keyPrefix: 'customer-password-reset-request' });
const passwordResetConfirmLimiter = createRateLimit({ windowMs: 60_000, max: 10, keyPrefix: 'customer-password-reset-confirm' });

customerAuthRouter.post('/auth/password-reset/request', passwordResetRequestLimiter, async (req, res, next) => {
  try {
    if (!ensureTrustedOrigin(req, res)) return;
    const parsed = passwordResetRequestSchema.safeParse(req.body);
    // Generic response to avoid account enumeration.
    const generic = { success: true, data: { message: 'Se a conta existir, enviaremos instruções para redefinição de senha.' } };
    if (!parsed.success) { res.status(200).json(generic); return; }
    const email = normalizeEmail(parsed.data.email);
    const prisma = getPrisma();
    const customer = await prisma.customer.findUnique({ where: { email }, select: { id: true, isActive: true, passwordHash: true } });
    if (!customer || !customer.isActive || !looksLikePasswordHash(customer.passwordHash)) { res.status(200).json(generic); return; }

    const rawToken = randomBytes(32).toString('base64url');
    const tokenHash = hashToken(rawToken);
    const expiresAt = new Date(Date.now() + 30 * 60 * 1000);
    await prisma.$transaction(async (tx) => {
      await tx.passwordResetToken.updateMany({ where: { customerId: customer.id, usedAt: null, expiresAt: { gt: new Date() } }, data: { usedAt: new Date() } });
      await tx.passwordResetToken.create({ data: { customerId: customer.id, tokenHash, expiresAt } });
    });

    // No real e-mail provider configured in this codebase stage. Do not claim delivery.
    // For automated local tests only, expose debug token when NODE_ENV=test.
    const payload: any = { ...generic };
    if (process.env.NODE_ENV === 'test') payload.data.debugResetToken = rawToken;
    res.status(200).json(payload);
  } catch (err) { next(err); }
});

customerAuthRouter.post('/auth/password-reset/confirm', passwordResetConfirmLimiter, async (req, res, next) => {
  try {
    if (!ensureTrustedOrigin(req, res)) return;
    const parsed = passwordResetConfirmSchema.safeParse(req.body);
    if (!parsed.success) { res.status(400).json({ success: false, error: { code: 'INVALID_INPUT', message: 'Dados inválidos.' } }); return; }
    const { password, confirmPassword } = parsed.data;
    if (password !== confirmPassword) { res.status(400).json({ success: false, error: { code: 'INVALID_INPUT', message: 'A confirmação de senha não confere.' } }); return; }
    const passwordIssue = validatePasswordStrength(password);
    if (passwordIssue) { res.status(400).json({ success: false, error: { code: 'INVALID_INPUT', message: passwordIssue } }); return; }

    const email = normalizeEmail(parsed.data.email);
    const tokenHash = hashToken(parsed.data.token);
    const prisma = getPrisma();
    const now = new Date();
    const customer = await prisma.customer.findUnique({ where: { email }, select: { id: true, isActive: true } });
    // generic-ish invalid response (do not reveal whether email exists)
    const invalid = () => res.status(400).json({ success: false, error: { code: 'INVALID_TOKEN', message: 'Token inválido, expirado ou já utilizado.' } });
    if (!customer || !customer.isActive) { invalid(); return; }

    const token = await prisma.passwordResetToken.findUnique({ where: { tokenHash }, select: { id: true, customerId: true, expiresAt: true, usedAt: true } });
    if (!token || token.customerId !== customer.id || token.usedAt || token.expiresAt <= now) { invalid(); return; }

    const passwordHash = hashPassword(password);
    await prisma.$transaction(async (tx) => {
      const claimed = await tx.passwordResetToken.updateMany({ where: { id: token.id, usedAt: null, expiresAt: { gt: now } }, data: { usedAt: now } });
      if (claimed.count !== 1) throw new Error('INVALID_TOKEN');
      await tx.customer.update({ where: { id: customer.id }, data: { passwordHash, sessionVersion: { increment: 1 } } });
      await tx.passwordResetToken.updateMany({ where: { customerId: customer.id, usedAt: null, id: { not: token.id } }, data: { usedAt: now } });
    });
    clearCustomerSessionCookie(res);
    res.status(200).json({ success: true, data: { message: 'Senha redefinida com sucesso. Faça login novamente.' } });
  } catch (err) {
    if (err instanceof Error && err.message === 'INVALID_TOKEN') { res.status(400).json({ success: false, error: { code: 'INVALID_TOKEN', message: 'Token inválido, expirado ou já utilizado.' } }); return; }
    next(err);
  }
});

customerAuthRouter.get('/orders', requireCustomer, async (req, res, next) => {
  try {
    const prisma = getPrisma();
    const orders = await prisma.order.findMany({
      where: { customerId: req.customer!.id },
      orderBy: { createdAt: 'desc' },
      take: 50,
      select: { id: true, code: true, status: true, paymentStatus: true, totalCents: true, subtotalCents: true, shippingCents: true, currency: true, createdAt: true, _count: { select: { items: true } } },
    });
    res.status(200).json({
      success: true,
      data: { items: orders.map((o) => ({ ...o, itemsCount: o._count.items, _count: undefined })) },
    });
  } catch (err) { next(err); }
});

customerAuthRouter.get('/orders/:id', requireCustomer, async (req, res, next) => {
  try {
    const id = String(req.params.id);
    const prisma = getPrisma();
    const order = await prisma.order.findFirst({
      where: { id, customerId: req.customer!.id },
      select: {
        id: true, code: true, status: true, paymentStatus: true, totalCents: true, subtotalCents: true, shippingCents: true, discountCents: true, currency: true, createdAt: true, paymentMethod: true,
        shippingRecipientName: true, shippingPhone: true, shippingCep: true, shippingStreet: true, shippingNumber: true, shippingComplement: true, shippingDistrict: true, shippingCity: true, shippingState: true,
        items: { select: { id: true, productNameSnapshot: true, sizeSnapshot: true, quantity: true, unitPriceCents: true, lineTotalCents: true } },
      },
    });
    if (!order) { res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Pedido não encontrado.' } }); return; }
    res.status(200).json({ success: true, data: { order } });
  } catch (err) { next(err); }
});

customerAuthRouter.get('/addresses', requireCustomer, async (req, res, next) => {
  try {
    const prisma = getPrisma();
    const items = await prisma.address.findMany({ where: { customerId: req.customer!.id }, orderBy: [{ isDefault: 'desc' }, { createdAt: 'desc' }] });
    res.status(200).json({ success: true, data: { items } });
  } catch (err) { next(err); }
});

customerAuthRouter.post('/addresses', requireCustomer, async (req, res, next) => {
  try {
    if (!ensureTrustedOrigin(req, res)) return;
    const parsed = addressSchema.safeParse(req.body);
    if (!parsed.success) { res.status(400).json({ success: false, error: { code: 'INVALID_INPUT', message: 'Dados de endereço inválidos.' } }); return; }
    const prisma = getPrisma();
    const data = parsed.data;
    const created = await prisma.$transaction(async (tx) => {
      if (data.isDefault) await tx.address.updateMany({ where: { customerId: req.customer!.id, isDefault: true }, data: { isDefault: false } });
      return tx.address.create({ data: { customerId: req.customer!.id, label: data.label || null, recipientName: data.recipientName || null, phone: data.phone || null, cep: data.cep, street: data.street, number: data.number, complement: data.complement || null, district: data.district, city: data.city, state: data.state.toUpperCase(), country: 'BR', isDefault: !!data.isDefault } });
    });
    res.status(201).json({ success: true, data: { address: created } });
  } catch (err) { next(err); }
});

customerAuthRouter.put('/addresses/:id', requireCustomer, async (req, res, next) => {
  try {
    if (!ensureTrustedOrigin(req, res)) return;
    const parsed = addressSchema.safeParse(req.body);
    if (!parsed.success) { res.status(400).json({ success: false, error: { code: 'INVALID_INPUT', message: 'Dados de endereço inválidos.' } }); return; }
    const id = String(req.params.id);
    const prisma = getPrisma();
    const existing = await prisma.address.findFirst({ where: { id, customerId: req.customer!.id }, select: { id: true } });
    if (!existing) { res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Endereço não encontrado.' } }); return; }
    const data = parsed.data;
    const updated = await prisma.$transaction(async (tx) => {
      if (data.isDefault) await tx.address.updateMany({ where: { customerId: req.customer!.id, isDefault: true, NOT: { id } }, data: { isDefault: false } });
      return tx.address.update({ where: { id }, data: { label: data.label || null, recipientName: data.recipientName || null, phone: data.phone || null, cep: data.cep, street: data.street, number: data.number, complement: data.complement || null, district: data.district, city: data.city, state: data.state.toUpperCase(), isDefault: !!data.isDefault } });
    });
    res.status(200).json({ success: true, data: { address: updated } });
  } catch (err) { next(err); }
});

customerAuthRouter.delete('/addresses/:id', requireCustomer, async (req, res, next) => {
  try {
    if (!ensureTrustedOrigin(req, res)) return;
    const id = String(req.params.id);
    const prisma = getPrisma();
    const existing = await prisma.address.findFirst({ where: { id, customerId: req.customer!.id }, select: { id: true } });
    if (!existing) { res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Endereço não encontrado.' } }); return; }
    await prisma.address.delete({ where: { id } });
    res.status(200).json({ success: true, data: { deleted: true } });
  } catch (err) { next(err); }
});
