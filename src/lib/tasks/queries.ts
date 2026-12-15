import "server-only";

import { aliasedTable, and, asc, desc, eq, ilike, inArray, isNull, or, sql } from "drizzle-orm";

import type { RlsTx } from "@/db/rls";
import { projects, taskComments, tasks, users } from "@/db/schema";
import type { TaskPriority, TaskStatus } from "@/lib/dashboard/logic";
import { escapeLike } from "@/lib/people/schemas";

import { BOARD_COLUMNS, BOARD_COLUMN_LIMIT, type BoardStatus } from "./board";
import { CALENDAR_TASK_LIMIT } from "./calendar";
import type { TaskListQuery } from "./schemas";

export const TASK_PAGE_SIZE = 25;

/**
 * The list's view tabs. "review": submitted work this person can review (In
 * review, assigned, never their own; managers: their department's). The
 * database decides (private.my_reviewable_task_ids, migration 0024).
 */
function viewFilter(view: TaskListQuery["view"], userId: string) {
  switch (view) {
    case "mine":
      return eq(tasks.assigneeId, userId);
    case "reported":
      return eq(tasks.reporterId, userId);
    case "unassigned":
      return isNull(tasks.assigneeId);
    case "review":
      return sql`${tasks.id} in (select private.my_reviewable_task_ids())`;
    default:
      return undefined;
  }
}

const assignee = aliasedTable(users, "assignee");
const reporter = aliasedTable(users, "reporter");
const displayName = (u: typeof users) => sql<string | null>`coalesce(nullif(btrim(${u.name}), ''), case when ${u.id} is not null then 'Unnamed member' end)`;

export type TaskDetail = {
  id: string;
  number: number;
  title: string;
  description: string | null;
  status: TaskStatus;
  priority: TaskPriority;
  dueDate: string | null;
  completedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
  projectId: string;
  projectKey: string;
  projectName: string;
  assigneeId: string | null;
  assigneeName: string | null;
  reporterId: string | null;
  reporterName: string | null;
  /** The viewer reviews this department's work (managers; migration 0024). */
  departmentReviewer: boolean;
  /** The viewer is a manager of this project's own department (0025). */
  managesDepartment: boolean;
};

export async function getTask(tx: RlsTx, workspaceId: string, taskId: string): Promise<TaskDetail | null> {
  const [row] = await tx
    .select({
      id: tasks.id,
      number: tasks.number,
      title: tasks.title,
      description: tasks.description,
      status: tasks.status,
      priority: tasks.priority,
      dueDate: tasks.dueDate,
      completedAt: tasks.completedAt,
      createdAt: tasks.createdAt,
      updatedAt: tasks.updatedAt,
      projectId: projects.id,
      projectKey: projects.key,
      projectName: projects.name,
      assigneeId: tasks.assigneeId,
      assigneeName: displayName(assignee),
      reporterId: tasks.reporterId,
      reporterName: displayName(reporter),
      departmentReviewer: sql<boolean>`private.reviews_task_department(${tasks.id})`,
      managesDepartment: sql<boolean>`private.manages_project(${projects.id})`,
    })
    .from(tasks)
    .innerJoin(projects, eq(projects.id, tasks.projectId))
    .leftJoin(assignee, eq(assignee.id, tasks.assigneeId))
    .leftJoin(reporter, eq(reporter.id, tasks.reporterId))
    .where(and(eq(projects.workspaceId, workspaceId), eq(tasks.id, taskId)))
    .limit(1);
  return row ?? null;
}

export type CommentRow = {
  id: string;
  body: string;
  createdAt: Date;
  updatedAt: Date;
  authorId: string | null;
  authorName: string | null;
};

/** Comments on a task, oldest first (a conversation). */
export async function listComments(tx: RlsTx, workspaceId: string, taskId: string): Promise<CommentRow[]> {
  return tx
    .select({
      id: taskComments.id,
      body: taskComments.body,
      createdAt: taskComments.createdAt,
      updatedAt: taskComments.updatedAt,
      authorId: taskComments.authorId,
      authorName: displayName(users),
    })
    .from(taskComments)
    .innerJoin(tasks, eq(tasks.id, taskComments.taskId))
    .innerJoin(projects, eq(projects.id, tasks.projectId))
    .leftJoin(users, eq(users.id, taskComments.authorId))
    .where(and(eq(projects.workspaceId, workspaceId), eq(taskComments.taskId, taskId)))
    .orderBy(asc(taskComments.createdAt));
}

