import "server-only";

import { and, asc, desc, eq, gte, inArray, isNull, lt, lte, ne, or, sql } from "drizzle-orm";

import type { RlsTx } from "@/db/rls";
import { extractMentionIds, previewText } from "@/lib/notifications/mentions";
import { namesFor } from "@/lib/notifications/queries";
import {
  projects,
  taskComments,
  tasks,
  users,
  workspaceInvites,
  workspaceMembers,
} from "@/db/schema";

import type { SetupProgress, TaskPriority, TaskStatus } from "./logic";

// All functions take an RLS transaction from withRls(): RLS limits results to
// the caller's workspaces, and every query also filters by workspace_id so a
// user in several workspaces only sees the active one.

const OPEN = ["todo", "in_progress", "in_review"] as const;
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

// ---------- Task lists ----------

export type TaskSummary = {
  id: string;
  number: number;
  title: string;
  status: TaskStatus;
  priority: TaskPriority;
  dueDate: string | null;
  projectKey: string;
  projectName: string;
  assigneeName: string | null;
};

export type TaskFilter =
  | { kind: "assignedTo"; userId: string }
  | { kind: "unassigned" }
  | { kind: "overdue" }
  | { kind: "dueWithin"; userId?: string; days: number };

const PRIORITY_ORDER = sql`case ${tasks.priority} when 'urgent' then 0 when 'high' then 1 when 'medium' then 2 else 3 end`;

export async function listOpenTasks(
  tx: RlsTx,
  workspaceId: string,
  today: string,
  filter: TaskFilter,
  limit = 6,
): Promise<TaskSummary[]> {
  const until = new Date(`${today}T00:00:00Z`);
  if (filter.kind === "dueWithin") until.setUTCDate(until.getUTCDate() + filter.days);
  const untilIso = until.toISOString().slice(0, 10);

  const condition =
    filter.kind === "assignedTo"
      ? eq(tasks.assigneeId, filter.userId)
      : filter.kind === "unassigned"
        ? isNull(tasks.assigneeId)
        : filter.kind === "overdue"
          ? lt(tasks.dueDate, today)
          : and(
              gte(tasks.dueDate, today),
              lte(tasks.dueDate, untilIso),
              filter.userId ? eq(tasks.assigneeId, filter.userId) : undefined,
            );

  return tx
    .select({
      id: tasks.id,
      number: tasks.number,
      title: tasks.title,
      status: tasks.status,
      priority: tasks.priority,
      dueDate: tasks.dueDate,
      projectKey: projects.key,
      projectName: projects.name,
      assigneeName: sql<string | null>`coalesce(nullif(btrim(${users.name}), ''), case when ${users.id} is not null then 'Unnamed member' end)`,
    })
    .from(tasks)
    .innerJoin(projects, eq(projects.id, tasks.projectId))
    .leftJoin(users, eq(users.id, tasks.assigneeId))
    .where(
      and(
        eq(projects.workspaceId, workspaceId),
        inArray(tasks.status, [...OPEN]),
        condition,
      ),
    )
    .orderBy(sql`${tasks.dueDate} asc nulls last`, PRIORITY_ORDER, desc(tasks.createdAt))
    .limit(limit);
}

/** Counts for the employee/manager stat cards. */
export async function countMyTasks(
  tx: RlsTx,
  workspaceId: string,
  userId: string,
  today: string,
) {
  const week = new Date(`${today}T00:00:00Z`);
  week.setUTCDate(week.getUTCDate() + 7);
  const weekIso = week.toISOString().slice(0, 10);
  const [r] = await tx
    .select({
      open: sql<number>`count(*) filter (where ${tasks.assigneeId} = ${userId})`,
      overdue: sql<number>`count(*) filter (where ${tasks.assigneeId} = ${userId} and ${tasks.dueDate} < ${today})`,
      dueThisWeek: sql<number>`count(*) filter (where ${tasks.assigneeId} = ${userId} and ${tasks.dueDate} between ${today} and ${weekIso})`,
      unassigned: sql<number>`count(*) filter (where ${tasks.assigneeId} is null)`,
      teamDueThisWeek: sql<number>`count(*) filter (where ${tasks.dueDate} between ${today} and ${weekIso})`,
    })
    .from(tasks)
    .innerJoin(projects, eq(projects.id, tasks.projectId))
    .where(and(eq(projects.workspaceId, workspaceId), inArray(tasks.status, [...OPEN])));
  return {
    open: num(r?.open),
    overdue: num(r?.overdue),
    dueThisWeek: num(r?.dueThisWeek),
    unassigned: num(r?.unassigned),
    teamDueThisWeek: num(r?.teamDueThisWeek),
  };
}

