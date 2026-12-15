import "server-only";

import { and, asc, eq, ilike, inArray, isNull, or, sql } from "drizzle-orm";

import type { RlsTx } from "@/db/rls";
import { projects, tasks, users, workspaceMembers } from "@/db/schema";
import type { TaskStatus } from "@/lib/dashboard/logic";
import { escapeLike } from "@/lib/people/schemas";

import type { ProjectListQuery, ProjectStatus } from "./schemas";

const OPEN_TASK = sql`${tasks.status} in ('todo','in_progress','in_review')`;

export type ProjectListItem = {
  id: string;
  key: string;
  name: string;
  description: string | null;
  status: ProjectStatus;
  startDate: string | null;
  dueDate: string | null;
  ownerId: string | null;
  ownerName: string | null;
  departmentId: string | null;
  departmentName: string | null;
  total: number;
  done: number;
  cancelled: number;
  open: number;
  inProgress: number;
  inReview: number;
  overdue: number;
};

const listColumns = (today: string) => ({
  id: projects.id,
  key: projects.key,
  name: projects.name,
  description: sql<string | null>`private.project_description(${projects.id})`,
  status: projects.status,
  startDate: projects.startDate,
  dueDate: projects.dueDate,
  ownerId: projects.ownerId,
  ownerName: sql<string | null>`coalesce(nullif(btrim(${users.name}), ''), case when ${projects.ownerId} is not null then 'Unnamed member' end)`,
  departmentId: projects.departmentId,
  departmentName: sql<string | null>`(select d.name from public.departments d where d.id = ${projects.departmentId})`,
  total: sql<number>`count(${tasks.id})`,
  done: sql<number>`count(${tasks.id}) filter (where ${tasks.status} = 'done')`,
  cancelled: sql<number>`count(${tasks.id}) filter (where ${tasks.status} = 'cancelled')`,
  open: sql<number>`count(${tasks.id}) filter (where ${OPEN_TASK})`,
  inProgress: sql<number>`count(${tasks.id}) filter (where ${tasks.status} = 'in_progress')`,
  inReview: sql<number>`count(${tasks.id}) filter (where ${tasks.status} = 'in_review')`,
  overdue: sql<number>`count(${tasks.id}) filter (where ${OPEN_TASK} and ${tasks.dueDate} < ${today})`,
});

type Count = "total" | "done" | "cancelled" | "open" | "inProgress" | "inReview" | "overdue";
function toItem(r: Omit<ProjectListItem, Count> & Record<Count, unknown>): ProjectListItem {
  return {
    ...r,
    total: Number(r.total),
    done: Number(r.done),
    cancelled: Number(r.cancelled),
    open: Number(r.open),
    inProgress: Number(r.inProgress),
    inReview: Number(r.inReview),
    overdue: Number(r.overdue),
  };
}

/** Projects list with filters and task counts. Runs under RLS. */
export async function listProjects(
  tx: RlsTx,
  workspaceId: string,
  userId: string,
  query: ProjectListQuery,
  today: string,
): Promise<ProjectListItem[]> {
  const term = query.q ? `%${escapeLike(query.q)}%` : null;
  const statusFilter =
    query.status === "all"
      ? undefined
      : query.status === "open"
        ? inArray(projects.status, ["active", "on_hold"])
        : eq(projects.status, query.status);
  const ownerFilter =
    query.owner === "me"
      ? eq(projects.ownerId, userId)
      : query.owner === "none"
        ? isNull(projects.ownerId)
        : query.owner
          ? eq(projects.ownerId, query.owner)
          : undefined;
  const departmentFilter =
    query.department === "none"
      ? isNull(projects.departmentId)
      : query.department
        ? eq(projects.departmentId, query.department)
        : undefined;

  const rows = await tx
    .select(listColumns(today))
    .from(projects)
    .leftJoin(tasks, eq(tasks.projectId, projects.id))
    .leftJoin(users, eq(users.id, projects.ownerId))
    .where(
      and(
        eq(projects.workspaceId, workspaceId),
        statusFilter,
        ownerFilter,
        departmentFilter,
        term ? or(ilike(projects.name, term), ilike(projects.key, term)) : undefined,
      ),
    )
    .groupBy(projects.id, users.name)
    .having(
      query.overdue
        ? sql`(${projects.status} in ('active','on_hold') and ${projects.dueDate} < ${today}) or count(${tasks.id}) filter (where ${OPEN_TASK} and ${tasks.dueDate} < ${today}) > 0`
        : undefined,
    )
    .orderBy(
      sql`case ${projects.status} when 'active' then 0 when 'on_hold' then 1 when 'completed' then 2 else 3 end`,
      sql`${projects.dueDate} asc nulls last`,
      asc(projects.name),
    );
  return rows.map(toItem);
}

