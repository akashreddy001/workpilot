import "server-only";

import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";

import type { RlsTx } from "@/db/rls";
import {
  projects,
  tasks,
  users,
  workspaceInvites,
  workspaceMembers,
} from "@/db/schema";

import type { SetupProgress, TaskStatus } from "./logic";

// All functions take an RLS transaction from withRls(): RLS limits results to
// the caller's workspaces, and every query also filters by workspace_id so a
// user in several workspaces only sees the active one.

const num = (v: unknown) => Number(v ?? 0);

// ---------- Workspace overview ----------

export type WorkspaceOverview = {
  members: { active: number; suspended: number };
  projects: { active: number; onHold: number; completed: number };
  tasks: {
    open: number;
    done: number;
    overdue: number;
    unassigned: number;
    byStatus: Record<TaskStatus, number>;
  };
};

export async function getWorkspaceOverview(
  tx: RlsTx,
  workspaceId: string,
  today: string,
): Promise<WorkspaceOverview> {
  const [[m], [p], [t]] = await Promise.all([
    tx
      .select({
        active: sql<number>`count(*) filter (where ${workspaceMembers.status} = 'active')`,
        suspended: sql<number>`count(*) filter (where ${workspaceMembers.status} = 'suspended')`,
      })
      .from(workspaceMembers)
      .where(eq(workspaceMembers.workspaceId, workspaceId)),
    tx
      .select({
        active: sql<number>`count(*) filter (where ${projects.status} = 'active')`,
        onHold: sql<number>`count(*) filter (where ${projects.status} = 'on_hold')`,
        completed: sql<number>`count(*) filter (where ${projects.status} = 'completed')`,
      })
      .from(projects)
      .where(eq(projects.workspaceId, workspaceId)),
    tx
      .select({
        todo: sql<number>`count(*) filter (where ${tasks.status} = 'todo')`,
        inProgress: sql<number>`count(*) filter (where ${tasks.status} = 'in_progress')`,
        inReview: sql<number>`count(*) filter (where ${tasks.status} = 'in_review')`,
        done: sql<number>`count(*) filter (where ${tasks.status} = 'done')`,
        cancelled: sql<number>`count(*) filter (where ${tasks.status} = 'cancelled')`,
        overdue: sql<number>`count(*) filter (where ${tasks.status} in ('todo','in_progress','in_review') and ${tasks.dueDate} < ${today})`,
        unassigned: sql<number>`count(*) filter (where ${tasks.status} in ('todo','in_progress','in_review') and ${tasks.assigneeId} is null)`,
      })
      .from(tasks)
      .innerJoin(projects, eq(projects.id, tasks.projectId))
      .where(eq(projects.workspaceId, workspaceId)),
  ]);

  const byStatus: Record<TaskStatus, number> = {
    todo: num(t.todo),
    in_progress: num(t.inProgress),
    in_review: num(t.inReview),
    done: num(t.done),
    cancelled: num(t.cancelled),
  };
  return {
    members: { active: num(m.active), suspended: num(m.suspended) },
    projects: { active: num(p.active), onHold: num(p.onHold), completed: num(p.completed) },
    tasks: {
      open: byStatus.todo + byStatus.in_progress + byStatus.in_review,
      done: byStatus.done,
      overdue: num(t.overdue),
      unassigned: num(t.unassigned),
      byStatus,
    },
  };
}

/** Pending, unexpired invites. RLS returns 0 for non-admins. Never reads token_hash. */
export async function countPendingInvites(tx: RlsTx, workspaceId: string): Promise<number> {
  const [r] = await tx
    .select({ n: sql<number>`count(${workspaceInvites.id})` })
    .from(workspaceInvites)
    .where(
      and(
        eq(workspaceInvites.workspaceId, workspaceId),
        isNull(workspaceInvites.acceptedAt),
        isNull(workspaceInvites.revokedAt),
        sql`${workspaceInvites.expiresAt} > now()`,
      ),
    );
  return num(r?.n);
}

// ---------- Project health ----------

export type ProjectHealth = {
  id: string;
  key: string;
  name: string;
  status: "active" | "on_hold" | "completed" | "archived";
  dueDate: string | null;
  ownerName: string | null;
  total: number;
  done: number;
  cancelled: number;
  overdue: number;
};

export async function getProjectHealth(
  tx: RlsTx,
  workspaceId: string,
  today: string,
  opts: { ownerId?: string; limit?: number } = {},
): Promise<ProjectHealth[]> {
  const rows = await tx
    .select({
      id: projects.id,
      key: projects.key,
      name: projects.name,
      status: projects.status,
      dueDate: projects.dueDate,
      ownerName: sql<string | null>`coalesce(nullif(btrim(${users.name}), ''), case when ${projects.ownerId} is not null then 'Unnamed member' end)`,
      total: sql<number>`count(${tasks.id})`,
      done: sql<number>`count(${tasks.id}) filter (where ${tasks.status} = 'done')`,
      cancelled: sql<number>`count(${tasks.id}) filter (where ${tasks.status} = 'cancelled')`,
      overdue: sql<number>`count(${tasks.id}) filter (where ${tasks.status} in ('todo','in_progress','in_review') and ${tasks.dueDate} < ${today})`,
    })
    .from(projects)
    .leftJoin(tasks, eq(tasks.projectId, projects.id))
    .leftJoin(users, eq(users.id, projects.ownerId))
    .where(
      and(
        eq(projects.workspaceId, workspaceId),
        inArray(projects.status, ["active", "on_hold"]),
        opts.ownerId ? eq(projects.ownerId, opts.ownerId) : undefined,
      ),
    )
    .groupBy(projects.id, users.name)
    .orderBy(sql`${projects.dueDate} asc nulls last`, asc(projects.name))
    .limit(opts.limit ?? 6);

  return rows.map((r) => ({
    ...r,
    total: num(r.total),
    done: num(r.done),
    cancelled: num(r.cancelled),
    overdue: num(r.overdue),
  }));
}

// ---------- Recent comments ----------

/**
 * What a new workspace has set up so far, for the first-run checklist.
 * "Invited" counts any invitation ever sent (RLS shows invites to admins),
 * or a second member.
 */
export async function getSetupProgress(tx: RlsTx, workspaceId: string): Promise<SetupProgress> {
  // Plain SQL with aliases: Drizzle leaves column names unqualified inside
  // sql``, which is ambiguous in the tasks/projects join. Still under RLS.
  const [row] = await tx.execute<{ members: number; invites: boolean; department: boolean; project: boolean; task: boolean }>(sql`
    select
      (select count(*)::int from public.workspace_members m where m.workspace_id = ${workspaceId}::uuid) as members,
      exists (select 1 from public.workspace_invites i where i.workspace_id = ${workspaceId}::uuid) as invites,
      exists (select 1 from public.departments d where d.workspace_id = ${workspaceId}::uuid) as department,
      exists (select 1 from public.projects p where p.workspace_id = ${workspaceId}::uuid) as project,
      exists (select 1 from public.tasks t join public.projects p on p.id = t.project_id
              where p.workspace_id = ${workspaceId}::uuid) as task`);
  return {
    invited: Number(row.members) > 1 || Boolean(row.invites),
    department: Boolean(row.department),
    project: Boolean(row.project),
    task: Boolean(row.task),
  };
}
