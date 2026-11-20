import "server-only";

import { and, eq } from "drizzle-orm";

import type { RlsTx } from "@/db/rls";
import { projects, taskComments, tasks } from "@/db/schema";
import {
  PermissionError,
  assertAllowed,
  canAssignTask,
  canChangeTaskStatus,
  canCreateComment,
  canCreateTask,
  canDeleteComment,
  canDeleteTask,
  canUpdateComment,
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
function statusMessage(actor: Actor, task: { assigneeId: string | null }, to: Status): string {
  if (to === "done" && task.assigneeId === actor.userId) {
    return "You can't approve your own task. Submit it for review; another owner or admin completes it.";
  }
  if (task.assigneeId !== actor.userId) return "Only the person assigned to this task, or an owner or admin, can change its status.";
  if (to === "done") return "Submit the task for review; an owner or admin marks it done.";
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
