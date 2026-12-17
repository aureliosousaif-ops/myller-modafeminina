import type { Request, Response, NextFunction } from "express";
import { getPrisma } from "../database/prisma.js";
import { AdminRole } from "../shared/security/role.js";

// Chaves de permissão usadas nas rotas administrativas.
// Cada chave mapeia um conjunto de roles que podem executar aquela operação.
type PermissionKey =
  | "dashboard:view"
  | "orders:read:recent"
  | "orders:read:awaiting-shipping"
  | "shipping:quote"
  | "auth:manage"
  | "products:read"
  | "products:create"
  | "products:update"
  | "products:delete"
  | "products:toggle"
  | "inventory:read"
  | "inventory:write"
  | "orders:read"
  | "orders:update"
  | "customers:read"
  | "categories:read"
  | "categories:write"
  | "payments:read";

// Tipo para o mapeamento de permissões: uma chave -> conjunto de roles permitidas.
type PermissionMap = Record<PermissionKey, AdminRole[]>;

// Mapeamento de permissões por role.
// ADMIN: acesso total.
// MANAGER: operações administrativas operacionais (sem gestão de auth).
// OPERATOR: leitura operacional limitada.
const permissionMap: PermissionMap = {
  "dashboard:view": ["ADMIN", "MANAGER", "OPERATOR"],
  "orders:read:recent": ["ADMIN", "MANAGER", "OPERATOR"],
  "orders:read:awaiting-shipping": ["ADMIN", "MANAGER"],
  "shipping:quote": ["ADMIN"],
  "auth:manage": ["ADMIN"],
  "products:read": ["ADMIN", "MANAGER", "OPERATOR"],
  "products:create": ["ADMIN", "MANAGER"],
  "products:update": ["ADMIN", "MANAGER"],
  "products:delete": ["ADMIN"],
  "products:toggle": ["ADMIN", "MANAGER"],
  "inventory:read": ["ADMIN", "MANAGER", "OPERATOR"],
  "inventory:write": ["ADMIN", "MANAGER"],
  "orders:read": ["ADMIN", "MANAGER", "OPERATOR"],
  "orders:update": ["ADMIN", "MANAGER"],
  "customers:read": ["ADMIN", "MANAGER", "OPERATOR"],
  "categories:read": ["ADMIN", "MANAGER", "OPERATOR"],
  "categories:write": ["ADMIN", "MANAGER"],
  "payments:read": ["ADMIN", "MANAGER", "OPERATOR"],
};

// Verifica se o role do admin tem permissão para a chave dada.
function hasPermission(role: AdminRole, key: PermissionKey): boolean {
  const allowedRoles = permissionMap[key];
  if (!allowedRoles || allowedRoles.length === 0) {
    // Chave não definida -> negar por padrão (security by default)
    return false;
  }
  return allowedRoles.includes(role);
}

// Middleware de autorização por permissão.
// Retorna 401 se não autenticado, 403 se não tem permissão, chama next() se autorizado.
export function requirePermission(key: PermissionKey) {
  return function permissionMiddleware(
    req: Request,
    res: Response,
    next: NextFunction,
  ): void {
    try {
      // O require-admin já deveria ter populado req.admin; se não houver token, ele retorna 401 antes
      const admin = (req as any).admin;
      if (!admin || !admin.role) {
        res.status(401).json({
          success: false,
          error: { code: "UNAUTHORIZED", message: "Authentication required." },
        });
        return;
      }

      const role: AdminRole = admin.role;
      if (!hasPermission(role, key)) {
        res.status(403).json({
          success: false,
          error: {
            code: "FORBIDDEN",
            message: `Permission denied: '${key}' requires appropriate role.`,
          },
        });
        return;
      }

      next();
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
            message: "Admin service is temporarily unavailable.",
          },
        });
        return;
      }
      next(err);
    }
  };
}
