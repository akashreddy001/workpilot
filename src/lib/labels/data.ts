import "server-only";

import { sql } from "drizzle-orm";

import type { RlsTx } from "@/db/rls";
import { PermissionError, assertAllowed, canLabelTask, canManageLabels, type Actor } from "@/lib/auth/permissions";
import { UserFacingError } from "@/lib/people/mutations";

import type { Label, LabelColor, LabelInput } from "./logic";

// Workspace labels and labels on tasks (migration 0011). Every function runs
// in the caller's RLS transaction; app rules first (clear messages), then the
// database enforces them again. The composite foreign key keeps a task's
// labels in the task's own workspace.

const code = (e: unknown) => {
  const x = e as { code?: string; cause?: { code?: string }; message?: string };
  return { code: x?.code ?? x?.cause?.code, message: x?.message ?? "" };
};

function translate(error: unknown, context: "label" | "task-label"): never {
  if (error instanceof PermissionError || error instanceof UserFacingError) throw error;
  const { code: c, message } = code(error);
  switch (c) {
    case "23505":
      throw new UserFacingError(context === "label" ? "A label with that name already exists." : "That label is already on this task.");
    case "23514":
      if (/at most 10 labels/.test(message)) throw new UserFacingError("A task can have at most 10 labels.");
      if (/at most 100 labels/.test(message)) throw new UserFacingError("A workspace can have at most 100 labels.");
      throw new UserFacingError("Choose a name of 1 to 40 characters and one of the listed colours.");
    case "23503":
      throw new UserFacingError("That label no longer exists.");
    case "42501":
      throw new PermissionError();
  }
  throw error;
}

export type LabelWithUsage = Label & { tasks: number };

/** The workspace's labels, A to Z, with how many tasks use each. */
export async function listLabels(tx: RlsTx, workspaceId: string): Promise<LabelWithUsage[]> {
  const rows = await tx.execute<{ id: string; name: string; color: LabelColor; tasks: number }>(sql`
    select l.id, l.name, l.color, count(tl.task_id)::int as "tasks"
    from public.labels l
    left join public.task_labels tl on tl.label_id = l.id
    where l.workspace_id = ${workspaceId}::uuid
    group by l.id
    order by lower(l.name) asc
    limit 500`);
  return rows.map((r) => ({ ...r, tasks: Number(r.tasks) }));
}

/** Labels per task (A to Z), for list rows, board cards and the task page. */
export async function labelsForTasks(tx: RlsTx, workspaceId: string, taskIds: string[]): Promise<Map<string, Label[]>> {
  if (taskIds.length === 0) return new Map();
  const rows = await tx.execute<{ taskId: string; id: string; name: string; color: LabelColor }>(sql`
    select tl.task_id as "taskId", l.id, l.name, l.color
    from public.task_labels tl join public.labels l on l.id = tl.label_id
    where tl.workspace_id = ${workspaceId}::uuid
      and tl.task_id in (${sql.join(taskIds.map((id) => sql`${id}::uuid`), sql`, `)})
    order by lower(l.name) asc`);
  const map = new Map<string, Label[]>();
  for (const r of rows) {
    const list = map.get(r.taskId) ?? [];
    list.push({ id: r.id, name: r.name, color: r.color });
    map.set(r.taskId, list);
  }
  return map;
}

export async function createLabel(tx: RlsTx, actor: Actor, workspaceId: string, input: LabelInput): Promise<string> {
  assertAllowed(canManageLabels(actor), "Only managers, admins and owners can manage labels.");
  try {
    const [row] = await tx.execute<{ id: string }>(sql`
      insert into public.labels (workspace_id, name, color) values (${workspaceId}::uuid, ${input.name}, ${input.color}) returning id`);
    return row.id;
  } catch (e) {
    translate(e, "label");
  }
}

export async function updateLabel(tx: RlsTx, actor: Actor, workspaceId: string, id: string, input: LabelInput) {
  assertAllowed(canManageLabels(actor), "Only managers, admins and owners can manage labels.");
  try {
    const rows = await tx.execute(sql`
      update public.labels set name = ${input.name}, color = ${input.color}
      where id = ${id}::uuid and workspace_id = ${workspaceId}::uuid returning id`);
    if (rows.length !== 1) throw new UserFacingError("That label no longer exists.");
  } catch (e) {
    translate(e, "label");
  }
}

/** Deleting a label removes it from every task (the tasks themselves stay). */
export async function deleteLabel(tx: RlsTx, actor: Actor, workspaceId: string, id: string) {
  assertAllowed(canManageLabels(actor), "Only managers, admins and owners can manage labels.");
  try {
    const rows = await tx.execute(sql`
      delete from public.labels where id = ${id}::uuid and workspace_id = ${workspaceId}::uuid returning id`);
    if (rows.length !== 1) throw new UserFacingError("That label no longer exists.");
  } catch (e) {
    translate(e, "label");
  }
}

async function loadTaskRef(tx: RlsTx, workspaceId: string, taskId: string) {
  const [t] = await tx.execute<{ assigneeId: string | null; reporterId: string | null }>(sql`
    select t.assignee_id as "assigneeId", t.reporter_id as "reporterId"
    from public.tasks t join public.projects p on p.id = t.project_id
    where t.id = ${taskId}::uuid and p.workspace_id = ${workspaceId}::uuid`);
  if (!t) throw new UserFacingError("That task doesn't exist or you can't see it.");
  return t;
}

/** Put a label on a task, or take it off. Adding one that's already there is a no-op. */
export async function setTaskLabel(
  tx: RlsTx, actor: Actor, workspaceId: string, taskId: string, labelId: string, on: boolean,
) {
  const task = await loadTaskRef(tx, workspaceId, taskId);
  assertAllowed(canLabelTask(actor, task), "Only the assignee, the reporter, or a manager can change this task's labels.");
  try {
    if (on) {
      await tx.execute(sql`
        insert into public.task_labels (task_id, label_id) values (${taskId}::uuid, ${labelId}::uuid)
        on conflict (task_id, label_id) do nothing`);
    } else {
      await tx.execute(sql`delete from public.task_labels where task_id = ${taskId}::uuid and label_id = ${labelId}::uuid`);
    }
  } catch (e) {
    translate(e, "task-label");
  }
}
