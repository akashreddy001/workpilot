import "server-only";

import { and, eq } from "drizzle-orm";
import { notFound, redirect } from "next/navigation";
import { cache } from "react";

import { db } from "@/db";
import { workspaceMembers, workspaces } from "@/db/schema";
import { getUserWorkspaces } from "@/lib/workspaces";

import { requireUser, type SessionUser } from "./dal";
import { PermissionError, hasRole, type Actor, type Role } from "./permissions";

export type WorkspaceContext = {
  user: SessionUser;
  actor: Actor;
  workspace: { id: string; name: string; slug: string };
};

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// The signed-in user's membership in one workspace, or null if they are not a
// member (or the id is malformed). Memoized per request.
export const getWorkspaceContext = cache(
  async (workspaceId: string): Promise<WorkspaceContext | null> => {
    const user = await requireUser();
    if (!UUID_RE.test(workspaceId)) return null;

    const [row] = await db
      .select({
        id: workspaces.id,
        name: workspaces.name,
        slug: workspaces.slug,
        role: workspaceMembers.role,
      })
      .from(workspaceMembers)
      .innerJoin(workspaces, eq(workspaces.id, workspaceMembers.workspaceId))
      .where(
        and(
          eq(workspaceMembers.workspaceId, workspaceId),
          eq(workspaceMembers.userId, user.id),
        ),
      )
      .limit(1);

    if (!row) return null;
    return {
      user,
      actor: { userId: user.id, role: row.role },
      workspace: { id: row.id, name: row.name, slug: row.slug },
    };
  },
);

/**
 * For pages: the user must belong to the workspace. Non-members get a 404, so
 * they can't tell whether a workspace exists.
 */
export async function requireWorkspaceMember(
  workspaceId: string,
): Promise<WorkspaceContext> {
  const ctx = await getWorkspaceContext(workspaceId);
  if (!ctx) notFound();
  return ctx;
}

/**
 * For Server Actions and admin-only pages: the user must belong to the
 * workspace with at least `minimum` role. Throws PermissionError otherwise;
 * actions should catch it and return the message to the form.
 */
export async function requireWorkspaceRole(
  workspaceId: string,
  minimum: Role,
): Promise<WorkspaceContext> {
  const ctx = await requireWorkspaceMember(workspaceId);
  if (!hasRole(ctx.actor, minimum)) {
    throw new PermissionError(
      minimum === "owner"
        ? "Only the workspace owner can do that."
        : "Only workspace admins can do that.",
    );
  }
  return ctx;
}

/**
 * Phase 1 has one workspace per user: their first membership. Sends users
 * without a workspace to onboarding.
 */
export async function requireActiveWorkspace(): Promise<WorkspaceContext> {
  const user = await requireUser();
  const [first] = await getUserWorkspaces(user.id);
  if (!first) redirect("/onboarding");
  return {
    user,
    actor: { userId: user.id, role: first.role },
    workspace: { id: first.id, name: first.name, slug: first.slug },
  };
}
