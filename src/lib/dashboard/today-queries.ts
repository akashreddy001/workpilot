import "server-only";

import { and, asc, eq, gt, inArray, isNotNull, isNull, lt, lte, ne, sql, type SQL } from "drizzle-orm";

import { projects, taskComments, tasks, users } from "@/db/schema";
import type { RlsTx } from "@/db/rls";
import { extractMentionIds, previewText } from "@/lib/notifications/mentions";
import { namesFor } from "@/lib/notifications/queries";

import type { TaskStatus } from "./logic";
import { addDays, type DayCount, type TaskGroup, type TodayTask } from "./today";

// The Today page's reads. All run under RLS, so each person gets only what
// they may see: employees their own tasks, managers their department's.

const ACTIVE = ["todo", "in_progress"] as const;
const OPEN = ["todo", "in_progress", "in_review"] as const;
const PRIORITY = sql`case ${tasks.priority} when 'urgent' then 0 when 'high' then 1 when 'medium' then 2 else 3 end`;
const REVIEWABLE = sql`${tasks.id} in (select private.my_reviewable_task_ids())`;
const BY_DUE = [sql`${tasks.dueDate} asc nulls last`, PRIORITY, asc(tasks.id)];

/** Tasks as every list in the app shows them, with the total before the limit. */
export async function group(tx: RlsTx, workspaceId: string, where: SQL | undefined, limit: number, order: SQL[] = BY_DUE): Promise<TaskGroup> {
  const rows = await tx
    .select({
      id: tasks.id,
      key: sql<string>`${projects.key} || '-' || ${tasks.number}`,
      title: tasks.title,
      description: tasks.description,
      status: tasks.status,
      priority: tasks.priority,
      dueDate: tasks.dueDate,
      projectId: projects.id,
      projectName: projects.name,
      assigneeId: tasks.assigneeId,
      assigneeName: sql<string | null>`coalesce(nullif(btrim(${users.name}), ''), case when ${tasks.assigneeId} is not null then 'Unnamed member' end)`,
      items: sql<number>`(select count(*)::int from public.task_checklist_items c where c.task_id = ${tasks.id})`,
      itemsDone: sql<number>`(select count(*)::int from public.task_checklist_items c where c.task_id = ${tasks.id} and c.is_done)`,
      comments: sql<number>`(select count(*)::int from public.task_comments c where c.task_id = ${tasks.id})`,
      sentBack: sql<TodayTask["sentBack"]>`case when ${tasks.status} in ('todo', 'in_progress') then (
        select case when r.decision = 'rejected' then json_build_object('note', r.note,
          'by', (select nullif(btrim(u.name), '') from public.users u where u.id = r.reviewer_id)) end
        from public.task_reviews r where r.task_id = ${tasks.id} order by r.created_at desc, r.id desc limit 1) end`,
      // RLS: only the caller's own notifications are visible here.
      isNew: sql<boolean>`exists (select 1 from public.notifications n where n.task_id = ${tasks.id} and n.recipient_id = ${tasks.assigneeId} and n.type = 'task_assigned' and n.read_at is null)`,
      total: sql<number>`(count(*) over ())::int`,
    })
    .from(tasks)
    .innerJoin(projects, eq(projects.id, tasks.projectId))
    .leftJoin(users, eq(users.id, tasks.assigneeId))
    .where(and(eq(projects.workspaceId, workspaceId), where))
    .orderBy(...order)
    .limit(limit);
  const total = rows[0]?.total ?? 0;
  for (const r of rows) delete (r as Partial<typeof r>).total;
  return { tasks: rows, total };
}

/** Everything open and assigned to this person, soonest first. */
export const listMine = (tx: RlsTx, workspaceId: string, userId: string, limit = 100) =>
  group(tx, workspaceId, and(eq(tasks.assigneeId, userId), inArray(tasks.status, [...OPEN])), limit);

/** Exactly these tasks. */
export const listByIds = (tx: RlsTx, workspaceId: string, ids: string[]) => group(tx, workspaceId, inArray(tasks.id, ids), ids.length);

/** Waiting for this person's decision, longest wait first. */
export const listToReview = (tx: RlsTx, workspaceId: string, limit = 12) =>
  group(tx, workspaceId, REVIEWABLE, limit, [asc(tasks.updatedAt), asc(tasks.id)]);

export const listUnassigned = (tx: RlsTx, workspaceId: string, limit = 8) =>
  group(tx, workspaceId, and(isNull(tasks.assigneeId), inArray(tasks.status, [...OPEN])), limit);

/** Other people's work past its due date and not yet submitted. */
export const listTeamLate = (tx: RlsTx, workspaceId: string, userId: string, today: string, limit = 8) =>
  group(tx, workspaceId, and(isNotNull(tasks.assigneeId), ne(tasks.assigneeId, userId), inArray(tasks.status, [...ACTIVE]), lt(tasks.dueDate, today)), limit);

/** Other people's work due today or in the next six days. */
export const listTeamWeek = (tx: RlsTx, workspaceId: string, userId: string, today: string, limit = 8) =>
  group(
    tx,
    workspaceId,
    and(
      isNotNull(tasks.assigneeId),
      ne(tasks.assigneeId, userId),
      inArray(tasks.status, [...ACTIVE]),
      gt(tasks.dueDate, addDays(today, -1)),
      lte(tasks.dueDate, addDays(today, 6)),
    ),
    limit,
  );

