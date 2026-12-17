"use server";

import { refresh } from "next/cache";
import { redirect } from "next/navigation";

import { withRls } from "@/db/rls";
import { sweepWorkspaceFiles, taskObjectPaths } from "@/lib/attachments/attachments";
import { BUCKET } from "@/lib/attachments/rules";
import { PermissionError } from "@/lib/auth/permissions";
import { requireActiveWorkspace } from "@/lib/auth/workspace";
import { scheduleNotificationEmails } from "@/lib/notifications/email";
import { UserFacingError } from "@/lib/people/mutations";
import { FieldError } from "@/lib/projects/mutations";
import { fieldErrors } from "@/lib/projects/schemas";
import { createClient } from "@/lib/supabase/server";
import { bulkInputSchema, bulkUpdateTasks, type BulkResult } from "@/lib/tasks/bulk";
import {
  addComment,
  assignTask,
  createTask,
  deleteComment,
  deleteTask,
  editComment,
  reviewTask,
  setTaskFields,
  setTaskStatus,
  updateTaskDetails,
} from "@/lib/tasks/mutations";
import {
  assigneeSchema,
  commentBodySchema,
  taskCreateSchema,
  taskDetailsSchema,
  taskStatusSchema,
} from "@/lib/tasks/schemas";

export type TaskActionState =
  | {
      ok?: boolean;
      error?: string;
      message?: string;
      fieldErrors?: Record<string, string>;
      values?: Record<string, string>;
    }
  | undefined;

type Ctx = Awaited<ReturnType<typeof requireActiveWorkspace>>;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const str = (fd: FormData, k: string) => String(fd.get(k) ?? "");

function failure(error: unknown, values?: Record<string, string>): TaskActionState {
  if (error instanceof FieldError) return { fieldErrors: { [error.field]: error.message }, values };
  if (error instanceof PermissionError || error instanceof UserFacingError) return { error: error.message, values };
  console.error("task action failed", error);
  return { error: "Something went wrong. Please try again.", values };
}

/**
 * Run a mutation as the user (RLS), refresh the page on success. Any
 * notifications the change created are emailed after the response.
 */
async function run(
  message: string,
  fn: (ctx: Ctx) => Promise<unknown>,
  values?: Record<string, string>,
): Promise<TaskActionState> {
  const ctx = await requireActiveWorkspace();
  try {
    await fn(ctx);
  } catch (error) {
    return failure(error, values);
  }
  scheduleNotificationEmails();
  refresh();
  return { ok: true, message };
}

/** Create a task from the quick-create dialog, without leaving the page. */
export async function createTaskAction(_prev: TaskActionState, fd: FormData): Promise<TaskActionState> {
  const values = Object.fromEntries(
    ["projectId", "title", "description", "priority", "assigneeId", "dueDate"].map((k) => [k, str(fd, k)]),
  );
  const parsed = taskCreateSchema.safeParse(values);
  if (!parsed.success) return { fieldErrors: fieldErrors(parsed.error), values };
  return run("Task created.", ({ user, actor, workspace }) =>
    withRls(user, (tx) => createTask(tx, actor, workspace.id, parsed.data)), values);
}

export async function updateTaskDetailsAction(_prev: TaskActionState, fd: FormData): Promise<TaskActionState> {
  const taskId = str(fd, "taskId");
  const values = Object.fromEntries(["title", "description", "priority", "dueDate"].map((k) => [k, str(fd, k)]));
  if (!UUID_RE.test(taskId)) return { error: "Invalid request." };
  const parsed = taskDetailsSchema.safeParse(values);
  if (!parsed.success) return { fieldErrors: fieldErrors(parsed.error), values };
  return run("Task updated.", ({ user, actor, workspace }) =>
    withRls(user, (tx) => updateTaskDetails(tx, actor, workspace.id, taskId, parsed.data)), values);
}

