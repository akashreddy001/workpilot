import "server-only";

import { asc, count, eq, sql } from "drizzle-orm";

import { db } from "@/db";
import { users, workspaceMembers, workspaces } from "@/db/schema";
import type { SessionUser } from "@/lib/auth/dal";
import type { Role } from "@/lib/auth/permissions";
import {
  WORKSPACE_CREATION_CLOSED_MESSAGE,
  canCreateWorkspace,
  newWorkspacesMode,
  type NewWorkspacesMode,
} from "@/lib/security/workspace-creation";

export type WorkspaceMembership = {
  id: string;
  name: string;
  slug: string;
  role: Role;
  /** Membership active AND workspace not suspended. */
  active: boolean;
  /** Why it's inactive, if it is. */
  inactiveReason: "member_suspended" | "workspace_suspended" | null;
};

// Every workspace the user belongs to (including suspended ones, so the app
// can explain why access is blocked), oldest membership first.
export async function getUserWorkspaces(
  userId: string,
): Promise<WorkspaceMembership[]> {
  const rows = await db
    .select({
      id: workspaces.id,
      name: workspaces.name,
      slug: workspaces.slug,
      role: workspaceMembers.role,
      status: workspaceMembers.status,
      workspaceSuspendedAt: workspaces.suspendedAt,
    })
    .from(workspaceMembers)
    .innerJoin(workspaces, eq(workspaces.id, workspaceMembers.workspaceId))
    .where(eq(workspaceMembers.userId, userId))
    .orderBy(asc(workspaceMembers.joinedAt));

  return rows.map((r) => {
    const inactiveReason = r.workspaceSuspendedAt
      ? ("workspace_suspended" as const)
      : r.status !== "active"
        ? ("member_suspended" as const)
        : null;
    return {
      id: r.id,
      name: r.name,
      slug: r.slug,
      role: r.role,
      active: inactiveReason === null,
      inactiveReason,
    };
  });
}

/** True when a Super Admin has suspended this user account platform-wide. */
export async function isUserSuspended(userId: string): Promise<boolean> {
  const [row] = await db
    .select({ suspendedAt: users.suspendedAt })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);
  return Boolean(row?.suspendedAt);
}

export class SlugTakenError extends Error {
  constructor() {
    super("Workspace URL is already taken");
  }
}

/**
 * One workspace per account, safe under simultaneous requests: take this
 * per-account transaction lock before checking the account's memberships
 * and adding one. Invitation acceptance and workspace creation both use it,
 * so two requests for the same person queue instead of both succeeding
 * (found in Stage 12: two invitations accepted at once gave one account two
 * workspaces).
 */
export async function lockAccountMemberships(tx: { execute: typeof db.execute }, userId: string) {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext('workpilot:account-memberships'), hashtext(${userId}))`);
}

/** The account already belongs to a workspace (one per account). */
export class AlreadyInWorkspaceError extends Error {
  constructor() {
    super("Your account already belongs to a workspace.");
  }
}

export class WorkspaceCreationClosedError extends Error {
  constructor() {
    super(WORKSPACE_CREATION_CLOSED_MESSAGE);
  }
}

/**
 * Whether a signed-in user without a workspace may create one now (see
 * workspace-creation.ts). Counts all workspaces, so it uses the privileged
 * connection; it reveals nothing but yes/no.
 */
export async function isWorkspaceCreationOpen(mode = newWorkspacesMode()): Promise<boolean> {
  if (mode === "open") return true;
  const [row] = await db.select({ n: count() }).from(workspaces);
  return canCreateWorkspace(mode, row?.n ?? 0);
}

// Creates a workspace and makes the user its owner, in one transaction.
// In "first-only" mode the check runs inside the transaction under a lock,
// so two people signing up at once can't both create the first workspace.
export async function createWorkspaceWithOwner(
  user: SessionUser,
  input: { name: string; slug: string },
  mode: NewWorkspacesMode = newWorkspacesMode(),
) {
  try {
    return await db.transaction(async (tx) => {
      if (mode !== "open") {
        await tx.execute(sql`select pg_advisory_xact_lock(hashtext('workpilot:create-workspace'))`);
        const [row] = await tx.select({ n: count() }).from(workspaces);
        if (!canCreateWorkspace(mode, row?.n ?? 0)) throw new WorkspaceCreationClosedError();
      }

      // One workspace per account, checked under the per-account lock.
      await lockAccountMemberships(tx, user.id);
      const [mine] = await tx.select({ n: count() }).from(workspaceMembers).where(eq(workspaceMembers.userId, user.id));
      if ((mine?.n ?? 0) > 0) throw new AlreadyInWorkspaceError();

      // The sign-up trigger normally creates the profile; this covers accounts
      // created before the trigger existed.
      await tx
        .insert(users)
        .values({ id: user.id, email: user.email ?? `${user.id}@unknown.invalid` })
        .onConflictDoNothing({ target: users.id });

      const [workspace] = await tx
        .insert(workspaces)
        .values({ name: input.name, slug: input.slug })
        .returning({ id: workspaces.id, slug: workspaces.slug });

      await tx.insert(workspaceMembers).values({
        workspaceId: workspace.id,
        userId: user.id,
        role: "owner",
      });

      return workspace;
    });
  } catch (error) {
    if (isUniqueViolation(error, "workspaces_slug_unique")) {
      throw new SlugTakenError();
    }
    throw error;
  }
}

function isUniqueViolation(error: unknown, constraint: string) {
  // Drizzle wraps driver errors; the postgres error is on `cause`.
  const candidates = [error, (error as { cause?: unknown })?.cause];
  return candidates.some(
    (e) =>
      typeof e === "object" &&
      e !== null &&
      (e as { code?: string }).code === "23505" &&
      (e as { constraint_name?: string }).constraint_name === constraint,
  );
}
