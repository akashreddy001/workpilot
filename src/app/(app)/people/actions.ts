"use server";

import { refresh } from "next/cache";
import { redirect } from "next/navigation";

import { withRls } from "@/db/rls";
import { PermissionError } from "@/lib/auth/permissions";
import { requireActiveWorkspace } from "@/lib/auth/workspace";
import {
  UserFacingError,
  changeMemberRole,
  createDepartment,
  deleteDepartment,
  removeMember,
  renameDepartment,
  setMemberStatus,
  updateMemberProfile,
} from "@/lib/people/mutations";
import {
  departmentNameSchema,
  profileSchema,
  roleChangeSchema,
  statusChangeSchema,
  uuid,
} from "@/lib/people/schemas";

export type ActionState =
  | {
      ok?: boolean;
      error?: string;
      message?: string;
      /** What the user typed, returned on errors so the form can keep it (React resets forms after submit). */
      values?: Record<string, string>;
    }
  | undefined;

/**
 * Runs a people mutation as the signed-in user (under RLS) and converts the
 * expected failures into a message for the form. Unexpected errors are logged
 * and shown generically, never with database details.
 */
async function run(
  successMessage: string,
  fn: (ctx: Awaited<ReturnType<typeof requireActiveWorkspace>>) => Promise<unknown>,
): Promise<ActionState> {
  const ctx = await requireActiveWorkspace();
  try {
    await fn(ctx);
  } catch (error) {
    if (error instanceof PermissionError || error instanceof UserFacingError) {
      return { error: error.message };
    }
    console.error("people action failed", error);
    return { error: "Something went wrong. Please try again." };
  }
  refresh();
  return { ok: true, message: successMessage };
}

const field = (fd: FormData, name: string) => String(fd.get(name) ?? "");

export async function updateProfileAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const parsed = profileSchema.safeParse({
    userId: field(fd, "userId"),
    departmentId: field(fd, "departmentId"),
    jobTitle: field(fd, "jobTitle"),
  });
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Check the form." };
  return run("Profile updated.", ({ user, actor, workspace }) =>
    withRls(user, (tx) => updateMemberProfile(tx, actor, workspace.id, parsed.data)),
  );
}

export async function changeRoleAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const parsed = roleChangeSchema.safeParse({ userId: field(fd, "userId"), role: field(fd, "role") });
  if (!parsed.success) return { error: "Choose a valid role." };
  return run("Role updated.", ({ user, actor, workspace }) =>
    withRls(user, (tx) => changeMemberRole(tx, actor, workspace.id, parsed.data)),
  );
}

export async function setStatusAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const parsed = statusChangeSchema.safeParse({ userId: field(fd, "userId"), status: field(fd, "status") });
  if (!parsed.success) return { error: "Invalid request." };
  return run(parsed.data.status === "suspended" ? "Member suspended." : "Member reactivated.", ({ user, actor, workspace }) =>
    withRls(user, (tx) => setMemberStatus(tx, actor, workspace.id, parsed.data)),
  );
}

export async function removeMemberAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const parsed = uuid.safeParse(field(fd, "userId"));
  if (!parsed.success) return { error: "Invalid request." };
  const result = await run("Member removed.", ({ user, actor, workspace }) =>
    withRls(user, (tx) => removeMember(tx, actor, workspace.id, parsed.data)),
  );
  if (result?.ok) redirect("/people");
  return result;
}

// ---------- Departments ----------

export async function createDepartmentAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const typed = field(fd, "name");
  const name = departmentNameSchema.safeParse(typed);
  if (!name.success) return { error: name.error.issues[0]?.message, values: { name: typed } };
  const result = await run(`Added "${name.data}".`, ({ user, actor, workspace }) =>
    withRls(user, (tx) => createDepartment(tx, actor, workspace.id, name.data)),
  );
  return result?.error ? { ...result, values: { name: typed } } : result;
}

export async function renameDepartmentAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const id = uuid.safeParse(field(fd, "id"));
  const name = departmentNameSchema.safeParse(field(fd, "name"));
  if (!id.success) return { error: "Invalid request." };
  if (!name.success) return { error: name.error.issues[0]?.message };
  return run("Department renamed.", ({ user, actor, workspace }) =>
    withRls(user, (tx) => renameDepartment(tx, actor, workspace.id, { id: id.data, name: name.data })),
  );
}

export async function deleteDepartmentAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const id = uuid.safeParse(field(fd, "id"));
  if (!id.success) return { error: "Invalid request." };
  return run("Department deleted.", ({ user, actor, workspace }) =>
    withRls(user, (tx) => deleteDepartment(tx, actor, workspace.id, id.data)),
  );
}
