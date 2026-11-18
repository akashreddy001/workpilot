import "server-only";

import { eq } from "drizzle-orm";

import type { RlsTx } from "@/db/rls";
import { workspaces } from "@/db/schema";
import {
  PermissionError,
  assertAllowed,
  canDeleteWorkspace,
  canUpdateWorkspace,
  type Actor,
} from "@/lib/auth/permissions";
import { UserFacingError } from "@/lib/people/mutations";
import { FieldError } from "@/lib/projects/mutations";

import type { WorkspaceSettingsInput } from "./schemas";

function pg(error: unknown): { code?: string; constraint?: string } {
  const e = error as { code?: string; constraint_name?: string; cause?: { code?: string; constraint_name?: string } };
  return { code: e?.code ?? e?.cause?.code, constraint: e?.constraint_name ?? e?.cause?.constraint_name };
}

function translate(error: unknown): never {
  if (error instanceof PermissionError || error instanceof UserFacingError) throw error;
  const { code, constraint } = pg(error);
  if (code === "23505" && constraint === "workspaces_slug_unique") {
    throw new FieldError("slug", "That URL is already taken. Try another one.");
  }
  if (code === "42501") throw new PermissionError();
  throw error;
}

/** Rename the workspace or change its URL (admins and owners). */
export async function updateWorkspaceSettings(
  tx: RlsTx,
  actor: Actor,
  workspaceId: string,
  input: WorkspaceSettingsInput,
) {
  assertAllowed(canUpdateWorkspace(actor), "Only workspace admins can change settings.");
  try {
    const rows = await tx
      .update(workspaces)
      .set({ name: input.name, slug: input.slug })
      .where(eq(workspaces.id, workspaceId))
      .returning({ id: workspaces.id });
    // RLS hides the row from anyone who isn't an active admin of it.
    if (rows.length !== 1) throw new PermissionError();
  } catch (e) {
    translate(e);
  }
}

/**
 * Permanently delete the workspace (owners only). Cascades to members,
 * departments, invites, projects, tasks and comments.
 */
export async function deleteWorkspace(tx: RlsTx, actor: Actor, workspaceId: string) {
  assertAllowed(canDeleteWorkspace(actor), "Only the workspace owner can delete it.");
  try {
    const rows = await tx.delete(workspaces).where(eq(workspaces.id, workspaceId)).returning({ id: workspaces.id });
    if (rows.length !== 1) throw new PermissionError();
  } catch (e) {
    translate(e);
  }
}
