import "server-only";

import { aliasedTable, and, asc, desc, eq, ilike, inArray, isNull, or, sql } from "drizzle-orm";

import type { RlsTx } from "@/db/rls";
import { projects, taskComments, tasks, users } from "@/db/schema";
import type { TaskPriority, TaskStatus } from "@/lib/dashboard/logic";
import { escapeLike } from "@/lib/people/schemas";

import type { TaskListQuery } from "./schemas";

export const TASK_PAGE_SIZE = 25;

const assignee = aliasedTable(users, "assignee");
const reporter = aliasedTable(users, "reporter");
const displayName = (u: typeof users) => sql<string | null>`coalesce(nullif(${u.name}, ''), ${u.email})`;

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

/** The /tasks list: mine, reported by me, unassigned, or all; with filters and paging. */
export async function listTasks(
  tx: RlsTx,
  workspaceId: string,
  userId: string,
  query: TaskListQuery,
): Promise<{ rows: TaskListRow[]; total: number }> {
  const term = query.q ? `%${escapeLike(query.q)}%` : null;
  const where = and(
    eq(projects.workspaceId, workspaceId),
    query.view === "mine"
      ? eq(tasks.assigneeId, userId)
      : query.view === "reported"
        ? eq(tasks.reporterId, userId)
        : query.view === "unassigned"
          ? isNull(tasks.assigneeId)
          : undefined,
    query.status === "open"
      ? inArray(tasks.status, [...OPEN])
      : query.status === "done"
        ? eq(tasks.status, "done")
        : undefined,
    query.priority ? eq(tasks.priority, query.priority) : undefined,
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
