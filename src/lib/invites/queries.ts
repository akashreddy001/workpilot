import "server-only";

import { desc, eq, sql } from "drizzle-orm";

import { db } from "@/db";
import type { RlsTx } from "@/db/rls";
import { departments, users, workspaceInvites, workspaces } from "@/db/schema";
import type { Role } from "@/lib/auth/permissions";

import { hashInviteToken, inviteState, isWellFormedToken, type InviteState } from "./tokens";

// Every query selects explicit columns. token_hash is never read back: the
// `authenticated` role has no SELECT grant on it, and the privileged lookup
// below only uses it in WHERE.

export type InviteRow = {
  id: string;
  email: string;
  role: Exclude<Role, "owner">;
  departmentName: string | null;
  jobTitle: string | null;
  invitedByName: string | null;
  createdAt: Date;
  expiresAt: Date;
  acceptedAt: Date | null;
  revokedAt: Date | null;
  state: InviteState;
};

/** All invites of a workspace, newest first. Runs under RLS (admins+ only). */
export async function listInvites(tx: RlsTx, workspaceId: string, limit = 100): Promise<InviteRow[]> {
  const rows = await tx
    .select({
      id: workspaceInvites.id,
      email: workspaceInvites.email,
      role: workspaceInvites.role,
      departmentName: departments.name,
      jobTitle: workspaceInvites.jobTitle,
      invitedByName: sql<string | null>`coalesce(nullif(btrim(${users.name}), ''), 'Unnamed member')`,
      createdAt: workspaceInvites.createdAt,
      expiresAt: workspaceInvites.expiresAt,
      acceptedAt: workspaceInvites.acceptedAt,
      revokedAt: workspaceInvites.revokedAt,
    })
    .from(workspaceInvites)
    .leftJoin(departments, eq(departments.id, workspaceInvites.departmentId))
    .leftJoin(users, eq(users.id, workspaceInvites.invitedBy))
    .where(eq(workspaceInvites.workspaceId, workspaceId))
    .orderBy(desc(workspaceInvites.createdAt))
    .limit(limit);
  const now = new Date();
  return rows.map((r) => ({ ...r, role: r.role as InviteRow["role"], state: inviteState(r, now) }));
}

export type InviteLookup = {
  id: string;
  workspaceId: string;
  workspaceName: string;
  workspaceSuspended: boolean;
  email: string;
  role: Exclude<Role, "owner">;
  invitedByName: string | null;
  expiresAt: Date;
  state: InviteState;
};

/**
 * Privileged lookup for the public accept page: the visitor isn't a member, so
 * RLS can't be used. Returns only what the page shows. Null for malformed or
 * unknown tokens (same result, so the page can't be used to probe).
 */
export async function getInviteByToken(token: string): Promise<InviteLookup | null> {
  if (!isWellFormedToken(token)) return null;
  const [row] = await db
    .select({
      id: workspaceInvites.id,
      workspaceId: workspaceInvites.workspaceId,
      workspaceName: workspaces.name,
      workspaceSuspendedAt: workspaces.suspendedAt,
      email: workspaceInvites.email,
      role: workspaceInvites.role,
      invitedByName: sql<string | null>`coalesce(nullif(btrim(${users.name}), ''), 'Unnamed member')`,
      expiresAt: workspaceInvites.expiresAt,
      acceptedAt: workspaceInvites.acceptedAt,
      revokedAt: workspaceInvites.revokedAt,
    })
    .from(workspaceInvites)
    .innerJoin(workspaces, eq(workspaces.id, workspaceInvites.workspaceId))
    .leftJoin(users, eq(users.id, workspaceInvites.invitedBy))
    .where(eq(workspaceInvites.tokenHash, hashInviteToken(token)))
    .limit(1);
  if (!row) return null;
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    workspaceName: row.workspaceName,
    workspaceSuspended: row.workspaceSuspendedAt !== null,
    email: row.email,
    role: row.role as InviteLookup["role"],
    invitedByName: row.invitedByName,
    expiresAt: row.expiresAt,
    state: inviteState(row),
  };
}
