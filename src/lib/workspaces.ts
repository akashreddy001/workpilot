import "server-only";

import { asc, eq } from "drizzle-orm";

import { db } from "@/db";
import { users, workspaceMembers, workspaces } from "@/db/schema";
import type { SessionUser } from "@/lib/auth/dal";

export type WorkspaceMembership = {
  id: string;
  name: string;
  slug: string;
  role: "owner" | "admin" | "member";
};

// Workspaces the user belongs to, oldest membership first.
export async function getUserWorkspaces(
  userId: string,
): Promise<WorkspaceMembership[]> {
  return db
    .select({
      id: workspaces.id,
      name: workspaces.name,
      slug: workspaces.slug,
      role: workspaceMembers.role,
    })
    .from(workspaceMembers)
    .innerJoin(workspaces, eq(workspaces.id, workspaceMembers.workspaceId))
    .where(eq(workspaceMembers.userId, userId))
    .orderBy(asc(workspaceMembers.joinedAt));
}

export class SlugTakenError extends Error {
  constructor() {
    super("Workspace URL is already taken");
  }
}

// Creates a workspace and makes the user its owner, in one transaction.
export async function createWorkspaceWithOwner(
  user: SessionUser,
  input: { name: string; slug: string },
) {
  try {
    return await db.transaction(async (tx) => {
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
