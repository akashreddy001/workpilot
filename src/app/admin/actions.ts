"use server";

import { refresh } from "next/cache";

import { recoverOwnership, setUserSuspended, setWorkspaceSuspended } from "@/lib/admin/mutations";
import { adminReasonSchema } from "@/lib/admin/schemas";
import { PermissionError } from "@/lib/auth/permissions";
import { requireSuperAdmin } from "@/lib/auth/platform";
import { UserFacingError } from "@/lib/people/mutations";

export type AdminActionState =
  | { ok?: boolean; message?: string; error?: string; fieldErrors?: Record<string, string>; values?: Record<string, string> }
  | undefined;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const str = (fd: FormData, k: string) => String(fd.get(k) ?? "");

async function run(message: string, fd: FormData, fn: (reason: string) => Promise<void>): Promise<AdminActionState> {
  // Non-admins get a 404 here, the same as the pages.
  await requireSuperAdmin();
  const reasonRaw = str(fd, "reason");
  const reason = adminReasonSchema.safeParse(reasonRaw);
  if (!reason.success) return { fieldErrors: { reason: reason.error.issues[0].message }, values: { reason: reasonRaw } };
  try {
    await fn(reason.data);
  } catch (error) {
    if (error instanceof PermissionError || error instanceof UserFacingError) return { error: error.message, values: { reason: reasonRaw } };
    console.error("admin action failed", error);
    return { error: "Something went wrong. Nothing was changed.", values: { reason: reasonRaw } };
  }
  refresh();
  return { ok: true, message };
}

export async function workspaceSuspensionAction(_prev: AdminActionState, fd: FormData): Promise<AdminActionState> {
  const workspaceId = str(fd, "workspaceId");
  const suspend = str(fd, "suspend") === "1";
  if (!UUID_RE.test(workspaceId)) return { error: "Invalid request." };
  return run(suspend ? "Workspace suspended." : "Workspace reactivated.", fd, async (reason) => {
    const admin = await requireSuperAdmin();
    await setWorkspaceSuspended(admin, workspaceId, suspend, reason);
  });
}

export async function userSuspensionAction(_prev: AdminActionState, fd: FormData): Promise<AdminActionState> {
  const userId = str(fd, "userId");
  const suspend = str(fd, "suspend") === "1";
  if (!UUID_RE.test(userId)) return { error: "Invalid request." };
  return run(suspend ? "User suspended." : "User reactivated.", fd, async (reason) => {
    const admin = await requireSuperAdmin();
    await setUserSuspended(admin, userId, suspend, reason);
  });
}

export async function recoverOwnershipAction(_prev: AdminActionState, fd: FormData): Promise<AdminActionState> {
  const workspaceId = str(fd, "workspaceId");
  const userId = str(fd, "userId");
  if (!UUID_RE.test(workspaceId) || !UUID_RE.test(userId)) return { error: "Invalid request." };
  return run("Ownership recovered.", fd, async (reason) => {
    const admin = await requireSuperAdmin();
    await recoverOwnership(admin, workspaceId, userId, reason);
  });
}
