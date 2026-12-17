import "server-only";

import { and, eq, isNull } from "drizzle-orm";
import { notFound, redirect } from "next/navigation";
import { cache } from "react";

import { db } from "@/db";
import { users, workspaceMembers, workspaces } from "@/db/schema";
import { getUserWorkspaces, isUserSuspended } from "@/lib/workspaces";

import { getVerifiedClaims, requireUser, type SessionUser } from "./dal";
import { PermissionError, hasRole, type Actor, type Role } from "./permissions";

export type WorkspaceContext = {
  user: SessionUser;
  actor: Actor;
  workspace: { id: string; name: string; slug: string };
};

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// The signed-in user's ACTIVE membership in one workspace, or null. "Active"
// matches the database's private.my_role(): membership active, workspace not
// suspended, user not suspended. Memoized per request.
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
      .innerJoin(users, eq(users.id, workspaceMembers.userId))
      .where(
        and(
          eq(workspaceMembers.workspaceId, workspaceId),
          eq(workspaceMembers.userId, user.id),
          eq(workspaceMembers.status, "active"),
          isNull(workspaces.suspendedAt),
          isNull(users.suspendedAt),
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
 * Phase 1 has one workspace per user: their first ACTIVE membership.
 * - suspended account -> /suspended
 * - no memberships at all -> /onboarding
 * - memberships, but none active (suspended) -> /suspended
 */
// Memoized per request: the app layout and the page both call it.
export const requireActiveWorkspace = cache(async (): Promise<WorkspaceContext> => {
  // Looked up while the session is checked, to save waiting twice. Nothing is
  // used (or returned) until requireUser() has confirmed the session is live.
  const claims = await getVerifiedClaims();
  const lookup = claims && Promise.all([isUserSuspended(claims.sub), getUserWorkspaces(claims.sub)]);
  lookup?.catch(() => {}); // if requireUser() redirects first
  const user = await requireUser();
  const [suspended, memberships] = await (lookup || Promise.all([isUserSuspended(user.id), getUserWorkspaces(user.id)]));
  if (suspended) redirect("/suspended");
  if (memberships.length === 0) redirect("/onboarding");
  const active = memberships.find((m) => m.active);
  if (!active) redirect("/suspended");
  return {
    user,
    actor: { userId: user.id, role: active.role },
    workspace: { id: active.id, name: active.name, slug: active.slug },
  };
});
