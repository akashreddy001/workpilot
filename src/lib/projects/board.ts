import "server-only";

import { and, eq, inArray, sql } from "drizzle-orm";

import type { RlsTx } from "@/db/rls";
import { tasks } from "@/db/schema";
import type { TaskGroup } from "@/lib/dashboard/today";
import { group } from "@/lib/dashboard/today-queries";
import { BOARD_COLUMN_LIMIT } from "@/lib/tasks/board";

// What the Projects list, a project and a person's page show. All run under
// RLS: employees get only their own tasks.

const NEWEST = [sql`coalesce(${tasks.completedAt}, ${tasks.updatedAt}) desc`, sql`${tasks.id}`];

export type CardExtras = { /** Up to four people with work in it. */ people: { id: string; name: string }[]; /** The next task due that isn't submitted yet. */ next: string | null };

export async function projectCardExtras(tx: RlsTx, projectIds: string[]): Promise<Record<string, CardExtras>> {
  if (projectIds.length === 0) return {};
  const rows = await tx.execute<{ id: string; people: CardExtras["people"] | null; next: string | null }>(sql`
    select p.id,
      (select json_agg(json_build_object('id', x.id, 'name', x.name) order by x.n desc, x.name) from (
        select u.id, coalesce(nullif(btrim(u.name), ''), 'Unnamed member') as name, count(*) as n
        from public.tasks t join public.users u on u.id = t.assignee_id
        where t.project_id = p.id and t.status <> 'cancelled'
        group by u.id, u.name order by 3 desc, 2 limit 4) x) as people,
      (select t.title from public.tasks t
        where t.project_id = p.id and t.status in ('todo', 'in_progress') and t.due_date is not null
        order by t.due_date, t.number limit 1) as next
    from public.projects p
    where ${inArray(sql`p.id`, projectIds)}`);
  return Object.fromEntries([...rows].map((r) => [r.id, { people: r.people ?? [], next: r.next }]));
}

export type ProjectWork = Record<"todo" | "in_progress" | "in_review" | "done" | "cancelled", TaskGroup> & { /** Tasks this person may approve or send back. */ reviewable: string[] };

/** A project's tasks by status: open work by due date, finished work newest first. */
export async function listProjectWork(tx: RlsTx, workspaceId: string, projectId: string): Promise<ProjectWork> {
  const of = (status: keyof Omit<ProjectWork, "reviewable">, finished = false) =>
    group(tx, workspaceId, and(eq(tasks.projectId, projectId), eq(tasks.status, status)), BOARD_COLUMN_LIMIT, finished ? NEWEST : undefined);
  const [todo, in_progress, in_review, done, cancelled, reviewable] = await Promise.all([
    of("todo"),
    of("in_progress"),
    of("in_review"),
    of("done", true),
    of("cancelled", true),
    listReviewable(tx, projectId),
  ]);
  return { todo, in_progress, in_review, done, cancelled, reviewable };
}

async function listReviewable(tx: RlsTx, projectId: string): Promise<string[]> {
  const rows = await tx
    .select({ id: tasks.id })
    .from(tasks)
    .where(and(eq(tasks.projectId, projectId), sql`${tasks.id} in (select private.my_reviewable_task_ids())`));
  return rows.map((r) => r.id);
}

/** One person's work, as far as the viewer may see it. */
export async function listPersonWork(tx: RlsTx, workspaceId: string, userId: string): Promise<{ open: TaskGroup; done: TaskGroup }> {
  const [open, done] = await Promise.all([
    group(tx, workspaceId, and(eq(tasks.assigneeId, userId), inArray(tasks.status, ["todo", "in_progress", "in_review"])), 100),
    group(tx, workspaceId, and(eq(tasks.assigneeId, userId), inArray(tasks.status, ["done", "cancelled"])), 20, NEWEST),
  ]);
  return { open, done };
}

export type Workload = { open: number; late: number };

/** Open and past-due tasks per person, as far as the viewer may see them. Submitted work isn't late. */
export async function listWorkload(tx: RlsTx, workspaceId: string, today: string): Promise<{ byUser: Record<string, Workload>; busiest: number }> {
  const rows = await tx.execute<Workload & { userId: string }>(sql`
    select t.assignee_id as "userId", count(*)::int as open,
      (count(*) filter (where t.status <> 'in_review' and t.due_date < ${today}::date))::int as late
    from public.tasks t join public.projects p on p.id = t.project_id
    where p.workspace_id = ${workspaceId}::uuid and t.assignee_id is not null and t.status in ('todo', 'in_progress', 'in_review')
    group by 1`);
  const list = [...rows];
  return { byUser: Object.fromEntries(list.map(({ userId, open, late }) => [userId, { open, late }])), busiest: Math.max(1, ...list.map((r) => r.open)) };
}
