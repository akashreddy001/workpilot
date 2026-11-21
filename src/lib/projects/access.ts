import "server-only";

import { and, asc, eq, sql } from "drizzle-orm";

import type { RlsTx } from "@/db/rls";
import { departments, projectAccess, projects, users, workspaceMembers } from "@/db/schema";
import { PermissionError, assertAllowed, canManageProjectAccess, type Actor } from "@/lib/auth/permissions";
import { UserFacingError } from "@/lib/people/mutations";

// Cross-department project access (migration 0018). Owners/admins give one
// manager one project; the database checks the same rules again (admins
// only, grantee an active manager) and records each grant in the history.

export type ProjectAccessRow = { userId: string; name: string; departmentName: string | null; grantedAt: Date };
export type ManagerOption = { userId: string; name: string; departmentId: string | null; departmentName: string | null };

const displayName = sql<string>`coalesce(nullif(btrim(${users.name}), ''), 'Unnamed member')`;

/** Managers who were given this project (owners/admins see all grants). */
export async function listProjectAccess(tx: RlsTx, workspaceId: string, projectId: string): Promise<ProjectAccessRow[]> {
  return tx
    .select({ userId: projectAccess.userId, name: displayName, departmentName: departments.name, grantedAt: projectAccess.createdAt })
    .from(projectAccess)
    .innerJoin(users, eq(users.id, projectAccess.userId))
    .leftJoin(workspaceMembers, and(eq(workspaceMembers.workspaceId, projectAccess.workspaceId), eq(workspaceMembers.userId, projectAccess.userId)))
    .leftJoin(departments, eq(departments.id, workspaceMembers.departmentId))
    .where(and(eq(projectAccess.workspaceId, workspaceId), eq(projectAccess.projectId, projectId)))
    .orderBy(asc(sql`lower(${displayName})`));
}

/** Active managers of the workspace (for the grant picker; owners/admins only). */
export async function listManagerOptions(tx: RlsTx, workspaceId: string): Promise<ManagerOption[]> {
  return tx
    .select({ userId: workspaceMembers.userId, name: displayName, departmentId: workspaceMembers.departmentId, departmentName: departments.name })
    .from(workspaceMembers)
    .innerJoin(users, eq(users.id, workspaceMembers.userId))
    .leftJoin(departments, eq(departments.id, workspaceMembers.departmentId))
    .where(and(eq(workspaceMembers.workspaceId, workspaceId), eq(workspaceMembers.role, "manager"), eq(workspaceMembers.status, "active")))
    .orderBy(asc(sql`lower(${displayName})`));
}

function pgCode(e: unknown): string | undefined {
  const x = e as { code?: string; cause?: { code?: string } };
  return x?.code ?? x?.cause?.code;
}

export async function grantProjectAccess(tx: RlsTx, actor: Actor, workspaceId: string, projectId: string, userId: string) {
  assertAllowed(canManageProjectAccess(actor), "Only owners and admins can give project access.");
  const [project] = await tx
    .select({ id: projects.id })
    .from(projects)
    .where(and(eq(projects.workspaceId, workspaceId), eq(projects.id, projectId)))
    .limit(1);
  if (!project) throw new UserFacingError("That project doesn't exist or you can't see it.");
  try {
    // Only project and person are sent; the database fills in the rest.
    await tx.execute(sql`insert into public.project_access (project_id, user_id) values (${projectId}::uuid, ${userId}::uuid)`);
  } catch (e) {
    const code = pgCode(e);
    if (code === "23505") throw new UserFacingError("That manager already has access to this project.");
    if (code === "23514" || code === "23503") throw new UserFacingError("Project access can only be given to an active manager of this workspace.");
    if (code === "42501") throw new PermissionError("Only owners and admins can give project access.");
    throw e;
  }
}

export async function revokeProjectAccess(tx: RlsTx, actor: Actor, workspaceId: string, projectId: string, userId: string) {
  assertAllowed(canManageProjectAccess(actor), "Only owners and admins can remove project access.");
  const rows = await tx
    .delete(projectAccess)
    .where(and(eq(projectAccess.workspaceId, workspaceId), eq(projectAccess.projectId, projectId), eq(projectAccess.userId, userId)))
    .returning({ userId: projectAccess.userId });
  if (rows.length === 0) throw new UserFacingError("That access was already removed.");
}
