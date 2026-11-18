import "server-only";

import { and, eq, isNull } from "drizzle-orm";
import { notFound } from "next/navigation";
import { cache } from "react";

import { db } from "@/db";
import { adminAuditLog, platformAdmins, users } from "@/db/schema";

import { requireUser, type SessionUser } from "./dal";

// Super Admin = platform operator (see docs/roles-and-permissions.md).
// Granted only via SQL into platform_admins; there is no API or UI to grant it.

// A suspended account is never a Super Admin, even if its platform_admins row
// is still there.
export const isSuperAdmin = cache(async (userId: string): Promise<boolean> => {
  const [row] = await db
    .select({ userId: platformAdmins.userId })
    .from(platformAdmins)
    .innerJoin(users, eq(users.id, platformAdmins.userId))
    .where(and(eq(platformAdmins.userId, userId), isNull(users.suspendedAt)))
    .limit(1);
  return Boolean(row);
});

/**
 * For /admin pages and Super Admin actions. Non-admins get a 404 so the
 * admin area's existence isn't revealed.
 */
export async function requireSuperAdmin(): Promise<SessionUser> {
  const user = await requireUser();
  if (!(await isSuperAdmin(user.id))) notFound();
  return user;
}

export type AdminAction =
  | "workspace.view"
  | "workspace.suspend"
  | "workspace.unsuspend"
  | "user.suspend"
  | "user.unsuspend"
  | "ownership.recover";

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/**
 * Run a Super Admin action and write its audit entry in ONE transaction: if
 * either fails, neither happens, so no action goes unlogged. The audit table
 * is append-only (database trigger), so entries can't be changed afterwards.
 */
export async function withAdminAudit<T>(
  admin: SessionUser,
  entry: {
    action: AdminAction;
    workspaceId?: string;
    targetUserId?: string;
    reason?: string;
    details?: Record<string, unknown>;
  },
  run: (tx: Tx) => Promise<T>,
  /**
   * Where to run. Defaults to the privileged connection. Integration tests
   * pass an outer transaction (Drizzle then uses a savepoint) and roll it
   * back, because audit rows can never be deleted once committed.
   */
  conn: { transaction: typeof db.transaction } = db,
): Promise<T> {
  return conn.transaction(async (tx) => {
    const result = await run(tx);
    await tx.insert(adminAuditLog).values({
      actorId: admin.id,
      actorEmail: admin.email ?? "unknown",
      action: entry.action,
      workspaceId: entry.workspaceId ?? null,
      targetUserId: entry.targetUserId ?? null,
      reason: entry.reason ?? null,
      details: entry.details ?? {},
    });
    return result;
  });
}
