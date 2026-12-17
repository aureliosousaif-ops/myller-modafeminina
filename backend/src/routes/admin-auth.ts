import { Router } from "express";
import { z } from "zod";
import { getPrisma } from "../database/prisma.js";
import { loginRateLimit } from "../middlewares/rate-limit-login.js";
import { requireAdmin } from "../middlewares/require-admin.js";
import { normalizeEmail, verifyPassword } from "../shared/security/password.js";
import {
  clearAdminSessionCookie,
  createAdminSessionToken,
  isTrustedOrigin,
  setAdminSessionCookie,
} from "../shared/security/session.js";
import { getAdminSessionSecret } from "../config/env.js";
import { requirePermission } from "../middlewares/require-permission.js";

const DUMMY_PASSWORD_HASH = `scrypt$${"0".repeat(32)}$${"0".repeat(128)}`;

function ensureTrustedOrigin(req: any, res: any): boolean {
  if (isTrustedOrigin(req)) return true;
  res.status(403).json({
    success: false,
    error: { code: "FORBIDDEN", message: "Invalid request origin." },
  });
  return false;
}

const loginSchema = z.object({
  email: z.string().trim().min(1).max(254),
  password: z.string().min(1).max(128),
});

export const adminAuthRouter = Router();

// Login: aberto (com rate limit), não requer role admin específica.
// O require-admin fará a verificação após o login bem-sucedido.
adminAuthRouter.post("/auth/login", loginRateLimit, async (req, res, next) => {
  try {
    if (!ensureTrustedOrigin(req, res)) return;
    // Ensure secret is configured (does not expose value).
    getAdminSessionSecret();

    const parsed = loginSchema.safeParse(req.body);
    // Generic response for invalid credentials to avoid user enumeration.
    const invalid = () =>
      res.status(401).json({
        success: false,
        error: {
          code: "INVALID_CREDENTIALS",
          message: "Invalid email or password.",
        },
      });

    if (!parsed.success) {
      invalid();
      return;
    }

    const email = normalizeEmail(parsed.data.email);
    const password = parsed.data.password;

    const prisma = getPrisma();
    const admin = await prisma.adminUser.findUnique({
      where: { email },
      select: {
        id: true,
        name: true,
        email: true,
        role: true,
        isActive: true,
        passwordHash: true,
      },
    });

    // Always perform password verification work to reduce timing differences.
    const passwordHash = admin?.passwordHash ?? DUMMY_PASSWORD_HASH;
    const passwordOk = verifyPassword(password, passwordHash);

    if (!admin || !admin.isActive || !passwordOk) {
      invalid();
      return;
    }

    const token = await createAdminSessionToken({
      sub: admin.id,
      email: admin.email,
      role: admin.role,
      name: admin.name,
    });
    setAdminSessionCookie(res, token);

    // Best-effort update of last login (do not fail login if this fails after auth).
    prisma.adminUser
      .update({ where: { id: admin.id }, data: { lastLoginAt: new Date() } })
      .catch(() => undefined);

    res.status(200).json({
      success: true,
      data: {
        admin: {
          id: admin.id,
          name: admin.name,
          email: admin.email,
          role: admin.role,
        },
      },
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : "";
    if (
      message.includes("DATABASE_URL") ||
      message.includes("ADMIN_SESSION_SECRET")
    ) {
      res.status(503).json({
        success: false,
        error: {
          code: "SERVICE_UNAVAILABLE",
          message: "Admin authentication is temporarily unavailable.",
        },
      });
      return;
    }
    next(err);
  }
});

adminAuthRouter.post("/auth/logout", async (req, res) => {
  if (!ensureTrustedOrigin(req, res)) return;
  clearAdminSessionCookie(res);
  res.status(200).json({ success: true, data: { loggedOut: true } });
});

adminAuthRouter.get("/auth/me", requireAdmin, async (req, res) => {
  res.status(200).json({
    success: true,
    data: {
      admin: req.admin,
    },
  });
});
