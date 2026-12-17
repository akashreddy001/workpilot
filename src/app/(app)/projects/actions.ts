"use server";

import { refresh } from "next/cache";
import { redirect } from "next/navigation";

import { withRls } from "@/db/rls";
import { sweepWorkspaceFiles } from "@/lib/attachments/attachments";
import { PermissionError } from "@/lib/auth/permissions";
import { requireActiveWorkspace } from "@/lib/auth/workspace";
import { UserFacingError } from "@/lib/people/mutations";
import { grantProjectAccess, revokeProjectAccess } from "@/lib/projects/access";
import { FieldError, createProject, deleteProject, updateProject } from "@/lib/projects/mutations";
import { fieldErrors, projectInputSchema } from "@/lib/projects/schemas";
import { createClient } from "@/lib/supabase/server";

export type ProjectFormState =
  | {
      error?: string;
      fieldErrors?: Record<string, string>;
      /** What was submitted, so the form keeps it after an error. */
      values?: Record<string, string>;
    }
  | undefined;

const FIELDS = ["name", "key", "description", "status", "ownerId", "startDate", "dueDate", "departmentId"] as const;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function readForm(fd: FormData) {
  return Object.fromEntries(FIELDS.map((f) => [f, String(fd.get(f) ?? "")])) as Record<(typeof FIELDS)[number], string>;
}

function toState(error: unknown, values: Record<string, string>): ProjectFormState {
  if (error instanceof FieldError) return { fieldErrors: { [error.field]: error.message }, values };
  if (error instanceof PermissionError || error instanceof UserFacingError) return { error: error.message, values };
  console.error("project action failed", error);
  return { error: "Something went wrong. Please try again.", values };
}

export async function createProjectAction(_prev: ProjectFormState, fd: FormData): Promise<ProjectFormState> {
  const values = readForm(fd);
  const parsed = projectInputSchema.safeParse(values);
  if (!parsed.success) return { fieldErrors: fieldErrors(parsed.error), values };

  const { user, actor, workspace } = await requireActiveWorkspace();
  let id: string;
  try {
    id = await withRls(user, (tx) => createProject(tx, actor, workspace.id, parsed.data));
  } catch (error) {
    return toState(error, values);
  }
  refresh(); // pages the browser kept no longer hold
  redirect(`/projects/${id}`);
}

export async function updateProjectAction(_prev: ProjectFormState, fd: FormData): Promise<ProjectFormState> {
  const projectId = String(fd.get("projectId") ?? "");
  const values = readForm(fd);
  if (!UUID_RE.test(projectId)) return { error: "Invalid request.", values };
  const parsed = projectInputSchema.safeParse(values);
  if (!parsed.success) return { fieldErrors: fieldErrors(parsed.error), values };

  const { user, actor, workspace } = await requireActiveWorkspace();
  try {
    await withRls(user, (tx) => updateProject(tx, actor, workspace.id, projectId, parsed.data));
  } catch (error) {
    return toState(error, values);
  }
  refresh(); // pages the browser kept no longer hold
  redirect(`/projects/${projectId}`);
}

export type AccessState = { ok?: boolean; error?: string; message?: string } | undefined;

/** Give a manager from another department access to one project (owners/admins). */
export async function grantProjectAccessAction(_prev: AccessState, fd: FormData): Promise<AccessState> {
  const projectId = String(fd.get("projectId") ?? "");
  const userId = String(fd.get("userId") ?? "");
  if (!UUID_RE.test(projectId)) return { error: "Invalid request." };
  if (!UUID_RE.test(userId)) return { error: "Choose a manager." };
  const { user, actor, workspace } = await requireActiveWorkspace();
  try {
    await withRls(user, (tx) => grantProjectAccess(tx, actor, workspace.id, projectId, userId));
  } catch (error) {
    if (error instanceof PermissionError || error instanceof UserFacingError) return { error: error.message };
    console.error("grant access failed", error);
    return { error: "Something went wrong. Please try again." };
  }
  refresh();
  return { ok: true, message: "Access given." };
}

export async function revokeProjectAccessAction(_prev: AccessState, fd: FormData): Promise<AccessState> {
  const projectId = String(fd.get("projectId") ?? "");
  const userId = String(fd.get("userId") ?? "");
  if (!UUID_RE.test(projectId) || !UUID_RE.test(userId)) return { error: "Invalid request." };
  const { user, actor, workspace } = await requireActiveWorkspace();
  try {
    await withRls(user, (tx) => revokeProjectAccess(tx, actor, workspace.id, projectId, userId));
  } catch (error) {
    if (error instanceof PermissionError || error instanceof UserFacingError) return { error: error.message };
    console.error("revoke access failed", error);
    return { error: "Something went wrong. Please try again." };
  }
  refresh();
  return { ok: true, message: "Access removed." };
}

export async function deleteProjectAction(_prev: ProjectFormState, fd: FormData): Promise<ProjectFormState> {
  const projectId = String(fd.get("projectId") ?? "");
  const expectedKey = String(fd.get("expectedKey") ?? "");
  const typedKey = String(fd.get("confirmKey") ?? "").trim().toUpperCase();
  if (!UUID_RE.test(projectId)) return { error: "Invalid request." };
  if (typedKey !== expectedKey) return { fieldErrors: { confirmKey: `Type ${expectedKey} to confirm.` } };

  const { user, actor, workspace } = await requireActiveWorkspace();
  try {
    await withRls(user, (tx) => deleteProject(tx, actor, workspace.id, projectId));
  } catch (error) {
    return toState(error, {});
  }
  // The project's tasks (and their attachment rows) are gone; remove the files.
  await sweepWorkspaceFiles(await createClient(), workspace.id).catch((e) => console.error("attachment sweep failed", e));
  refresh(); // pages the browser kept no longer hold
  redirect("/projects");
}