export async function setTaskStatusAction(_prev: TaskActionState, fd: FormData): Promise<TaskActionState> {
  const taskId = str(fd, "taskId");
  const status = taskStatusSchema.safeParse(str(fd, "status"));
  if (!UUID_RE.test(taskId) || !status.success) return { error: "Invalid request." };
  return run("Status updated.", ({ user, actor, workspace }) =>
    withRls(user, (tx) => setTaskStatus(tx, actor, workspace.id, taskId, status.data)));
}

const REVIEW_MESSAGE = { approved: "Approved. The task is done.", rejected: "Sent back with your feedback.", reopened: "Reopened. The task is back in progress." } as const;

/**
 * Approve, request changes (feedback required) or reopen one task. There is
 * deliberately no bulk version: every task is reviewed on its own.
 */
export async function reviewTaskAction(_prev: TaskActionState, fd: FormData): Promise<TaskActionState> {
  const taskId = str(fd, "taskId");
  const decision = str(fd, "decision");
  const note = str(fd, "note");
  const returnTo = str(fd, "returnTo") || "in_progress";
  if (!UUID_RE.test(taskId) || (returnTo !== "in_progress" && returnTo !== "todo") || (decision !== "approved" && decision !== "rejected" && decision !== "reopened")) {
    return { error: "Invalid request." };
  }
  return run(REVIEW_MESSAGE[decision], ({ user, actor, workspace }) =>
    withRls(user, (tx) => reviewTask(tx, actor, workspace.id, taskId, decision, note || null, decision === "rejected" ? returnTo : null)), { note, decision, returnTo });
}

/** One field from the task panel's menus: priority or due date ("" = none). */
export async function setTaskFieldAction(taskId: string, change: { priority?: string; dueDate?: string }): Promise<TaskActionState> {
  const parsed = taskDetailsSchema.pick({ priority: true, dueDate: true }).partial().safeParse(change);
  if (!UUID_RE.test(taskId) || !parsed.success || Object.keys(change).length !== 1) return { error: "Invalid request." };
  return run("Task updated.", ({ user, actor, workspace }) =>
    withRls(user, (tx) => setTaskFields(tx, actor, workspace.id, taskId, "priority" in change ? { priority: parsed.data.priority } : { dueDate: parsed.data.dueDate ?? null })));
}

/** Board move (buttons or drag and drop): same rules as the status control. */
export async function moveTaskAction(taskId: string, status: string): Promise<{ ok: boolean; error?: string }> {
  const parsed = taskStatusSchema.safeParse(status);
  if (!UUID_RE.test(taskId) || !parsed.success) return { ok: false, error: "Invalid request." };
  const result = await run("Moved.", ({ user, actor, workspace }) =>
    withRls(user, (tx) => setTaskStatus(tx, actor, workspace.id, taskId, parsed.data)));
  return result?.error ? { ok: false, error: result.error } : { ok: true };
}

export async function assignTaskAction(_prev: TaskActionState, fd: FormData): Promise<TaskActionState> {
  const taskId = str(fd, "taskId");
  const assignee = assigneeSchema.safeParse(str(fd, "assigneeId"));
  if (!UUID_RE.test(taskId) || !assignee.success) return { error: "Invalid request." };
  return run(assignee.data ? "Assignee updated." : "Task unassigned.", ({ user, actor, workspace }) =>
    withRls(user, (tx) => assignTask(tx, actor, workspace.id, taskId, assignee.data)));
}

export async function deleteTaskAction(_prev: TaskActionState, fd: FormData): Promise<TaskActionState> {
  const taskId = str(fd, "taskId");
  const projectId = str(fd, "projectId");
  if (!UUID_RE.test(taskId) || !UUID_RE.test(projectId)) return { error: "Invalid request." };
  const { user, actor, workspace } = await requireActiveWorkspace();
  let paths: string[];
  try {
    paths = await withRls(user, async (tx) => {
      const p = await taskObjectPaths(tx, workspace.id, taskId);
      await deleteTask(tx, actor, workspace.id, taskId);
      return p;
    });
  } catch (error) {
    return failure(error);
  }
  // The task is gone; now its files (admins+ may delete any file in their
  // workspace). If Storage fails, the sweep removes them later.
  const supabase = await createClient();
  if (paths.length > 0) {
    const { data, error } = await supabase.storage.from(BUCKET).remove(paths);
    if (error || (data?.length ?? 0) < paths.length) console.error("removing a deleted task's files was incomplete", error?.message);
  }
  await sweepWorkspaceFiles(supabase, workspace.id).catch((e) => console.error("attachment sweep failed", e));
  refresh(); // pages the browser kept no longer hold
  redirect(`/projects/${projectId}`);
}

