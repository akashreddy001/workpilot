"use server";

import { refresh } from "next/cache";

import { withRls } from "@/db/rls";
import { PermissionError } from "@/lib/auth/permissions";
import { requireActiveWorkspace } from "@/lib/auth/workspace";
import { createLabel, deleteLabel, updateLabel } from "@/lib/labels/data";
import { labelInputSchema } from "@/lib/labels/logic";
import { UserFacingError } from "@/lib/people/mutations";
import { uuid } from "@/lib/people/schemas";

export type LabelState = { ok?: boolean; error?: string; message?: string; values?: { name?: string; color?: string } } | undefined;
type Ctx = Awaited<ReturnType<typeof requireActiveWorkspace>>;

async function run(message: string, fn: (ctx: Ctx) => Promise<unknown>): Promise<LabelState> {
  const ctx = await requireActiveWorkspace();
  try {
    await fn(ctx);
  } catch (error) {
    if (error instanceof PermissionError || error instanceof UserFacingError) return { error: error.message };
    console.error("label action failed", error);
    return { error: "Something went wrong. Please try again." };
  }
  refresh();
  return { ok: true, message };
}

const fields = (fd: FormData) => ({ name: String(fd.get("name") ?? ""), color: String(fd.get("color") ?? "gray") });

export async function createLabelAction(_prev: LabelState, fd: FormData): Promise<LabelState> {
  const values = fields(fd);
  const parsed = labelInputSchema.safeParse(values);
  if (!parsed.success) return { error: parsed.error.issues[0]?.message, values };
  const r = await run(`Created "${parsed.data.name}".`, ({ user, actor, workspace }) =>
    withRls(user, (tx) => createLabel(tx, actor, workspace.id, parsed.data)),
  );
  return r?.error ? { ...r, values } : r;
}

export async function updateLabelAction(_prev: LabelState, fd: FormData): Promise<LabelState> {
  const id = uuid.safeParse(String(fd.get("id") ?? ""));
  const values = fields(fd);
  const parsed = labelInputSchema.safeParse(values);
  if (!id.success) return { error: "Invalid request." };
  if (!parsed.success) return { error: parsed.error.issues[0]?.message, values };
  const r = await run("Label saved.", ({ user, actor, workspace }) =>
    withRls(user, (tx) => updateLabel(tx, actor, workspace.id, id.data, parsed.data)),
  );
  return r?.error ? { ...r, values } : r;
}

export async function deleteLabelAction(_prev: LabelState, fd: FormData): Promise<LabelState> {
  const id = uuid.safeParse(String(fd.get("id") ?? ""));
  if (!id.success) return { error: "Invalid request." };
  return run("Label deleted.", ({ user, actor, workspace }) => withRls(user, (tx) => deleteLabel(tx, actor, workspace.id, id.data)));
}
