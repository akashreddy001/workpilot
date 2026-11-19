"use server";

import { refresh } from "next/cache";

import { withRls } from "@/db/rls";
import { PermissionError } from "@/lib/auth/permissions";
import { requireActiveWorkspace } from "@/lib/auth/workspace";
import {
  addChecklistItem,
  deleteChecklistItem,
  moveChecklistItem,
  renameChecklistItem,
  setChecklistItemDone,
} from "@/lib/checklists/data";
import { checklistBodySchema, moveDirectionSchema } from "@/lib/checklists/logic";
import { setTaskLabel } from "@/lib/labels/data";
import { UserFacingError } from "@/lib/people/mutations";
import { uuid } from "@/lib/people/schemas";

// Checklist and task-label actions. Inputs are validated here; the app rule
// is checked in lib (clear messages) and again by the database.

export type ChecklistState = { ok?: boolean; error?: string; values?: { body?: string } } | undefined;
type Ctx = Awaited<ReturnType<typeof requireActiveWorkspace>>;

async function run(fn: (ctx: Ctx) => Promise<unknown>): Promise<ChecklistState> {
  const ctx = await requireActiveWorkspace();
  try {
    await fn(ctx);
  } catch (error) {
    if (error instanceof PermissionError || error instanceof UserFacingError) return { error: error.message };
    console.error("checklist action failed", error);
    return { error: "Something went wrong. Please try again." };
  }
  refresh();
  return { ok: true };
}

const bad = { error: "Invalid request." } as const;

export async function addChecklistItemAction(_prev: ChecklistState, fd: FormData): Promise<ChecklistState> {
  const taskId = uuid.safeParse(String(fd.get("taskId") ?? ""));
  const typed = String(fd.get("body") ?? "");
  const body = checklistBodySchema.safeParse(typed);
  if (!taskId.success) return bad;
  if (!body.success) return { error: body.error.issues[0]?.message, values: { body: typed } };
  const result = await run(({ user, actor, workspace }) =>
    withRls(user, (tx) => addChecklistItem(tx, actor, workspace.id, taskId.data, body.data)),
  );
  return result?.error ? { ...result, values: { body: typed } } : result;
}

export async function setChecklistItemDoneAction(itemId: string, done: boolean): Promise<ChecklistState> {
  const id = uuid.safeParse(itemId);
  if (!id.success || typeof done !== "boolean") return bad;
  return run(({ user, actor, workspace }) => withRls(user, (tx) => setChecklistItemDone(tx, actor, workspace.id, id.data, done)));
}

export async function renameChecklistItemAction(itemId: string, body: string): Promise<ChecklistState> {
  const id = uuid.safeParse(itemId);
  const parsed = checklistBodySchema.safeParse(String(body ?? ""));
  if (!id.success) return bad;
  if (!parsed.success) return { error: parsed.error.issues[0]?.message };
  return run(({ user, actor, workspace }) => withRls(user, (tx) => renameChecklistItem(tx, actor, workspace.id, id.data, parsed.data)));
}

export async function deleteChecklistItemAction(itemId: string): Promise<ChecklistState> {
  const id = uuid.safeParse(itemId);
  if (!id.success) return bad;
  return run(({ user, actor, workspace }) => withRls(user, (tx) => deleteChecklistItem(tx, actor, workspace.id, id.data)));
}

export async function moveChecklistItemAction(itemId: string, direction: string): Promise<ChecklistState> {
  const id = uuid.safeParse(itemId);
  const dir = moveDirectionSchema.safeParse(direction);
  if (!id.success || !dir.success) return bad;
  return run(({ user, actor, workspace }) => withRls(user, (tx) => moveChecklistItem(tx, actor, workspace.id, id.data, dir.data)));
}

export async function setTaskLabelAction(taskId: string, labelId: string, on: boolean): Promise<ChecklistState> {
  const t = uuid.safeParse(taskId);
  const l = uuid.safeParse(labelId);
  if (!t.success || !l.success || typeof on !== "boolean") return bad;
  return run(({ user, actor, workspace }) => withRls(user, (tx) => setTaskLabel(tx, actor, workspace.id, t.data, l.data, on)));
}
