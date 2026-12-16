import "server-only";

import { and, count, desc, eq, inArray, isNull, sql } from "drizzle-orm";

import { db } from "@/db";
import type { RlsTx } from "@/db/rls";
import { notifications, projects, taskComments, taskReviews, tasks, users } from "@/db/schema";

import { extractMentionIds, previewText } from "./mentions";

export type NotificationType = (typeof notifications.$inferSelect)["type"];

export type NotificationItem = {
  id: string;
  type: NotificationType;
  read: boolean;
  createdAt: Date;
  actorId: string | null;
  actorName: string | null;
  taskId: string;
  taskKey: string;
  taskTitle: string;
  dueDate: string | null;
  /** Comment preview with mentions as "@Name" (comment and mention types), or the review note (review types). */
  preview: string | null;
  commentId: string | null;
  /** The whole review note (review types). */
  note: string | null;
};

export const PAGE_SIZE = 30;

function reviewPreview(note: string | null): string | null {
  const s = note?.replace(/\s+/g, " ").trim();
  if (!s) return null;
  return s.length > 160 ? `${s.slice(0, 159)}…` : s;
}

/** Names for user ids the caller can see (users_select RLS), for rendering mentions. */
export async function namesFor(tx: RlsTx, ids: string[]): Promise<Map<string, string>> {
  if (ids.length === 0) return new Map();
  const rows = await tx
    .select({ id: users.id, name: sql<string>`coalesce(nullif(btrim(${users.name}), ''), 'Unnamed member')` })
    .from(users)
    .where(inArray(users.id, ids));
  return new Map(rows.map((r) => [r.id, r.name]));
}

/**
 * The caller's notifications in one workspace, newest first. Runs under RLS:
 * notifications_select limits rows to the caller, and the inner join on tasks
 * means a notification only shows while its task is still visible.
 */
export async function listNotifications(
  tx: RlsTx,
  userId: string,
  workspaceId: string,
  opts: { limit?: number; /** Older than this notification (its id). */ before?: string; unreadOnly?: boolean } = {},
): Promise<NotificationItem[]> {
  const rows = await tx
    .select({
      id: notifications.id,
      type: notifications.type,
      readAt: notifications.readAt,
      createdAt: notifications.createdAt,
      actorId: notifications.actorId,
      actorName: sql<string | null>`coalesce(nullif(btrim(${users.name}), ''), 'Unnamed member')`,
      taskId: tasks.id,
      taskNumber: tasks.number,
      taskTitle: tasks.title,
      projectKey: projects.key,
      dueDate: notifications.dueDate,
      commentId: notifications.commentId,
      commentBody: taskComments.body,
      reviewNote: taskReviews.note,
    })
    .from(notifications)
    .innerJoin(tasks, eq(tasks.id, notifications.taskId))
    .innerJoin(projects, eq(projects.id, tasks.projectId))
    .leftJoin(users, eq(users.id, notifications.actorId))
    .leftJoin(taskComments, eq(taskComments.id, notifications.commentId))
    .leftJoin(taskReviews, eq(taskReviews.id, notifications.reviewId))
    .where(
      and(
        eq(notifications.recipientId, userId),
        eq(notifications.workspaceId, workspaceId),
        opts.before
          ? sql`(${notifications.createdAt}, ${notifications.id}) < (select b.created_at, b.id from public.notifications b where b.id = ${opts.before}::uuid)`
          : undefined,
        opts.unreadOnly ? isNull(notifications.readAt) : undefined,
      ),
    )
    .orderBy(desc(notifications.createdAt), desc(notifications.id))
    .limit(opts.limit ?? PAGE_SIZE);

  const names = await namesFor(tx, [...new Set(rows.flatMap((r) => (r.commentBody ? extractMentionIds(r.commentBody) : [])))]);
  return rows.map((r) => ({
    id: r.id,
    type: r.type,
    read: r.readAt !== null,
    createdAt: r.createdAt,
    actorId: r.actorId,
    actorName: r.actorName,
    taskId: r.taskId,
    taskKey: `${r.projectKey}-${r.taskNumber}`,
    taskTitle: r.taskTitle,
    dueDate: r.dueDate,
    preview: r.commentBody ? previewText(r.commentBody, names) : reviewPreview(r.reviewNote),
    commentId: r.commentId,
    note: r.reviewNote?.trim() || null,
  }));
}

export async function countUnread(tx: RlsTx, userId: string, workspaceId: string): Promise<number> {
  const [row] = await tx
    .select({ n: count() })
    .from(notifications)
    .innerJoin(tasks, eq(tasks.id, notifications.taskId))
    .where(
      and(
        eq(notifications.recipientId, userId),
        eq(notifications.workspaceId, workspaceId),
        isNull(notifications.readAt),
      ),
    );
  return row?.n ?? 0;
}

/**
 * Your notifications about tasks you can no longer see (reassigned, deleted
 * from your view, or moved to another department). They're left out of the
 * list and the unread count; this says how many, so nothing vanishes
 * silently. Runs under RLS: the task check uses what you may see.
 */
