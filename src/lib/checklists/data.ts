import "server-only";

import { sql } from "drizzle-orm";

import type { RlsTx } from "@/db/rls";
import { PermissionError, assertAllowed, canEditChecklist, canTickChecklist, isSubmissionLocked, type Actor, type TaskStatusValue } from "@/lib/auth/permissions";

const SHAPE_MESSAGE = "Only owners and admins can add, rename, reorder or remove checklist items.";
import { UserFacingError } from "@/lib/people/mutations";

import type { MoveDirection } from "./logic";

// Checklist items (migration 0011). Every function runs in the caller's RLS
// transaction. Each change checks the app rule first (clear message), then
// the database enforces the same rule again (private.can_edit_task) and sets
// workspace, creator, position and completion details itself.

export type ChecklistItem = {
  id: string;
  body: string;
  isDone: boolean;
  completedAt: Date | null;
  completedByName: string | null;
};

const code = (e: unknown) => {
  const x = e as { code?: string; cause?: { code?: string } };
  return x?.code ?? x?.cause?.code;
};

function translate(error: unknown): never {
  if (error instanceof PermissionError || error instanceof UserFacingError) throw error;
  switch (code(error)) {
    case "23514":
      throw new UserFacingError("A task can have at most 50 checklist items.");
    case "23503":
      throw new UserFacingError("That task doesn't exist or you can't see it.");
    case "42501":
      throw new PermissionError();
  }
  throw error;
}

/** The task (as the caller sees it, within this workspace) with what the edit rule needs. */
async function loadTask(tx: RlsTx, workspaceId: string, taskId: string) {
  const [t] = await tx.execute<{ assigneeId: string | null; reporterId: string | null }>(sql`
    select t.assignee_id as "assigneeId", t.reporter_id as "reporterId"
    from public.tasks t join public.projects p on p.id = t.project_id
    where t.id = ${taskId}::uuid and p.workspace_id = ${workspaceId}::uuid`);
  if (!t) throw new UserFacingError("That task doesn't exist or you can't see it.");
  return t;
}

/**
 * The item's task, checked against the rule for this kind of change:
 * "shape" (rename, reorder, delete) is for owners and admins; "tick" also
 * for the task's assignee (migration 0013), not while it's submitted (0024).
 */
async function loadEditableItem(tx: RlsTx, actor: Actor, workspaceId: string, itemId: string, kind: "shape" | "tick" = "shape") {
  const [row] = await tx.execute<{ taskId: string; assigneeId: string | null; reporterId: string | null; status: TaskStatusValue }>(sql`
    select c.task_id as "taskId", t.assignee_id as "assigneeId", t.reporter_id as "reporterId", t.status
    from public.task_checklist_items c join public.tasks t on t.id = c.task_id
    where c.id = ${itemId}::uuid and c.workspace_id = ${workspaceId}::uuid`);
  if (!row) throw new UserFacingError("That checklist item no longer exists.");
  if (kind === "tick" && isSubmissionLocked(actor, row)) throw new PermissionError("This task is being reviewed, so its checklist is locked until a reviewer responds.");
  if (kind === "tick") assertAllowed(canTickChecklist(actor, row), "Only the person assigned to this task, or an owner or admin, can tick its checklist.");
  else assertAllowed(canEditChecklist(actor, row), SHAPE_MESSAGE);
  return row;
}

export async function listChecklist(tx: RlsTx, workspaceId: string, taskId: string): Promise<ChecklistItem[]> {
  const rows = await tx.execute<ChecklistItem>(sql`
    select c.id, c.body, c.is_done as "isDone", c.completed_at as "completedAt",
           coalesce(nullif(btrim(u.name), ''), 'Unnamed member') as "completedByName"
    from public.task_checklist_items c
    left join public.users u on u.id = c.completed_by
    where c.task_id = ${taskId}::uuid and c.workspace_id = ${workspaceId}::uuid
    order by c.position asc, c.created_at asc`);
  return rows.map((r) => ({ ...r, completedAt: r.completedAt ? new Date(r.completedAt) : null }));
}

