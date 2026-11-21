import "server-only";

import { and, eq, sql } from "drizzle-orm";

import type { RlsTx } from "@/db/rls";
import { projects, taskComments, tasks, type TaskReviewDecision } from "@/db/schema";
import {
  PermissionError,
  assertAllowed,
  canAssignTask,
  canChangeTaskStatus,
  canCreateComment,
  canCreateTask,
  canDeleteComment,
  canDeleteTask,
  canReopenTask,
  canReviewTask,
  canUpdateComment,
  REVIEW_FEEDBACK_MIN,
  REVIEW_NOTE_MAX,
  canUpdateTask,
  type Actor,
} from "@/lib/auth/permissions";
import { UserFacingError } from "@/lib/people/mutations";
import { FieldError } from "@/lib/projects/mutations";
import { enforceRateLimit } from "@/lib/security/rate-limit";

import { completedAtFor, type TaskCreateInput, type TaskDetailsInput } from "./schemas";

type Status = "todo" | "in_progress" | "in_review" | "done" | "cancelled";

function pg(error: unknown): { code?: string } {
  const e = error as { code?: string; cause?: { code?: string } };
  return { code: e?.code ?? e?.cause?.code };
}

/** Database errors -> messages. Codes come from the 0003/0005 triggers and RLS. */
function translate(error: unknown): never {
  if (error instanceof PermissionError || error instanceof UserFacingError) throw error;
  switch (pg(error).code) {
    case "23514": // check_task_people: assignee/reporter must be an active member
      throw new FieldError("assigneeId", "The assignee must be an active member of this workspace.");
    case "42501": // RLS, column privilege, or enforce_task_assignment
      throw new PermissionError();
  }
  throw error;
}

/** Load the task the caller can see (RLS), with what permission checks need. */
async function loadTask(tx: RlsTx, workspaceId: string, taskId: string) {
  const [task] = await tx
    .select({
      id: tasks.id,
      assigneeId: tasks.assigneeId,
      reporterId: tasks.reporterId,
      status: tasks.status,
      completedAt: tasks.completedAt,
    })
    .from(tasks)
    .innerJoin(projects, eq(projects.id, tasks.projectId))
    .where(and(eq(projects.workspaceId, workspaceId), eq(tasks.id, taskId)))
    .limit(1);
  if (!task) throw new UserFacingError("That task doesn't exist or you can't see it.");
  return task;
}

function expectOne(rows: unknown[]) {
  if (rows.length !== 1) throw new PermissionError();
}

const DEFINITION_MESSAGE = "Only owners and admins can change a task's details. You can update its progress.";

/** Why a status change was refused, in the person's terms. */
function statusMessage(actor: Actor, task: { assigneeId: string | null; status: Status }, to: Status): string {
  const admin = actor.role === "owner" || actor.role === "admin";
  if (to === "done" && task.assigneeId === actor.userId) {
    return "You can't approve your own task. Submit it for review; another owner or admin completes it.";
  }
  if (to === "done") {
    return admin
      ? "Tasks are completed by approving them. Open the task and use Approve while it's In review."
      : "Submit the task for review; an owner or admin approves it.";
  }
  if (task.status === "done") {
    return admin ? "Use Reopen on the task to reopen a completed task." : "Only owners and admins can reopen a completed task.";
  }
  if (admin && task.status === "in_review") return "To send submitted work back, use Request changes on the task and add feedback.";
  if (task.assigneeId !== actor.userId) return "Only the person assigned to this task, or an owner or admin, can change its status.";
  return "Only owners and admins can make that status change.";
}

export async function createTask(
  tx: RlsTx,
  actor: Actor,
  workspaceId: string,
  input: TaskCreateInput,
): Promise<{ id: string; number: number }> {
  assertAllowed(canCreateTask(actor), "Only owners and admins can create tasks.");
  if (input.assigneeId) assertAllowed(canAssignTask(actor), "Only owners and admins can assign tasks.");
  const [project] = await tx
    .select({ id: projects.id })
    .from(projects)
    .where(and(eq(projects.workspaceId, workspaceId), eq(projects.id, input.projectId)))
    .limit(1);
  if (!project) throw new UserFacingError("That project doesn't exist or you can't see it.");
  await enforceRateLimit(tx, "task", actor.userId);
  try {
    const [row] = await tx
      .insert(tasks)
      .values({
        projectId: input.projectId,
        title: input.title,
        description: input.description,
        priority: input.priority,
        assigneeId: input.assigneeId,
        reporterId: actor.userId,
        dueDate: input.dueDate,
      })
      .returning({ id: tasks.id, number: tasks.number });
    return row;
  } catch (e) {
    translate(e);
  }
}

