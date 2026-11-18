import "server-only";

import { and, asc, desc, eq, ilike, isNotNull, isNull, or, sql } from "drizzle-orm";

import { db } from "@/db";
import {
  adminAuditLog,
  platformAdmins,
  projects,
  tasks,
  users,
  workspaceMembers,
  workspaces,
} from "@/db/schema";
import { escapeLike } from "@/lib/people/schemas";

import type { AdminListQuery, AuditQuery } from "./schemas";

// Correlated subqueries reference the outer row with explicit "table"."column"
// names: Drizzle renders ${col} unqualified there, and an unqualified "id"
// silently binds to the subquery's own table (found by the integration test).
//
// Platform-wide reads for the Super Admin console. These use the privileged
// connection (no RLS, across all workspaces), so they must only be called
// after requireSuperAdmin(). Pages that show a single workspace's contents
// record a "workspace.view" audit entry (see mutations.ts).

export const ADMIN_PAGE_SIZE = 25;
const n = (v: unknown) => Number(v ?? 0);

export async function getPlatformStats() {
  const [r] = await db.execute<Record<string, number>>(sql`
    select
      (select count(*) from public.workspaces) as workspaces,
      (select count(*) from public.workspaces where suspended_at is not null) as suspended_workspaces,
      (select count(*) from public.users) as users,
      (select count(*) from public.users where suspended_at is not null) as suspended_users,
      (select count(*) from public.projects) as projects,
      (select count(*) from public.tasks) as tasks,
      (select count(*) from public.workspaces w where not exists (
         select 1 from public.workspace_members m
         where m.workspace_id = w.id and m.role = 'owner' and m.status = 'active')) as ownerless_workspaces`);
  return {
    workspaces: n(r.workspaces),
    suspendedWorkspaces: n(r.suspended_workspaces),
    users: n(r.users),
    suspendedUsers: n(r.suspended_users),
    projects: n(r.projects),
    tasks: n(r.tasks),
    ownerlessWorkspaces: n(r.ownerless_workspaces),
  };
}

export type AdminWorkspaceRow = {
  id: string;
  name: string;
  slug: string;
  createdAt: Date;
  suspendedAt: Date | null;
  members: number;
  projects: number;
  owners: string | null;
};

export async function listWorkspacesForAdmin(query: AdminListQuery) {
  const term = query.q ? `%${escapeLike(query.q)}%` : null;
  const where = and(
    query.status === "suspended" ? isNotNull(workspaces.suspendedAt) : query.status === "active" ? isNull(workspaces.suspendedAt) : undefined,
    term ? or(ilike(workspaces.name, term), ilike(workspaces.slug, term)) : undefined,
  );
  const [rows, [count]] = await Promise.all([
    db
      .select({
        id: workspaces.id,
        name: workspaces.name,
        slug: workspaces.slug,
        createdAt: workspaces.createdAt,
        suspendedAt: workspaces.suspendedAt,
        members: sql<number>`(select count(*) from public.workspace_members m where m.workspace_id = "workspaces"."id")`,
        projects: sql<number>`(select count(*) from public.projects p where p.workspace_id = "workspaces"."id")`,
        owners: sql<string | null>`(select string_agg(coalesce(nullif(u.name, ''), u.email), ', ' order by u.email)
          from public.workspace_members m join public.users u on u.id = m.user_id
          where m.workspace_id = "workspaces"."id" and m.role = 'owner' and m.status = 'active')`,
      })
      .from(workspaces)
      .where(where)
      .orderBy(desc(workspaces.createdAt))
      .limit(ADMIN_PAGE_SIZE)
      .offset((query.page - 1) * ADMIN_PAGE_SIZE),
    db.select({ n: sql<number>`count(*)` }).from(workspaces).where(where),
  ]);
  return { rows: rows.map((r) => ({ ...r, members: n(r.members), projects: n(r.projects) })), total: n(count?.n) };
}

