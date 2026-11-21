import "server-only";

import { z } from "zod";

import type { RlsTx } from "@/db/rls";
import { PermissionError, assertAllowed, canDeleteTask, type Actor } from "@/lib/auth/permissions";
import { taskObjectPaths } from "@/lib/attachments/attachments";
import { UserFacingError } from "@/lib/people/mutations";
import { FieldError } from "@/lib/projects/mutations";

import { assignTask, deleteTask, setTaskFields, setTaskStatus } from "./mutations";
import { TASK_PRIORITIES, TASK_STATUSES } from "./schemas";

/** Most tasks one bulk edit may change. */
export const BULK_LIMIT = 100;

const date = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine((v) => !Number.isNaN(Date.parse(`${v}T00:00:00Z`)) && new Date(`${v}T00:00:00Z`).toISOString().startsWith(v));

export const bulkChangeSchema = z.discriminatedUnion("field", [
  // No Done: every task is approved on its own from review (phase 2, D7).
  z.object({
    field: z.literal("status"),
    value: z.enum(TASK_STATUSES).refine((v) => v !== "done", "Tasks are completed one at a time by approving them from review."),
  }),
  z.object({ field: z.literal("assignee"), value: z.string().uuid().nullable() }),
  z.object({ field: z.literal("priority"), value: z.enum(TASK_PRIORITIES) }),
  z.object({ field: z.literal("dueDate"), value: date.nullable() }),
  z.object({ field: z.literal("delete") }),
]);
export type BulkChange = z.infer<typeof bulkChangeSchema>;

export const bulkInputSchema = z.object({
  ids: z
    .array(z.string().uuid())
    .min(1, "Select at least one task.")
    .max(BULK_LIMIT, `Select at most ${BULK_LIMIT} tasks at a time.`)
    .refine((ids) => new Set(ids).size === ids.length, "Each task can only be selected once."),
  change: bulkChangeSchema,
});

export type BulkResult = {
  updated: string[];
  skipped: { id: string; reason: string }[];
  /** Storage paths of deleted tasks' files, for the caller to remove after commit. */
  filePaths: string[];
};

/**
 * Apply one change to many tasks, in the caller's transaction. Each task goes
 * through the same function, permission check and database rules as editing
 * it on its own, inside its own savepoint: a task the person may not change
 * is skipped (with the reason) and the rest still apply. Anything unexpected
 * rolls the whole edit back. The history and notifications come from the
 * same database triggers as single edits.
 */
export async function bulkUpdateTasks(
  tx: RlsTx,
  actor: Actor,
  workspaceId: string,
  ids: string[],
  change: BulkChange,
): Promise<BulkResult> {
  if (ids.length > BULK_LIMIT) throw new UserFacingError(`Select at most ${BULK_LIMIT} tasks at a time.`);
  if (change.field === "delete") assertAllowed(canDeleteTask(actor), "Only admins can delete tasks.");
  const result: BulkResult = { updated: [], skipped: [], filePaths: [] };
  for (const id of ids) {
    try {
      await tx.transaction(async (sp) => {
        switch (change.field) {
          case "status":
            return setTaskStatus(sp, actor, workspaceId, id, change.value);
          case "assignee":
            return assignTask(sp, actor, workspaceId, id, change.value);
          case "priority":
            return setTaskFields(sp, actor, workspaceId, id, { priority: change.value });
          case "dueDate":
            return setTaskFields(sp, actor, workspaceId, id, { dueDate: change.value });
          case "delete": {
            const paths = await taskObjectPaths(sp, workspaceId, id);
            await deleteTask(sp, actor, workspaceId, id);
            result.filePaths.push(...paths);
            return;
          }
        }
      });
      result.updated.push(id);
    } catch (e) {
      if (e instanceof PermissionError || e instanceof UserFacingError || e instanceof FieldError) {
        result.skipped.push({ id, reason: e.message });
      } else {
        throw e;
      }
    }
  }
  return result;
}