export async function updateTaskDetails(
  tx: RlsTx,
  actor: Actor,
  workspaceId: string,
  taskId: string,
  input: TaskDetailsInput,
) {
  const task = await loadTask(tx, workspaceId, taskId);
  assertAllowed(canUpdateTask(actor, task), DEFINITION_MESSAGE);
  try {
    expectOne(await tx.update(tasks).set(input).where(eq(tasks.id, taskId)).returning({ id: tasks.id }));
  } catch (e) {
    translate(e);
  }
}

export async function setTaskStatus(
  tx: RlsTx,
  actor: Actor,
  workspaceId: string,
  taskId: string,
  status: Status,
) {
  const task = await loadTask(tx, workspaceId, taskId);
  if (task.status === status) return;
  assertAllowed(canChangeTaskStatus(actor, task, task.status, status), statusMessage(actor, task, status));
  try {
    expectOne(
      await tx
        .update(tasks)
        .set({ status, completedAt: completedAtFor(status, task) })
        .where(eq(tasks.id, taskId))
        .returning({ id: tasks.id }),
    );
  } catch (e) {
    translate(e);
  }
}

/** Review database errors (0015's prepare_task_review) -> messages. */
function translateReview(error: unknown): never {
  if (error instanceof PermissionError || error instanceof UserFacingError) throw error;
  const e = error as { code?: string; message?: string; cause?: { code?: string; message?: string } };
  const code = e?.code ?? e?.cause?.code;
  const message = e?.cause?.message ?? e?.message ?? "";
  if (code === "23514") {
    if (/feedback/i.test(message)) throw new FieldError("note", "Add feedback explaining what needs to change.");
    if (/Assign the task/.test(message)) throw new UserFacingError("Assign the task before reviewing it.");
    if (/completed task/.test(message)) throw new UserFacingError("Only a completed task can be reopened.");
    if (/in review/.test(message)) throw new UserFacingError("This task is no longer waiting for review. Refresh to see its current status.");
    throw new FieldError("note", "Feedback must be 2,000 characters or fewer.");
  }
  if (code === "42501") {
    if (/assigned to you/.test(message)) throw new PermissionError("You can't review a task assigned to you. Another owner or admin must review it.");
    throw new PermissionError("Only owners and admins can review tasks.");
  }
  throw error;
}

/**
 * Record a review decision. Approve (In review -> Done), request changes
 * (In review -> In progress, feedback required) or reopen (Done -> In
 * progress). The database checks the same rules again, locks the task,
 * records who and when, moves the task, writes history and notifies the
 * assignee. One task at a time: there is no bulk approval.
 */
export async function reviewTask(
  tx: RlsTx,
  actor: Actor,
  workspaceId: string,
  taskId: string,
  decision: TaskReviewDecision,
  note: string | null,
): Promise<{ id: string }> {
  const task = await loadTask(tx, workspaceId, taskId);
  const text = note?.trim() ? note.trim() : null;
  if (decision === "reopened") {
    assertAllowed(
      canReopenTask(actor, task),
      actor.role === "owner" || actor.role === "admin" ? "Only a completed task can be reopened." : "Only owners and admins can reopen a completed task.",
    );
  } else {
    if (task.assigneeId !== null && task.assigneeId === actor.userId && (actor.role === "owner" || actor.role === "admin")) {
      throw new PermissionError("You can't review a task assigned to you. Another owner or admin must review it.");
    }
    if (actor.role !== "owner" && actor.role !== "admin") throw new PermissionError("Only owners and admins can approve or send back tasks.");
    if (task.status !== "in_review") throw new UserFacingError("This task is no longer waiting for review. Refresh to see its current status.");
    if (!task.assigneeId) throw new UserFacingError("Assign the task before reviewing it.");
    assertAllowed(canReviewTask(actor, task), "Only owners and admins can approve or send back tasks.");
  }
  if (decision === "rejected" && (!text || text.length < REVIEW_FEEDBACK_MIN)) {
    throw new FieldError("note", "Add feedback explaining what needs to change.");
  }
  if (text && text.length > REVIEW_NOTE_MAX) throw new FieldError("note", "Feedback must be 2,000 characters or fewer.");
  try {
    // Only task, decision and note are granted (the database fills in the rest),
    // so list exactly those columns rather than letting the ORM send defaults.
    const rows = await tx.execute<{ id: string }>(
      sql`insert into public.task_reviews (task_id, decision, note) values (${taskId}, ${decision}, ${text}) returning id`,
    );
    return { id: rows[0].id };
  } catch (e) {
    translateReview(e);
  }
}

