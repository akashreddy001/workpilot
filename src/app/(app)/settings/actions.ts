"use server";

import { refresh } from "next/cache";
import { redirect } from "next/navigation";

import { withRls } from "@/db/rls";
import { removeAllWorkspaceFiles } from "@/lib/attachments/attachments";
import { PermissionError } from "@/lib/auth/permissions";
import { requireActiveWorkspace } from "@/lib/auth/workspace";
import { UserFacingError } from "@/lib/people/mutations";
import { FieldError } from "@/lib/projects/mutations";
import { fieldErrors } from "@/lib/projects/schemas";
import { deleteWorkspace, updateWorkspaceSettings } from "@/lib/settings/mutations";
import { deleteConfirmationMatches, workspaceSettingsSchema } from "@/lib/settings/schemas";
import { createClient } from "@/lib/supabase/server";

export type SettingsState =
  | {
      ok?: boolean;
      message?: string;
      error?: string;
      fieldErrors?: Record<string, string>;
      values?: Record<string, string>;
    }
  | undefined;

function failure(error: unknown, values?: Record<string, string>): SettingsState {
  if (error instanceof FieldError) return { fieldErrors: { [error.field]: error.message }, values };
  if (error instanceof PermissionError || error instanceof UserFacingError) return { error: error.message, values };
  console.error("settings action failed", error);
  return { error: "Something went wrong. Please try again.", values };
}

export async function updateSettingsAction(_prev: SettingsState, fd: FormData): Promise<SettingsState> {
  const values = { name: String(fd.get("name") ?? ""), slug: String(fd.get("slug") ?? "") };
  const parsed = workspaceSettingsSchema.safeParse(values);
  if (!parsed.success) return { fieldErrors: fieldErrors(parsed.error), values };
  const { user, actor, workspace } = await requireActiveWorkspace();
  try {
    await withRls(user, (tx) => updateWorkspaceSettings(tx, actor, workspace.id, parsed.data));
  } catch (error) {
    return failure(error, values);
  }
  refresh();
  return { ok: true, message: "Settings saved." };
}

export async function deleteWorkspaceAction(_prev: SettingsState, fd: FormData): Promise<SettingsState> {
  const typed = String(fd.get("confirmName") ?? "");
  const { user, actor, workspace } = await requireActiveWorkspace();
  // Checked on the server against the real name, not a value sent by the form.
  if (!deleteConfirmationMatches(typed, workspace.name)) {
    return { fieldErrors: { confirmName: `Type ${workspace.name} exactly to confirm.` } };
  }
  try {
    // Files first: Storage only lets owners/admins delete them while the
    // workspace (and their role in it) still exists.
    if (actor.role === "owner") await removeAllWorkspaceFiles(await createClient(), workspace.id);
    await withRls(user, (tx) => deleteWorkspace(tx, actor, workspace.id));
  } catch (error) {
    return failure(error);
  }
  // No workspace left: onboarding lets them create a new one.
  refresh(); // pages the browser kept no longer hold
  redirect("/onboarding");
}
