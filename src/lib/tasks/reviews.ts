import "server-only";

import { aliasedTable, and, asc, desc, eq, inArray, isNotNull, ne, sql } from "drizzle-orm";

import type { RlsTx } from "@/db/rls";
import { projects, taskReviews, tasks, users, type TaskReviewDecision } from "@/db/schema";
import type { TaskPriority, TaskStatus } from "@/lib/dashboard/logic";

// Review workflow reads (migration 0015). All run under RLS: task_reviews is
// visible exactly like its task, so everyone who can see a task sees its
// review history and feedback.

const reviewer = aliasedTable(users, "reviewer");
const assignee = aliasedTable(users, "assignee");
const displayName = (u: typeof users) => sql<string | null>`coalesce(nullif(btrim(${u.name}), ''), case when ${u.id} is not null then 'Unnamed member' end)`;

export type TaskReviewView = {
  id: string;
  decision: TaskReviewDecision;
  note: string | null;
  reviewerId: string | null;
  reviewerName: string | null;
  createdAt: Date;
};

/** A task's review decisions, newest first. */
export async function listTaskReviews(tx: RlsTx, workspaceId: string, taskId: string): Promise<TaskReviewView[]> {
  return tx
    .select({
      id: taskReviews.id,
      decision: taskReviews.decision,
      note: taskReviews.note,
      reviewerId: taskReviews.reviewerId,
      reviewerName: displayName(reviewer),
      createdAt: taskReviews.createdAt,
    })
    .from(taskReviews)
    .leftJoin(reviewer, eq(reviewer.id, taskReviews.reviewerId))
    .where(and(eq(taskReviews.workspaceId, workspaceId), eq(taskReviews.taskId, taskId)))
    .orderBy(desc(taskReviews.createdAt), desc(taskReviews.id))
    .limit(50);
}

/** A dashboard row (same shape as TaskSummary) plus review details. */
export type ReviewQueueItem = {
  id: string;
  number: number;
  title: string;
  priority: TaskPriority;
  dueDate: string | null;
  status: TaskStatus;
  projectKey: string;
  projectName: string;
  assigneeId: string | null;
  assigneeName: string | null;
  /** When it was last changed (submitted, for the review queue). */
  updatedAt: Date;
  /** Latest feedback (changes requested). */
  note: string | null;
};

/**
 * Work waiting for this reviewer: In review, assigned, and not assigned to
 * them (nobody reviews their own task). Oldest first: longest waiting on top.
 */
export async function listAwaitingReview(tx: RlsTx, workspaceId: string, reviewerId: string, limit = 8): Promise<{ items: ReviewQueueItem[]; total: number }> {
  const where = and(
    eq(projects.workspaceId, workspaceId),
    eq(tasks.status, "in_review"),
    isNotNull(tasks.assigneeId),
    ne(tasks.assigneeId, reviewerId),
  );
  const [rows, [{ n }]] = await Promise.all([
    tx
      .select({
        id: tasks.id,
        number: tasks.number,
        projectKey: projects.key,
        projectName: projects.name,
        title: tasks.title,
        priority: tasks.priority,
        dueDate: tasks.dueDate,
        status: tasks.status,
        assigneeId: tasks.assigneeId,
        assigneeName: displayName(assignee),
        updatedAt: tasks.updatedAt,
        note: sql<string | null>`null`,
      })
      .from(tasks)
      .innerJoin(projects, eq(projects.id, tasks.projectId))
      .leftJoin(assignee, eq(assignee.id, tasks.assigneeId))
      .where(where)
      .orderBy(asc(tasks.updatedAt), asc(tasks.id))
      .limit(limit),
    tx.select({ n: sql<number>`count(*)::int` }).from(tasks).innerJoin(projects, eq(projects.id, tasks.projectId)).where(where),
  ]);
  return { items: rows, total: n };
}

/**
 * This person's tasks that were sent back: open, assigned to them, and the
 * latest review on them requested changes. Newest feedback first.
 */
export async function listChangesRequested(tx: RlsTx, workspaceId: string, userId: string, limit = 8): Promise<ReviewQueueItem[]> {
  const latest = sql`(select r.decision from public.task_reviews r where r.task_id = ${tasks.id} order by r.created_at desc, r.id desc limit 1)`;
  const latestNote = sql<string | null>`(select r.note from public.task_reviews r where r.task_id = ${tasks.id} order by r.created_at desc, r.id desc limit 1)`;
  const latestAt = sql`(select max(r.created_at) from public.task_reviews r where r.task_id = ${tasks.id})`;
  return tx
    .select({
      id: tasks.id,
      number: tasks.number,
      projectKey: projects.key,
      projectName: projects.name,
      title: tasks.title,
      priority: tasks.priority,
      dueDate: tasks.dueDate,
      status: tasks.status,
      assigneeId: tasks.assigneeId,
      assigneeName: displayName(assignee),
      updatedAt: tasks.updatedAt,
      note: latestNote,
    })
    .from(tasks)
    .innerJoin(projects, eq(projects.id, tasks.projectId))
    .leftJoin(assignee, eq(assignee.id, tasks.assigneeId))
    .where(
      and(
        eq(projects.workspaceId, workspaceId),
        eq(tasks.assigneeId, userId),
        inArray(tasks.status, ["todo", "in_progress"]),
        sql`${latest} = 'rejected'`,
      ),
    )
    .orderBy(sql`${latestAt} desc`, desc(tasks.id))
    .limit(limit);
}