/** Change only the priority and/or due date (bulk edit). Same rule as editing the details. */
export async function setTaskFields(
  tx: RlsTx,
  actor: Actor,
  workspaceId: string,
  taskId: string,
  fields: { priority?: TaskDetailsInput["priority"]; dueDate?: string | null },
) {
  const task = await loadTask(tx, workspaceId, taskId);
  assertAllowed(canUpdateTask(actor, task), DEFINITION_MESSAGE);
  try {
    expectOne(await tx.update(tasks).set(fields).where(eq(tasks.id, taskId)).returning({ id: tasks.id }));
  } catch (e) {
    translate(e);
  }
}

/** Assign, reassign or unassign: owners and admins only. */
export async function assignTask(
  tx: RlsTx,
  actor: Actor,
  workspaceId: string,
  taskId: string,
  assigneeId: string | null,
) {
  const task = await loadTask(tx, workspaceId, taskId);
  if (task.assigneeId === assigneeId) return;
  assertAllowed(canAssignTask(actor, task, assigneeId), "Only owners and admins can assign tasks.");
  try {
    expectOne(await tx.update(tasks).set({ assigneeId }).where(eq(tasks.id, taskId)).returning({ id: tasks.id }));
  } catch (e) {
    translate(e);
  }
}

export async function deleteTask(tx: RlsTx, actor: Actor, workspaceId: string, taskId: string) {
  assertAllowed(canDeleteTask(actor), "Only admins can delete tasks.");
  await loadTask(tx, workspaceId, taskId);
  try {
    expectOne(await tx.delete(tasks).where(eq(tasks.id, taskId)).returning({ id: tasks.id }));
  } catch (e) {
    translate(e);
  }
}

// ---------- Comments ----------

export async function addComment(tx: RlsTx, actor: Actor, workspaceId: string, taskId: string, body: string) {
  assertAllowed(canCreateComment(actor));
  await loadTask(tx, workspaceId, taskId);
  await enforceRateLimit(tx, "comment", actor.userId);
  try {
    const [row] = await tx
      .insert(taskComments)
      .values({ taskId, authorId: actor.userId, body })
      .returning({ id: taskComments.id });
    return row.id;
  } catch (e) {
    translate(e);
  }
}

async function loadComment(tx: RlsTx, workspaceId: string, commentId: string) {
  const [c] = await tx
    .select({ id: taskComments.id, authorId: taskComments.authorId })
    .from(taskComments)
    .innerJoin(tasks, eq(tasks.id, taskComments.taskId))
    .innerJoin(projects, eq(projects.id, tasks.projectId))
    .where(and(eq(projects.workspaceId, workspaceId), eq(taskComments.id, commentId)))
    .limit(1);
  if (!c) throw new UserFacingError("That comment doesn't exist.");
  return c;
}

export async function editComment(tx: RlsTx, actor: Actor, workspaceId: string, commentId: string, body: string) {
  const c = await loadComment(tx, workspaceId, commentId);
  assertAllowed(canUpdateComment(actor, c), "You can only edit your own comments.");
  try {
    expectOne(await tx.update(taskComments).set({ body }).where(eq(taskComments.id, commentId)).returning({ id: taskComments.id }));
  } catch (e) {
    translate(e);
  }
}

export async function deleteComment(tx: RlsTx, actor: Actor, workspaceId: string, commentId: string) {
  const c = await loadComment(tx, workspaceId, commentId);
  assertAllowed(canDeleteComment(actor, c), "You can only delete your own comments.");
  try {
    expectOne(await tx.delete(taskComments).where(eq(taskComments.id, commentId)).returning({ id: taskComments.id }));
  } catch (e) {
    translate(e);
  }
}