export type TaskListRow = {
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

const OPEN = ["todo", "in_progress", "in_review"] as const;
const PRIORITY_ORDER = sql`case ${tasks.priority} when 'urgent' then 0 when 'high' then 1 when 'medium' then 2 else 3 end`;

/** A list row plus who it's assigned to and reported by (for the edit rules, e.g. bulk edit). */
export type TaskListItem = TaskListRow & { assigneeId: string | null; reporterId: string | null };

/** The /tasks list: mine, reported by me, unassigned, or all; with filters and paging. */
export async function listTasks(
  tx: RlsTx,
  workspaceId: string,
  userId: string,
  query: TaskListQuery,
): Promise<{ rows: TaskListItem[]; total: number }> {
  const term = query.q ? `%${escapeLike(query.q)}%` : null;
  const where = and(
    eq(projects.workspaceId, workspaceId),
    viewFilter(query.view, userId),
    query.status === "open"
      ? inArray(tasks.status, [...OPEN])
      : query.status === "done"
        ? eq(tasks.status, "done")
        : undefined,
    query.priority ? eq(tasks.priority, query.priority) : undefined,
    query.label
      ? sql`exists (select 1 from public.task_labels tl where tl.task_id = ${tasks.id} and tl.label_id = ${query.label}::uuid)`
      : undefined,
    term
      ? or(
          ilike(tasks.title, term),
          ilike(sql`${projects.key} || '-' || ${tasks.number}`, term),
        )
      : undefined,
  );

  const [rows, [count]] = await Promise.all([
    tx
      .select({
        id: tasks.id,
        number: tasks.number,
        title: tasks.title,
        status: tasks.status,
        priority: tasks.priority,
        dueDate: tasks.dueDate,
        projectKey: projects.key,
        projectName: projects.name,
        assigneeName: displayName(assignee),
        assigneeId: tasks.assigneeId,
        reporterId: tasks.reporterId,
      })
      .from(tasks)
      .innerJoin(projects, eq(projects.id, tasks.projectId))
      .leftJoin(assignee, eq(assignee.id, tasks.assigneeId))
      .where(where)
      .orderBy(
        query.status === "done" ? desc(tasks.completedAt) : sql`${tasks.dueDate} asc nulls last`,
        PRIORITY_ORDER,
        desc(tasks.createdAt),
      )
      .limit(TASK_PAGE_SIZE)
      .offset((query.page - 1) * TASK_PAGE_SIZE),
    tx
      .select({ n: sql<number>`count(*)` })
      .from(tasks)
      .innerJoin(projects, eq(projects.id, tasks.projectId))
      .where(where),
  ]);
  return { rows, total: Number(count?.n ?? 0) };
}

// ---------- Board, My week, export (Phase 3 stage 5) ----------

export type BoardCard = TaskListRow & { assigneeId: string | null; reporterId: string | null };
export type BoardData = { columns: Record<BoardStatus, BoardCard[]>; counts: Record<BoardStatus, number> };

/**
 * Tasks for the board, grouped by status, up to BOARD_COLUMN_LIMIT per column
 * (with full counts). Same view/priority/search filters as the list; status
 * is the column, so the status filter doesn't apply. Done shows the most
 * recently completed first. Runs under RLS.
 */
export async function listBoardTasks(
  tx: RlsTx,
  workspaceId: string,
  userId: string,
  query: Pick<TaskListQuery, "view" | "priority" | "q" | "label">,
): Promise<BoardData> {
  const term = query.q ? `%${escapeLike(query.q)}%` : null;
  const where = and(
    eq(projects.workspaceId, workspaceId),
    inArray(tasks.status, [...BOARD_COLUMNS]),
    viewFilter(query.view, userId),
    query.priority ? eq(tasks.priority, query.priority) : undefined,
    query.label
      ? sql`exists (select 1 from public.task_labels tl where tl.task_id = ${tasks.id} and tl.label_id = ${query.label}::uuid)`
      : undefined,
    term ? or(ilike(tasks.title, term), ilike(sql`${projects.key} || '-' || ${tasks.number}`, term)) : undefined,
  );
  const ranked = tx
    .select({
      id: tasks.id,
      number: tasks.number,
      title: tasks.title,
      status: tasks.status,
      priority: tasks.priority,
      dueDate: tasks.dueDate,
      projectKey: projects.key,
      projectName: projects.name,
      assigneeName: displayName(assignee).as("assignee_name"),
      assigneeId: tasks.assigneeId,
      reporterId: tasks.reporterId,
      rank: sql<number>`row_number() over (
        partition by ${tasks.status}
        order by case when ${tasks.status} = 'done' then extract(epoch from ${tasks.completedAt}) * -1 end nulls last,
                 ${tasks.dueDate} asc nulls last, ${PRIORITY_ORDER}, ${tasks.createdAt} desc)`.as("rank"),
      total: sql<number>`count(*) over (partition by ${tasks.status})`.as("total"),
    })
    .from(tasks)
    .innerJoin(projects, eq(projects.id, tasks.projectId))
    .leftJoin(assignee, eq(assignee.id, tasks.assigneeId))
    .where(where)
    .as("ranked");
  const rows = await tx.select().from(ranked).where(sql`${ranked.rank} <= ${BOARD_COLUMN_LIMIT}`).orderBy(ranked.rank);

  const columns = Object.fromEntries(BOARD_COLUMNS.map((s) => [s, [] as BoardCard[]])) as BoardData["columns"];
  const counts = Object.fromEntries(BOARD_COLUMNS.map((s) => [s, 0])) as BoardData["counts"];
  for (const r of rows) {
    const s = r.status as BoardStatus;
    columns[s].push({
      id: r.id, number: r.number, title: r.title, status: r.status, priority: r.priority, dueDate: r.dueDate,
      projectKey: r.projectKey, projectName: r.projectName, assigneeName: r.assigneeName,
      assigneeId: r.assigneeId, reporterId: r.reporterId,
    });
    counts[s] = Number(r.total);
  }
  return { columns, counts };
}

/**
 * Tasks due between `start` and `end` (inclusive) for the calendar, with the
 * list's view, status, priority, label and search filters. Earliest first,
 * then priority. Runs under RLS, so it holds exactly the tasks the person can
 * see. Capped at CALENDAR_TASK_LIMIT; `capped` says whether more exist.
 */
export async function listCalendarTasks(
  tx: RlsTx,
  workspaceId: string,
  userId: string,
  query: Pick<TaskListQuery, "view" | "status" | "priority" | "q" | "label">,
  range: { start: string; end: string },
): Promise<{ rows: TaskListItem[]; capped: boolean }> {
  const term = query.q ? `%${escapeLike(query.q)}%` : null;
  const rows = await tx
    .select({
      id: tasks.id,
      number: tasks.number,
      title: tasks.title,
      status: tasks.status,
      priority: tasks.priority,
      dueDate: tasks.dueDate,
      projectKey: projects.key,
      projectName: projects.name,
      assigneeName: displayName(assignee),
      assigneeId: tasks.assigneeId,
      reporterId: tasks.reporterId,
    })
    .from(tasks)
    .innerJoin(projects, eq(projects.id, tasks.projectId))
    .leftJoin(assignee, eq(assignee.id, tasks.assigneeId))
    .where(
      and(
        eq(projects.workspaceId, workspaceId),
        sql`${tasks.dueDate} between ${range.start}::date and ${range.end}::date`,
        viewFilter(query.view, userId),
        query.status === "open"
          ? inArray(tasks.status, [...OPEN])
          : query.status === "done"
            ? eq(tasks.status, "done")
            : undefined,
        query.priority ? eq(tasks.priority, query.priority) : undefined,
        query.label
          ? sql`exists (select 1 from public.task_labels tl where tl.task_id = ${tasks.id} and tl.label_id = ${query.label}::uuid)`
          : undefined,
        term ? or(ilike(tasks.title, term), ilike(sql`${projects.key} || '-' || ${tasks.number}`, term)) : undefined,
      ),
    )
    .orderBy(asc(tasks.dueDate), PRIORITY_ORDER, asc(projects.key), asc(tasks.number))
    .limit(CALENDAR_TASK_LIMIT + 1);
  return { rows: rows.slice(0, CALENDAR_TASK_LIMIT), capped: rows.length > CALENDAR_TASK_LIMIT };
}

export type WeekData = { overdue: TaskListRow[]; byDay: Record<string, TaskListRow[]>; doneThisWeek: number };

/**
 * "My week": my open tasks due in the week (by day), my overdue open tasks
 * (only when the week includes today), and how many I finished this week.
 */
export async function listWeekTasks(
  tx: RlsTx,
  workspaceId: string,
  userId: string,
  week: { start: string; end: string; days: string[] },
  today: string,
): Promise<WeekData> {
  const columns = {
    id: tasks.id,
    number: tasks.number,
    title: tasks.title,
    status: tasks.status,
    priority: tasks.priority,
    dueDate: tasks.dueDate,
    projectKey: projects.key,
    projectName: projects.name,
    assigneeName: displayName(assignee),
  };
  const mineOpen = and(eq(projects.workspaceId, workspaceId), eq(tasks.assigneeId, userId), inArray(tasks.status, [...OPEN]));
  const includesToday = week.start <= today && today <= week.end;
  const [due, overdue, [done]] = await Promise.all([
    tx
      .select(columns)
      .from(tasks)
      .innerJoin(projects, eq(projects.id, tasks.projectId))
      .leftJoin(assignee, eq(assignee.id, tasks.assigneeId))
      .where(and(mineOpen, sql`${tasks.dueDate} between ${week.start} and ${week.end}`))
      .orderBy(asc(tasks.dueDate), PRIORITY_ORDER, asc(tasks.createdAt))
      .limit(500),
    includesToday
      ? tx
          .select(columns)
          .from(tasks)
          .innerJoin(projects, eq(projects.id, tasks.projectId))
          .leftJoin(assignee, eq(assignee.id, tasks.assigneeId))
          .where(and(mineOpen, sql`${tasks.dueDate} < ${today}`))
          .orderBy(asc(tasks.dueDate), PRIORITY_ORDER)
          .limit(200)
      : Promise.resolve([]),
    tx
      .select({ n: sql<number>`count(*)` })
      .from(tasks)
      .innerJoin(projects, eq(projects.id, tasks.projectId))
      .where(
        and(
          eq(projects.workspaceId, workspaceId),
          eq(tasks.assigneeId, userId),
          eq(tasks.status, "done"),
          sql`${tasks.completedAt} >= ${week.start}::date and ${tasks.completedAt} < ${week.end}::date + 1`,
        ),
      ),
  ]);
  const byDay = Object.fromEntries(week.days.map((d) => [d, [] as TaskListRow[]]));
  // Overdue tasks inside this week (before today) show under Overdue, not their day.
  for (const t of due) if (!(includesToday && t.dueDate! < today)) byDay[t.dueDate!]?.push(t);
  return { overdue, byDay, doneThisWeek: Number(done?.n ?? 0) };
}

export const EXPORT_LIMIT = 10_000;

/** Every task in the workspace (up to EXPORT_LIMIT), for the admin CSV export. Runs under RLS. */
export async function exportTasks(tx: RlsTx, workspaceId: string) {
  return tx
    .select({
      key: sql<string>`${projects.key} || '-' || ${tasks.number}`,
      title: tasks.title,
      project: projects.name,
      status: tasks.status,
      priority: tasks.priority,
      assignee: displayName(assignee),
      reporter: displayName(reporter),
      dueDate: tasks.dueDate,
      createdAt: tasks.createdAt,
      completedAt: tasks.completedAt,
      // Migration 0011. "3 of 5", not "3/5", so spreadsheets don't read it as a date.
      labels: sql<string | null>`(select string_agg(l.name, ', ' order by lower(l.name))
        from public.task_labels tl join public.labels l on l.id = tl.label_id where tl.task_id = ${tasks.id})`,
      checklist: sql<string | null>`(select case when count(*) = 0 then null
        else (count(*) filter (where c.is_done))::text || ' of ' || count(*)::text end
        from public.task_checklist_items c where c.task_id = ${tasks.id})`,
    })
    .from(tasks)
    .innerJoin(projects, eq(projects.id, tasks.projectId))
    .leftJoin(assignee, eq(assignee.id, tasks.assigneeId))
    .leftJoin(reporter, eq(reporter.id, tasks.reporterId))
    .where(eq(projects.workspaceId, workspaceId))
    .orderBy(asc(projects.key), asc(tasks.number))
    .limit(EXPORT_LIMIT);
}