// ---------- Bulk edit (R3) ----------

export type BulkActionResult = {
  ok: boolean;
  error?: string;
  message?: string;
  updated?: string[];
  skipped?: { id: string; reason: string }[];
};

/**
 * Change status, assignee, priority or due date of up to 100 tasks, or delete
 * them (admins). Each task is checked like a single edit; refused ones are
 * skipped and named in the result.
 */
export async function bulkUpdateTasksAction(input: unknown): Promise<BulkActionResult> {
  const parsed = bulkInputSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? "Invalid request." };
  const { ids, change } = parsed.data;
  const { user, actor, workspace } = await requireActiveWorkspace();
  let result: BulkResult;
  try {
    result = await withRls(user, (tx) => bulkUpdateTasks(tx, actor, workspace.id, ids, change));
  } catch (error) {
    const f = failure(error);
    return { ok: false, error: f?.error };
  }
  if (result.filePaths.length > 0) {
    // As for a single delete: the tasks are gone, now their files; the sweep
    // catches anything Storage misses.
    const supabase = await createClient();
    const { data, error } = await supabase.storage.from(BUCKET).remove(result.filePaths);
    if (error || (data?.length ?? 0) < result.filePaths.length) console.error("removing deleted tasks' files was incomplete", error?.message);
    await sweepWorkspaceFiles(supabase, workspace.id).catch((e) => console.error("attachment sweep failed", e));
  }
  if (result.updated.length > 0) {
    scheduleNotificationEmails();
    refresh();
  }
  const n = result.updated.length;
  const verb = change.field === "delete" ? "deleted" : "updated";
  const message = `${n} ${n === 1 ? "task" : "tasks"} ${verb}${result.skipped.length ? `, ${result.skipped.length} skipped` : ""}.`;
  return { ok: n > 0, message, updated: result.updated, skipped: result.skipped, error: n === 0 ? message : undefined };
}

// ---------- Comments ----------

export async function addCommentAction(_prev: TaskActionState, fd: FormData): Promise<TaskActionState> {
  const taskId = str(fd, "taskId");
  const body = commentBodySchema.safeParse(str(fd, "body"));
  if (!UUID_RE.test(taskId)) return { error: "Invalid request." };
  if (!body.success) return { fieldErrors: { body: body.error.issues[0].message }, values: { body: str(fd, "body") } };
  return run("Comment added.", ({ user, actor, workspace }) =>
    withRls(user, (tx) => addComment(tx, actor, workspace.id, taskId, body.data)), { body: str(fd, "body") });
}

export async function editCommentAction(_prev: TaskActionState, fd: FormData): Promise<TaskActionState> {
  const commentId = str(fd, "commentId");
  const body = commentBodySchema.safeParse(str(fd, "body"));
  if (!UUID_RE.test(commentId)) return { error: "Invalid request." };
  if (!body.success) return { fieldErrors: { body: body.error.issues[0].message }, values: { body: str(fd, "body") } };
  return run("Comment updated.", ({ user, actor, workspace }) =>
    withRls(user, (tx) => editComment(tx, actor, workspace.id, commentId, body.data)), { body: str(fd, "body") });
}

export async function deleteCommentAction(_prev: TaskActionState, fd: FormData): Promise<TaskActionState> {
  const commentId = str(fd, "commentId");
  if (!UUID_RE.test(commentId)) return { error: "Invalid request." };
  return run("Comment deleted.", ({ user, actor, workspace }) =>
    withRls(user, (tx) => deleteComment(tx, actor, workspace.id, commentId)));
}