/** Done/total per task, for list rows and board cards. Tasks without a checklist are left out. */
export async function checklistSummaries(
  tx: RlsTx, workspaceId: string, taskIds: string[],
): Promise<Map<string, { done: number; total: number }>> {
  if (taskIds.length === 0) return new Map();
  const rows = await tx.execute<{ taskId: string; done: number; total: number }>(sql`
    select c.task_id as "taskId", count(*) filter (where c.is_done)::int as "done", count(*)::int as "total"
    from public.task_checklist_items c
    where c.workspace_id = ${workspaceId}::uuid
      and c.task_id in (${sql.join(taskIds.map((id) => sql`${id}::uuid`), sql`, `)})
    group by c.task_id`);
  return new Map(rows.map((r) => [r.taskId, { done: Number(r.done), total: Number(r.total) }]));
}

export async function addChecklistItem(tx: RlsTx, actor: Actor, workspaceId: string, taskId: string, body: string) {
  const task = await loadTask(tx, workspaceId, taskId);
  assertAllowed(canEditChecklist(actor, task), SHAPE_MESSAGE);
  try {
    const [row] = await tx.execute<{ id: string }>(sql`
      insert into public.task_checklist_items (task_id, body) values (${taskId}::uuid, ${body}) returning id`);
    return row.id;
  } catch (e) {
    translate(e);
  }
}

/** Sets (not toggles) done, so a double click can't undo itself. */
export async function setChecklistItemDone(tx: RlsTx, actor: Actor, workspaceId: string, itemId: string, done: boolean) {
  await loadEditableItem(tx, actor, workspaceId, itemId, "tick");
  try {
    const rows = await tx.execute(sql`
      update public.task_checklist_items set is_done = ${done} where id = ${itemId}::uuid returning id`);
    if (rows.length !== 1) throw new PermissionError();
  } catch (e) {
    translate(e);
  }
}

export async function renameChecklistItem(tx: RlsTx, actor: Actor, workspaceId: string, itemId: string, body: string) {
  await loadEditableItem(tx, actor, workspaceId, itemId);
  try {
    const rows = await tx.execute(sql`
      update public.task_checklist_items set body = ${body} where id = ${itemId}::uuid returning id`);
    if (rows.length !== 1) throw new PermissionError();
  } catch (e) {
    translate(e);
  }
}

export async function deleteChecklistItem(tx: RlsTx, actor: Actor, workspaceId: string, itemId: string) {
  await loadEditableItem(tx, actor, workspaceId, itemId);
  try {
    const rows = await tx.execute(sql`delete from public.task_checklist_items where id = ${itemId}::uuid returning id`);
    if (rows.length !== 1) throw new PermissionError();
  } catch (e) {
    translate(e);
  }
}

/**
 * Swap an item with its neighbour above or below. Both rows are locked in id
 * order first, so two people reordering at once queue instead of deadlocking.
 * Returns false when the item is already first/last.
 */
export async function moveChecklistItem(
  tx: RlsTx, actor: Actor, workspaceId: string, itemId: string, direction: MoveDirection,
): Promise<boolean> {
  const { taskId } = await loadEditableItem(tx, actor, workspaceId, itemId);
  const [me] = await tx.execute<{ position: number }>(sql`
    select position from public.task_checklist_items where id = ${itemId}::uuid`);
  const [other] = await tx.execute<{ id: string; position: number }>(
    direction === "up"
      ? sql`select id, position from public.task_checklist_items
            where task_id = ${taskId}::uuid and position < ${me.position} order by position desc limit 1`
      : sql`select id, position from public.task_checklist_items
            where task_id = ${taskId}::uuid and position > ${me.position} order by position asc limit 1`,
  );
  if (!other) return false;
  try {
    const locked = await tx.execute<{ id: string; position: number }>(sql`
      select id, position from public.task_checklist_items
      where id in (${itemId}::uuid, ${other.id}::uuid) order by id for update`);
    if (locked.length !== 2) throw new UserFacingError("The checklist changed. Please try again.");
    const pos = new Map(locked.map((r) => [r.id, r.position]));
    await tx.execute(sql`update public.task_checklist_items set position = ${pos.get(other.id)!} where id = ${itemId}::uuid`);
    await tx.execute(sql`update public.task_checklist_items set position = ${pos.get(itemId)!} where id = ${other.id}::uuid`);
    return true;
  } catch (e) {
    translate(e);
  }
}