// ---------- Team workload ----------

export type Workload = {
  userId: string;
  name: string;
  role: "owner" | "admin" | "manager" | "member";
  open: number;
  overdue: number;
};

export async function getTeamWorkload(
  tx: RlsTx,
  workspaceId: string,
  today: string,
  limit = 6,
): Promise<Workload[]> {
  const rows = await tx
    .select({
      userId: workspaceMembers.userId,
      name: sql<string>`coalesce(nullif(btrim(${users.name}), ''), 'Unnamed member')`,
      role: workspaceMembers.role,
      open: sql<number>`count(${tasks.id})`,
      overdue: sql<number>`count(${tasks.id}) filter (where ${tasks.dueDate} < ${today})`,
    })
    .from(workspaceMembers)
    .innerJoin(users, eq(users.id, workspaceMembers.userId))
    .leftJoin(
      projects,
      eq(projects.workspaceId, workspaceMembers.workspaceId),
    )
    .leftJoin(
      tasks,
      and(
        eq(tasks.projectId, projects.id),
        eq(tasks.assigneeId, workspaceMembers.userId),
        inArray(tasks.status, [...OPEN]),
      ),
    )
    .where(and(eq(workspaceMembers.workspaceId, workspaceId), eq(workspaceMembers.status, "active")))
    .groupBy(workspaceMembers.userId, users.name, workspaceMembers.role)
    .orderBy(desc(sql`count(${tasks.id})`), asc(sql`coalesce(nullif(btrim(${users.name}), ''), 'Unnamed member')`))
    .limit(limit);
  return rows.map((r) => ({ ...r, open: num(r.open), overdue: num(r.overdue) }));
}

// ---------- Recent comments ----------

export type RecentComment = {
  id: string;
  /** Plain text for display, with mentions as "@Name". */
  body: string;
  createdAt: Date;
  authorName: string | null;
  taskNumber: number;
  taskTitle: string;
  projectKey: string;
};

/** Latest comments by others on tasks the user is assigned to or reported. */
export async function getRecentCommentsForUser(
  tx: RlsTx,
  workspaceId: string,
  userId: string,
  limit = 5,
): Promise<RecentComment[]> {
  const rows = await tx
    .select({
      id: taskComments.id,
      body: taskComments.body,
      createdAt: taskComments.createdAt,
      authorName: sql<string | null>`coalesce(nullif(btrim(${users.name}), ''), 'Unnamed member')`,
      taskNumber: tasks.number,
      taskTitle: tasks.title,
      projectKey: projects.key,
    })
    .from(taskComments)
    .innerJoin(tasks, eq(tasks.id, taskComments.taskId))
    .innerJoin(projects, eq(projects.id, tasks.projectId))
    .leftJoin(users, eq(users.id, taskComments.authorId))
    .where(
      and(
        eq(projects.workspaceId, workspaceId),
        or(eq(tasks.assigneeId, userId), eq(tasks.reporterId, userId)),
        or(isNull(taskComments.authorId), ne(taskComments.authorId, userId)),
      ),
    )
    .orderBy(desc(taskComments.createdAt))
    .limit(limit);
  // Stored bodies hold mentions as <@id>; show them as "@Name", as the
  // notifications list does.
  const names = await namesFor(tx, [...new Set(rows.flatMap((r) => extractMentionIds(r.body)))]);
  return rows.map((r) => ({ ...r, body: previewText(r.body, names, 300) }));
}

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