export async function countHidden(tx: RlsTx, userId: string, workspaceId: string): Promise<number> {
  const [row] = await tx
    .select({ n: count() })
    .from(notifications)
    .where(
      and(
        eq(notifications.recipientId, userId),
        eq(notifications.workspaceId, workspaceId),
        sql`not exists (select 1 from public.tasks t where t.id = ${notifications.taskId})`,
      ),
    );
  return row?.n ?? 0;
}

/** Mark some (ids) or all of the caller's unread notifications as read. RLS limits it to their own. */
export async function markRead(tx: RlsTx, userId: string, workspaceId: string, ids?: string[]): Promise<number> {
  if (ids && ids.length === 0) return 0;
  const rows = await tx
    .update(notifications)
    .set({ readAt: sql`now()` })
    .where(
      and(
        eq(notifications.recipientId, userId),
        eq(notifications.workspaceId, workspaceId),
        isNull(notifications.readAt),
        ids ? inArray(notifications.id, ids) : undefined,
      ),
    )
    .returning({ id: notifications.id });
  return rows.length;
}

/** Is this task newly assigned to this person, and not opened yet? */
export async function hasUnseenAssignment(tx: RlsTx, userId: string, taskId: string): Promise<boolean> {
  const rows = await tx
    .select({ id: notifications.id })
    .from(notifications)
    .where(and(eq(notifications.recipientId, userId), eq(notifications.taskId, taskId), eq(notifications.type, "task_assigned"), isNull(notifications.readAt)))
    .limit(1);
  return rows.length > 0;
}

/** Opening a task: its "assigned to you" notification has served its purpose. */
export async function markAssignmentSeen(tx: RlsTx, userId: string, workspaceId: string, taskId: string): Promise<void> {
  await tx
    .update(notifications)
    .set({ readAt: sql`now()` })
    .where(
      and(
        eq(notifications.recipientId, userId),
        eq(notifications.workspaceId, workspaceId),
        eq(notifications.taskId, taskId),
        eq(notifications.type, "task_assigned"),
        isNull(notifications.readAt),
      ),
    );
}

/**
 * "Due soon" reminders: one per open task assigned to the user that is due
 * today or tomorrow (UTC), per due date. API callers can't insert
 * notifications, so this uses the server's privileged connection; it only
 * ever writes rows for `userId` about their own assigned tasks in a workspace
 * the caller has already confirmed they actively belong to. Idempotent
 * (unique index notifications_due_soon_once_idx).
 */
export async function syncDueSoon(userId: string, workspaceId: string, conn: typeof db = db): Promise<number> {
  const rows = await conn.execute(sql`
    insert into public.notifications (workspace_id, recipient_id, type, task_id, due_date)
    select p.workspace_id, t.assignee_id, 'task_due_soon', t.id, t.due_date
    from public.tasks t
    join public.projects p on p.id = t.project_id
    where p.workspace_id = ${workspaceId}::uuid
      and t.assignee_id = ${userId}::uuid
      and t.status in ('todo', 'in_progress', 'in_review')
      and t.due_date between current_date and current_date + 1
    on conflict (recipient_id, task_id, due_date) where type = 'task_due_soon' do nothing
    returning id`);
  return rows.length;
}

/**
 * The hourly job's version of syncDueSoon, for everyone at once: a due-soon
 * reminder for every open task due today or tomorrow (UTC), for its assignee,
 * if they can still see it (private.can_see_task: active member, not
 * suspended, task within their view). Idempotent through the same unique
 * index, so it never duplicates what syncDueSoon already created.
 */
export async function syncAllDueSoon(opts: { workspaceId?: string; conn?: typeof db } = {}): Promise<number> {
  const conn = opts.conn ?? db;
  const rows = await conn.execute(sql`
    insert into public.notifications (workspace_id, recipient_id, type, task_id, due_date)
    select p.workspace_id, t.assignee_id, 'task_due_soon', t.id, t.due_date
    from public.tasks t
    join public.projects p on p.id = t.project_id
    where t.assignee_id is not null
      and t.status in ('todo', 'in_progress', 'in_review')
      and t.due_date between current_date and current_date + 1
      ${opts.workspaceId ? sql`and p.workspace_id = ${opts.workspaceId}::uuid` : sql``}
      and private.can_see_task(t.id, t.assignee_id)
    on conflict (recipient_id, task_id, due_date) where type = 'task_due_soon' do nothing
    returning id`);
  return rows.length;
}

/** The task a notification points to, if the caller owns the notification and can still see the task. */
export async function listNotificationTarget(tx: RlsTx, userId: string, workspaceId: string, id: string): Promise<string | null> {
  const [row] = await tx
    .select({ taskId: tasks.id })
    .from(notifications)
    .innerJoin(tasks, eq(tasks.id, notifications.taskId))
    .where(and(eq(notifications.id, id), eq(notifications.recipientId, userId), eq(notifications.workspaceId, workspaceId)))
    .limit(1);
  return row?.taskId ?? null;
}