/** Submitted work that someone else has to review. */
export const listWithReviewer = (tx: RlsTx, workspaceId: string, userId: string, limit = 8) =>
  group(tx, workspaceId, and(eq(tasks.status, "in_review"), isNotNull(tasks.assigneeId), ne(tasks.assigneeId, userId), sql`not (${REVIEWABLE})`), limit);

const DAY_LIMIT = 60;

/** For one day of the calendar: open work due by then, and what was due that day and is done. */
export const listByDay = (tx: RlsTx, workspaceId: string, day: string, onlyFor: string | null) =>
  group(
    tx,
    workspaceId,
    and(
      onlyFor ? eq(tasks.assigneeId, onlyFor) : undefined,
      lte(tasks.dueDate, day),
      sql`(${inArray(tasks.status, [...OPEN])} or (${tasks.status} = 'done' and ${tasks.dueDate} = ${day}))`,
    ),
    DAY_LIMIT,
    [sql`(${tasks.dueDate} = ${day}) desc`, ...BY_DUE],
  );

export type Progress = { byStatus: Record<TaskStatus, number>; days: DayCount[] };

/** Counts for the progress ring, and how many open tasks are due each day. */
export async function getProgress(tx: RlsTx, workspaceId: string, onlyFor: string | null): Promise<Progress> {
  const scope = and(eq(projects.workspaceId, workspaceId), onlyFor ? eq(tasks.assigneeId, onlyFor) : undefined);
  const [statuses, days] = await Promise.all([
    tx
      .select({ status: tasks.status, n: sql<number>`count(*)::int` })
      .from(tasks)
      .innerJoin(projects, eq(projects.id, tasks.projectId))
      .where(scope)
      .groupBy(tasks.status),
    tx
      .select({ day: sql<string>`${tasks.dueDate}::text`, open: sql<number>`count(*)::int`, active: sql<boolean>`bool_or(${tasks.status} <> 'in_review')` })
      .from(tasks)
      .innerJoin(projects, eq(projects.id, tasks.projectId))
      .where(and(scope, isNotNull(tasks.dueDate), inArray(tasks.status, [...OPEN])))
      .groupBy(tasks.dueDate),
  ]);
  const byStatus: Progress["byStatus"] = { todo: 0, in_progress: 0, in_review: 0, done: 0, cancelled: 0 };
  for (const s of statuses) byStatus[s.status] = s.n;
  return { byStatus, days };
}

export type LastComment = { authorId: string | null; author: string; text: string };

/** The newest comment on each task, as plain text. */
export async function lastComments(tx: RlsTx, taskIds: string[]): Promise<Record<string, LastComment>> {
  if (taskIds.length === 0) return {};
  const rows = await tx
    .selectDistinctOn([taskComments.taskId], {
      taskId: taskComments.taskId,
      authorId: taskComments.authorId,
      author: sql<string>`coalesce(nullif(btrim(${users.name}), ''), 'Former member')`,
      body: taskComments.body,
    })
    .from(taskComments)
    .leftJoin(users, eq(users.id, taskComments.authorId))
    .where(inArray(taskComments.taskId, taskIds))
    .orderBy(taskComments.taskId, sql`${taskComments.createdAt} desc`);
  const names = await namesFor(tx, [...new Set(rows.flatMap((r) => extractMentionIds(r.body)))]);
  return Object.fromEntries(rows.map((r) => [r.taskId, { authorId: r.authorId, author: r.author, text: previewText(r.body, names, 240) }]));
}

export type OpenWork = { userId: string; name: string; open: number };

/**
 * Open tasks per person, busiest first. Managers: everyone in their own
 * department; owners and admins: everyone who has open work.
 */
export async function listOpenWork(tx: RlsTx, workspaceId: string, userId: string, department: boolean, limit = 8): Promise<OpenWork[]> {
  const rows = await tx.execute<{ userId: string; name: string; open: number }>(sql`
    select m.user_id as "userId", coalesce(nullif(btrim(u.name), ''), 'Unnamed member') as name, coalesce(o.n, 0) as open
    from public.workspace_members m
    join public.users u on u.id = m.user_id
    left join (
      select t.assignee_id, count(*)::int as n
      from public.tasks t join public.projects p on p.id = t.project_id
      where p.workspace_id = ${workspaceId}::uuid and t.status in ('todo', 'in_progress', 'in_review')
      group by 1) o on o.assignee_id = m.user_id
    where m.workspace_id = ${workspaceId}::uuid and m.status = 'active'
      and ${
        department
          ? sql`m.department_id = (select d.department_id from public.workspace_members d where d.workspace_id = m.workspace_id and d.user_id = ${userId}::uuid)`
          : sql`o.n > 0`
      }
    order by 3 desc, lower(coalesce(nullif(btrim(u.name), ''), 'Unnamed member'))
    limit ${limit}`);
  return [...rows];
}

/** The person's first name source, and their department. */
export async function getProfile(tx: RlsTx, workspaceId: string, userId: string): Promise<{ name: string | null; department: string | null }> {
  const [row] = await tx.execute<{ name: string | null; department: string | null }>(sql`
    select u.name, d.name as department
    from public.users u
    left join public.workspace_members m on m.user_id = u.id and m.workspace_id = ${workspaceId}::uuid
    left join public.departments d on d.id = m.department_id
    where u.id = ${userId}::uuid`);
  return { name: row?.name ?? null, department: row?.department ?? null };
}