export async function getWorkspaceForAdmin(workspaceId: string) {
  const [ws] = await db.select().from(workspaces).where(eq(workspaces.id, workspaceId)).limit(1);
  if (!ws) return null;
  const [members, [counts]] = await Promise.all([
    db
      .select({
        userId: workspaceMembers.userId,
        name: sql<string>`coalesce(nullif(${users.name}, ''), ${users.email})`,
        email: users.email,
        role: workspaceMembers.role,
        status: workspaceMembers.status,
        userSuspendedAt: users.suspendedAt,
        joinedAt: workspaceMembers.joinedAt,
      })
      .from(workspaceMembers)
      .innerJoin(users, eq(users.id, workspaceMembers.userId))
      .where(eq(workspaceMembers.workspaceId, workspaceId))
      .orderBy(sql`case ${workspaceMembers.role} when 'owner' then 0 when 'admin' then 1 when 'manager' then 2 else 3 end`, asc(users.email)),
    db
      .select({
        projects: sql<number>`count(distinct ${projects.id})`,
        tasks: sql<number>`count(${tasks.id})`,
        openTasks: sql<number>`count(${tasks.id}) filter (where ${tasks.status} in ('todo','in_progress','in_review'))`,
      })
      .from(projects)
      .leftJoin(tasks, eq(tasks.projectId, projects.id))
      .where(eq(projects.workspaceId, workspaceId)),
  ]);
  return {
    workspace: ws,
    members,
    counts: { projects: n(counts?.projects), tasks: n(counts?.tasks), openTasks: n(counts?.openTasks) },
  };
}

export type AdminUserRow = {
  id: string;
  name: string | null;
  email: string;
  createdAt: Date;
  suspendedAt: Date | null;
  suspendedReason: string | null;
  workspaces: number;
  isPlatformAdmin: boolean;
};

export async function listUsersForAdmin(query: AdminListQuery) {
  const term = query.q ? `%${escapeLike(query.q)}%` : null;
  const where = and(
    query.status === "suspended" ? isNotNull(users.suspendedAt) : query.status === "active" ? isNull(users.suspendedAt) : undefined,
    term ? or(ilike(users.name, term), ilike(users.email, term)) : undefined,
  );
  const [rows, [count]] = await Promise.all([
    db
      .select({
        id: users.id,
        name: users.name,
        email: users.email,
        createdAt: users.createdAt,
        suspendedAt: users.suspendedAt,
        suspendedReason: users.suspendedReason,
        workspaces: sql<number>`(select count(*) from public.workspace_members m where m.user_id = "users"."id")`,
        isPlatformAdmin: sql<boolean>`exists (select 1 from public.platform_admins pa where pa.user_id = "users"."id")`,
      })
      .from(users)
      .where(where)
      .orderBy(desc(users.createdAt))
      .limit(ADMIN_PAGE_SIZE)
      .offset((query.page - 1) * ADMIN_PAGE_SIZE),
    db.select({ n: sql<number>`count(*)` }).from(users).where(where),
  ]);
  return { rows: rows.map((r) => ({ ...r, workspaces: n(r.workspaces) })), total: n(count?.n) };
}

export async function listAuditLog(query: AuditQuery) {
  const where = query.action ? eq(adminAuditLog.action, query.action) : undefined;
  const [rows, [count]] = await Promise.all([
    db
      .select({
        id: adminAuditLog.id,
        actorEmail: adminAuditLog.actorEmail,
        action: adminAuditLog.action,
        workspaceId: adminAuditLog.workspaceId,
        workspaceName: sql<string | null>`(select w.name from public.workspaces w where w.id = "admin_audit_log"."workspace_id")`,
        targetUserId: adminAuditLog.targetUserId,
        targetEmail: sql<string | null>`(select u.email from public.users u where u.id = "admin_audit_log"."target_user_id")`,
        reason: adminAuditLog.reason,
        details: adminAuditLog.details,
        createdAt: adminAuditLog.createdAt,
      })
      .from(adminAuditLog)
      .where(where)
      .orderBy(desc(adminAuditLog.createdAt), desc(adminAuditLog.id))
      .limit(ADMIN_PAGE_SIZE)
      .offset((query.page - 1) * ADMIN_PAGE_SIZE),
    db.select({ n: sql<number>`count(*)` }).from(adminAuditLog).where(where),
  ]);
  return { rows, total: n(count?.n) };
}

export async function isPlatformAdmin(userId: string): Promise<boolean> {
  const [r] = await db.select({ id: platformAdmins.userId }).from(platformAdmins).where(eq(platformAdmins.userId, userId)).limit(1);
  return Boolean(r);
}
