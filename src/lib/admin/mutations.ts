import "server-only";

import { and, eq, isNull, sql } from "drizzle-orm";

import { platformAdmins, users, workspaceMembers, workspaces } from "@/db/schema";
import type { SessionUser } from "@/lib/auth/dal";
import { PermissionError } from "@/lib/auth/permissions";
import { withAdminAudit } from "@/lib/auth/platform";
import { UserFacingError } from "@/lib/people/mutations";

// Super Admin actions. Each one runs in ONE transaction that:
//   1. re-checks the caller is in platform_admins (not just trusting the page),
//   2. makes the change on the privileged connection, and
//   3. writes the audit entry (withAdminAudit),
// so a change is never made without its audit entry, and vice versa.

type Tx = Parameters<Parameters<typeof withAdminAudit>[2]>[0];
/** Optional outer transaction (tests); defaults to the privileged connection. */
type Conn = Parameters<typeof withAdminAudit>[3];

async function assertSuperAdmin(tx: Tx, admin: SessionUser) {
  const [r] = await tx
    .select({ id: platformAdmins.userId })
    .from(platformAdmins)
    .innerJoin(users, eq(users.id, platformAdmins.userId))
    .where(and(eq(platformAdmins.userId, admin.id), isNull(users.suspendedAt)))
    .limit(1);
  if (!r) throw new PermissionError("Only platform Super Admins can do that.");
}

/** Read-only view of a workspace is itself audited. */
export async function recordWorkspaceView(admin: SessionUser, workspaceId: string, conn?: Conn) {
  await withAdminAudit(admin, { action: "workspace.view", workspaceId }, async (tx) => {
    await assertSuperAdmin(tx, admin);
  }, conn);
}

export async function setWorkspaceSuspended(
  admin: SessionUser,
  workspaceId: string,
  suspend: boolean,
  reason: string,
  conn?: Conn,
) {
  await withAdminAudit(
    admin,
    { action: suspend ? "workspace.suspend" : "workspace.unsuspend", workspaceId, reason },
    async (tx) => {
      await assertSuperAdmin(tx, admin);
      const rows = await tx
        .update(workspaces)
        .set(suspend ? { suspendedAt: sql`now()`, suspendedReason: reason } : { suspendedAt: null, suspendedReason: null })
        .where(eq(workspaces.id, workspaceId))
        .returning({ id: workspaces.id });
      if (rows.length !== 1) throw new UserFacingError("That workspace doesn't exist.");
    },
    conn,
  );
}

export async function setUserSuspended(admin: SessionUser, userId: string, suspend: boolean, reason: string, conn?: Conn) {
  await withAdminAudit(
    admin,
    { action: suspend ? "user.suspend" : "user.unsuspend", targetUserId: userId, reason },
    async (tx) => {
      await assertSuperAdmin(tx, admin);
      if (suspend) {
        if (userId === admin.id) throw new UserFacingError("You can't suspend your own account.");
        const [pa] = await tx.select({ id: platformAdmins.userId }).from(platformAdmins).where(eq(platformAdmins.userId, userId)).limit(1);
        if (pa) throw new UserFacingError("Remove their Super Admin access (via SQL) before suspending a Super Admin.");
      }
      const rows = await tx
        .update(users)
        .set(suspend ? { suspendedAt: sql`now()`, suspendedReason: reason } : { suspendedAt: null, suspendedReason: null })
        .where(eq(users.id, userId))
        .returning({ id: users.id });
      if (rows.length !== 1) throw new UserFacingError("That user doesn't exist.");
      // Sign them out everywhere now (refresh tokens cascade). Their current
      // access tokens are then rejected by the live-session check.
      if (suspend) await tx.execute(sql`delete from auth.sessions where user_id = ${userId}`);
    },
    conn,
  );
}

/**
 * Ownership recovery: make an existing member of the workspace an active
 * owner (e.g. the only owner left or was locked out). Never adds outsiders.
 */
export async function recoverOwnership(admin: SessionUser, workspaceId: string, userId: string, reason: string, conn?: Conn) {
  await withAdminAudit(admin, { action: "ownership.recover", workspaceId, targetUserId: userId, reason }, async (tx) => {
    await assertSuperAdmin(tx, admin);
    const [m] = await tx
      .select({ role: workspaceMembers.role, status: workspaceMembers.status })
      .from(workspaceMembers)
      .where(and(eq(workspaceMembers.workspaceId, workspaceId), eq(workspaceMembers.userId, userId)))
      .limit(1);
    if (!m) throw new UserFacingError("That person isn't a member of this workspace.");
    if (m.role === "owner" && m.status === "active") throw new UserFacingError("They're already an active owner.");
    await tx
      .update(workspaceMembers)
      .set({ role: "owner", status: "active" })
      .where(and(eq(workspaceMembers.workspaceId, workspaceId), eq(workspaceMembers.userId, userId)));
  }, conn);
}
