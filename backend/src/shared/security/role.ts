/**
 * Role types for admin authorization.
 *
 * These values match the AdminRole enum in prisma/schema.prisma:
 *   enum AdminRole { ADMIN, MANAGER, OPERATOR }
 */
export type AdminRole = "ADMIN" | "MANAGER" | "OPERATOR";
