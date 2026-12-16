import "server-only";

import { aliasedTable, and, desc, eq, sql } from "drizzle-orm";

import type { RlsTx } from "@/db/rls";
import { activityLog, taskReviews, users, type TaskReviewDecision, type TaskReviewReturn } from "@/db/schema";

// Review workflow reads (migration 0015). All run under RLS: task_reviews is
// visible exactly like its task, so everyone who can see a task sees its
// review history and feedback.

const reviewer = aliasedTable(users, "reviewer");

const displayName = (u: typeof users) => sql<string | null>`coalesce(nullif(btrim(${u.name}), ''), case when ${u.id} is not null then 'Unnamed member' end)`;

export type TaskReviewView = {
  id: string;
  decision: TaskReviewDecision;
  /** Where requested changes sent it (null: In progress). */
  returnTo: TaskReviewReturn | null;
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
      returnTo: taskReviews.returnTo,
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

/** When a task was submitted for review and by whom, newest first (from its activity). */
export async function listSubmissions(tx: RlsTx, taskId: string): Promise<{ id: number; actorId: string | null; name: string | null; createdAt: Date }[]> {
  return tx
    .select({ id: activityLog.id, actorId: activityLog.actorId, name: displayName(reviewer), createdAt: activityLog.createdAt })
    .from(activityLog)
    .leftJoin(reviewer, eq(reviewer.id, activityLog.actorId))
    .where(and(eq(activityLog.taskId, taskId), eq(activityLog.action, "task_status_changed"), sql`${activityLog.details} ->> 'to' = 'in_review'`))
    .orderBy(desc(activityLog.createdAt), desc(activityLog.id))
    .limit(50);
}
