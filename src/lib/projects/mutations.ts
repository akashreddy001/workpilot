import "server-only";

import { and, eq } from "drizzle-orm";

import type { RlsTx } from "@/db/rls";
import { projects } from "@/db/schema";
import {
  PermissionError,
  assertAllowed,
  canCreateProject,
  canDeleteProject,
  canUpdateProject,
  type Actor,
} from "@/lib/auth/permissions";
import { UserFacingError } from "@/lib/people/mutations";

import type { ProjectInput } from "./schemas";

/** Field-specific failure (shown next to that field in the form). */
export class FieldError extends UserFacingError {
  constructor(
    public field: string,
    message: string,
  ) {
    super(message);
    this.name = "FieldError";
  }
}

function pgError(error: unknown): { code?: string; constraint?: string } {
  const e = error as { code?: string; constraint_name?: string; cause?: { code?: string; constraint_name?: string } };
  return { code: e?.code ?? e?.cause?.code, constraint: e?.constraint_name ?? e?.cause?.constraint_name };
}

function translate(error: unknown): never {
  if (error instanceof PermissionError || error instanceof UserFacingError) throw error;
  const { code, constraint } = pgError(error);
  if (code === "23505" && constraint === "projects_workspace_key_idx") {
    throw new FieldError("key", "Another project already uses this key.");
  }
  if (code === "23503" && constraint === "projects_department_same_ws_fk") {
    throw new FieldError("departmentId", "Choose a department of this workspace.");
  }
  if (code === "23514") {
    // check_project_owner trigger
    throw new FieldError("ownerId", "The owner must be an active member of this workspace.");
  }
  if (code === "42501") throw new PermissionError();
  throw error;
}

export async function createProject(
  tx: RlsTx,
  actor: Actor,
  workspaceId: string,
  input: ProjectInput,
): Promise<string> {
  assertAllowed(canCreateProject(actor), "Only owners and admins can create projects.");
  try {
    const [row] = await tx
      .insert(projects)
      .values({ workspaceId, ...input })
      .returning({ id: projects.id });
    return row.id;
  } catch (e) {
    translate(e);
  }
}

export async function updateProject(
  tx: RlsTx,
  actor: Actor,
  workspaceId: string,
  projectId: string,
  input: ProjectInput,
): Promise<void> {
  assertAllowed(canUpdateProject(actor), "Only owners and admins can edit projects.");
  try {
    const rows = await tx
      .update(projects)
      .set(input)
      .where(and(eq(projects.workspaceId, workspaceId), eq(projects.id, projectId)))
      .returning({ id: projects.id });
    if (rows.length !== 1) throw new UserFacingError("That project doesn't exist or you can't edit it.");
  } catch (e) {
    translate(e);
  }
}

/** Deletes the project and (by cascade) its tasks and comments. */
export async function deleteProject(
  tx: RlsTx,
  actor: Actor,
  workspaceId: string,
  projectId: string,
): Promise<void> {
  assertAllowed(canDeleteProject(actor), "Only owners and admins can delete projects.");
  try {
    const rows = await tx
      .delete(projects)
      .where(and(eq(projects.workspaceId, workspaceId), eq(projects.id, projectId)))
      .returning({ id: projects.id });
    if (rows.length !== 1) throw new UserFacingError("That project doesn't exist or you can't delete it.");
  } catch (e) {
    translate(e);
  }
}