export type ProjectDetail = ProjectListItem & {
  byStatus: Record<TaskStatus, number>;
  createdAt: Date;
  updatedAt: Date;
};

export async function getProject(
  tx: RlsTx,
  workspaceId: string,
  projectId: string,
  today: string,
): Promise<ProjectDetail | null> {
  const [row] = await tx
    .select({
      ...listColumns(today),
      createdAt: projects.createdAt,
      updatedAt: projects.updatedAt,
    })
    .from(projects)
    .leftJoin(tasks, eq(tasks.projectId, projects.id))
    .leftJoin(users, eq(users.id, projects.ownerId))
    .where(and(eq(projects.workspaceId, workspaceId), eq(projects.id, projectId)))
    .groupBy(projects.id, users.name)
    .limit(1);
  if (!row) return null;
  const { createdAt, updatedAt, ...rest } = row;
  const item = toItem(rest);
  return {
    ...item,
    createdAt,
    updatedAt,
    byStatus: {
      todo: item.open - item.inProgress - item.inReview,
      in_progress: item.inProgress,
      in_review: item.inReview,
      done: item.done,
      cancelled: item.cancelled,
    },
  };
}

/** All tasks in a project: open ones first (by due date), then finished ones. */
export async function listProjectTasks(
  tx: RlsTx,
  workspaceId: string,
  projectId: string,
  limit = 100,
) {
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
    .where(and(eq(projects.workspaceId, workspaceId), eq(tasks.projectId, projectId)))
    .orderBy(
      sql`case when ${OPEN_TASK} then 0 else 1 end`,
      sql`${tasks.dueDate} asc nulls last`,
      asc(tasks.number),
    )
    .limit(limit);
}

export type MemberOption = { userId: string; name: string };

/** Active members, for owner/assignee pickers. */
/**
 * Who can be @mentioned on a task: the active members who can see it
 * (private.task_audience, migration 0018). Empty if the caller can't see it.
 */
export async function listTaskAudience(tx: RlsTx, taskId: string): Promise<MemberOption[]> {
  const rows = await tx.execute<{ userId: string; name: string }>(
    sql`select user_id as "userId", name from private.task_audience(${taskId}::uuid) order by lower(name)`,
  );
  return [...rows];
}

/**
 * Who the viewer may give this project's work to, with how many open tasks
 * each already has (as far as the viewer can see). Owners and admins: every
 * active member. Its department's managers: that department's people (0025).
 */
export async function listAssignees(tx: RlsTx, workspaceId: string, projectId: string, admin: boolean): Promise<AssigneeOption[]> {
  const name = sql<string>`coalesce(nullif(btrim(${users.name}), ''), 'Unnamed member')`;
  return tx
    .select({
      userId: workspaceMembers.userId,
      name,
      open: sql<number>`(select count(*)::int from public.tasks t join public.projects p on p.id = t.project_id
        where p.workspace_id = ${workspaceId} and t.assignee_id = ${workspaceMembers.userId} and t.status in ('todo', 'in_progress', 'in_review'))`,
    })
    .from(workspaceMembers)
    .innerJoin(users, eq(users.id, workspaceMembers.userId))
    .where(
      and(
        eq(workspaceMembers.workspaceId, workspaceId),
        eq(workspaceMembers.status, "active"),
        admin ? undefined : sql`private.manager_can_assign(${projectId}, ${workspaceMembers.userId})`,
      ),
    )
    .orderBy(asc(sql`lower(${name})`));
}
export type AssigneeOption = MemberOption & { open: number };

export async function listActiveMemberOptions(tx: RlsTx, workspaceId: string): Promise<MemberOption[]> {
  return tx
    .select({
      userId: workspaceMembers.userId,
      name: sql<string>`coalesce(nullif(btrim(${users.name}), ''), 'Unnamed member')`,
    })
    .from(workspaceMembers)
    .innerJoin(users, eq(users.id, workspaceMembers.userId))
    .where(and(eq(workspaceMembers.workspaceId, workspaceId), eq(workspaceMembers.status, "active")))
    .orderBy(asc(sql`lower(coalesce(nullif(btrim(${users.name}), ''), 'Unnamed member'))`));
}
