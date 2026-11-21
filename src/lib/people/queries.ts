import "server-only";

import { and, asc, eq, ilike, isNull, or, sql } from "drizzle-orm";

import type { RlsTx } from "@/db/rls";
import { departments, users, workspaceMembers } from "@/db/schema";
import type { Role } from "@/lib/auth/permissions";

import { escapeLike, type DirectoryQuery } from "./schemas";

export const PAGE_SIZE = 20;

export type MemberRow = {
  userId: string;
  name: string;
  /** Only for owners/admins and yourself (private.visible_email); otherwise null. */
  email: string | null;
  role: Role;
  status: "active" | "suspended";
  jobTitle: string | null;
  departmentId: string | null;
  departmentName: string | null;
  joinedAt: Date;
};

const memberColumns = {
  userId: workspaceMembers.userId,
  name: sql<string>`coalesce(nullif(btrim(${users.name}), ''), 'Unnamed member')`,
  email: sql<string | null>`private.visible_email(${users.id})`,
  role: workspaceMembers.role,
  status: workspaceMembers.status,
  jobTitle: workspaceMembers.jobTitle,
  departmentId: workspaceMembers.departmentId,
  departmentName: departments.name,
  joinedAt: workspaceMembers.joinedAt,
};

/**
 * Directory search with filters and paging. Runs under RLS. `includeSuspended`
 * is for admins; others always see active members only.
 */
export async function listMembers(
  tx: RlsTx,
  workspaceId: string,
  query: DirectoryQuery,
  opts: { includeSuspended: boolean },
): Promise<{ rows: MemberRow[]; total: number }> {
  const status = opts.includeSuspended ? query.status : "active";
  const term = query.q ? `%${escapeLike(query.q)}%` : null;

  const where = and(
    eq(workspaceMembers.workspaceId, workspaceId),
    status === "all" ? undefined : eq(workspaceMembers.status, status),
    query.role ? eq(workspaceMembers.role, query.role) : undefined,
    query.department === "none"
      ? isNull(workspaceMembers.departmentId)
      : query.department
        ? eq(workspaceMembers.departmentId, query.department)
        : undefined,
    term
      ? or(ilike(users.name, term), sql`private.visible_email(${users.id}) ilike ${term}`, ilike(workspaceMembers.jobTitle, term))
      : undefined,
  );

  const [rows, [count]] = await Promise.all([
    tx
      .select(memberColumns)
      .from(workspaceMembers)
      .innerJoin(users, eq(users.id, workspaceMembers.userId))
      .leftJoin(departments, eq(departments.id, workspaceMembers.departmentId))
      .where(where)
      .orderBy(asc(sql`lower(coalesce(nullif(btrim(${users.name}), ''), 'Unnamed member'))`))
      .limit(PAGE_SIZE)
      .offset((query.page - 1) * PAGE_SIZE),
    tx
      .select({ n: sql<number>`count(*)` })
      .from(workspaceMembers)
      .innerJoin(users, eq(users.id, workspaceMembers.userId))
      .where(where),
  ]);
  return { rows, total: Number(count?.n ?? 0) };
}

export async function getMember(
  tx: RlsTx,
  workspaceId: string,
  userId: string,
): Promise<MemberRow | null> {
  const [row] = await tx
    .select(memberColumns)
    .from(workspaceMembers)
    .innerJoin(users, eq(users.id, workspaceMembers.userId))
    .leftJoin(departments, eq(departments.id, workspaceMembers.departmentId))
    .where(and(eq(workspaceMembers.workspaceId, workspaceId), eq(workspaceMembers.userId, userId)))
    .limit(1);
  return row ?? null;
}

/** Active owners of the workspace other than `exceptUserId`, A to Z (for the ownership handover hint). */
export async function listOtherActiveOwners(
  tx: RlsTx,
  workspaceId: string,
  exceptUserId: string,
): Promise<{ userId: string; name: string }[]> {
  return tx
    .select({ userId: workspaceMembers.userId, name: memberColumns.name })
    .from(workspaceMembers)
    .innerJoin(users, eq(users.id, workspaceMembers.userId))
    .where(
      and(
        eq(workspaceMembers.workspaceId, workspaceId),
        eq(workspaceMembers.role, "owner"),
        eq(workspaceMembers.status, "active"),
        isNull(users.suspendedAt), // same rule as the step-down function
        sql`${workspaceMembers.userId} <> ${exceptUserId}::uuid`,
      ),
    )
    .orderBy(asc(memberColumns.name));
}

export type DepartmentRow = { id: string; name: string; memberCount: number };

/** Departments with their number of active members, A to Z. */
export async function listDepartments(tx: RlsTx, workspaceId: string): Promise<DepartmentRow[]> {
  const rows = await tx
    .select({
      id: departments.id,
      name: departments.name,
      memberCount: sql<number>`count(${workspaceMembers.userId}) filter (where ${workspaceMembers.status} = 'active')`,
    })
    .from(departments)
    .leftJoin(
      workspaceMembers,
      and(
        eq(workspaceMembers.departmentId, departments.id),
        eq(workspaceMembers.workspaceId, departments.workspaceId),
      ),
    )
    .where(eq(departments.workspaceId, workspaceId))
    .groupBy(departments.id)
    .orderBy(asc(sql`lower(${departments.name})`));
  return rows.map((r) => ({ ...r, memberCount: Number(r.memberCount) }));
}

/** Active owners in the workspace (for the "last owner" hint in the UI). */
export async function countActiveOwners(tx: RlsTx, workspaceId: string): Promise<number> {
  const [r] = await tx
    .select({ n: sql<number>`count(*)` })
    .from(workspaceMembers)
    .where(
      and(
        eq(workspaceMembers.workspaceId, workspaceId),
        eq(workspaceMembers.role, "owner"),
        eq(workspaceMembers.status, "active"),
      ),
    );
  return Number(r?.n ?? 0);
}

/** Every member (any status) for the admin CSV export. Runs under RLS. */
export async function exportMembers(tx: RlsTx, workspaceId: string): Promise<MemberRow[]> {
  return tx
    .select(memberColumns)
    .from(workspaceMembers)
    .innerJoin(users, eq(users.id, workspaceMembers.userId))
    .leftJoin(departments, eq(departments.id, workspaceMembers.departmentId))
    .where(eq(workspaceMembers.workspaceId, workspaceId))
    .orderBy(asc(sql`lower(coalesce(nullif(btrim(${users.name}), ''), 'Unnamed member'))`))
    .limit(10_000);
}
