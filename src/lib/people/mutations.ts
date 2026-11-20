import "server-only";

import { and, eq, sql } from "drizzle-orm";

import type { RlsTx } from "@/db/rls";
import { departments, workspaceMembers } from "@/db/schema";
import {
  PermissionError,
  assertAllowed,
  canChangeMemberRole,
  canEditMemberProfile,
  canManageDepartments,
  canRemoveMember,
  canSetMemberStatus,
  type Actor,
  type Role,
} from "@/lib/auth/permissions";

// Member and department changes. Each one:
//   1. checks the app permission rule (clear error message), then
//   2. writes through the caller's RLS transaction (the database enforces the
//      same rules again, plus triggers such as "keep an owner").

/** A failure that is safe to show to the user. */
export class UserFacingError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UserFacingError";
  }
}

function pgCode(error: unknown): string | undefined {
  const e = error as { code?: string; cause?: { code?: string } };
  return e?.code ?? e?.cause?.code;
}

/** Translate database errors into messages; rethrow anything unexpected. */
function translate(error: unknown, context: "member" | "department"): never {
  if (error instanceof PermissionError || error instanceof UserFacingError) throw error;
  switch (pgCode(error)) {
    case "23514": // check_violation (keep_an_owner trigger, length checks)
      throw new UserFacingError(
        context === "member"
          ? "A workspace must keep at least one active owner."
          : "That department name isn't allowed.",
      );
    case "23505": // unique_violation
      throw new UserFacingError("A department with that name already exists.");
    case "23503": // foreign_key_violation (department from another workspace)
      throw new UserFacingError("That department doesn't exist in this workspace.");
    case "42501": // RLS / privilege
      throw new PermissionError();
  }
  throw error;
}

async function loadTarget(tx: RlsTx, workspaceId: string, userId: string) {
  const [target] = await tx
    .select({ userId: workspaceMembers.userId, role: workspaceMembers.role, status: workspaceMembers.status })
    .from(workspaceMembers)
    .where(and(eq(workspaceMembers.workspaceId, workspaceId), eq(workspaceMembers.userId, userId)))
    .limit(1);
  if (!target) throw new UserFacingError("That person isn't a member of this workspace.");
  return target;
}

/** Update a row and insist that exactly one row changed (RLS hides rows silently). */
function expectOne(rows: unknown[]) {
  if (rows.length !== 1) throw new PermissionError();
}

export async function updateMemberProfile(
  tx: RlsTx,
  actor: Actor,
  workspaceId: string,
  input: { userId: string; departmentId: string | null; jobTitle: string | null },
) {
  const target = await loadTarget(tx, workspaceId, input.userId);
  assertAllowed(
    canEditMemberProfile(actor, target),
    actor.userId === target.userId
      ? "You can't change your own department or title. An owner can."
      : "Only an owner can change an admin's or owner's profile; admins edit managers and employees.",
  );
  try {
    expectOne(
      await tx
        .update(workspaceMembers)
        .set({ departmentId: input.departmentId, jobTitle: input.jobTitle })
        .where(and(eq(workspaceMembers.workspaceId, workspaceId), eq(workspaceMembers.userId, input.userId)))
        .returning({ userId: workspaceMembers.userId }),
    );
  } catch (e) {
    translate(e, "member");
  }
}

export async function changeMemberRole(
  tx: RlsTx,
  actor: Actor,
  workspaceId: string,
  input: { userId: string; role: Role },
) {
  const target = await loadTarget(tx, workspaceId, input.userId);
  if (target.role === input.role) return;
  // An owner must be able to act: a suspended member can't be made owner.
  if (input.role === "owner" && target.status !== "active") {
    throw new UserFacingError("Reactivate them before making them an owner.");
  }
  assertAllowed(
    canChangeMemberRole(actor, target, input.role),
    actor.userId === target.userId
      ? "You can't change your own role."
      : target.role === "owner" || input.role === "owner"
        ? "Only an owner can grant or change the owner role."
        : "Only workspace admins can change roles.",
  );
  try {
    expectOne(
      await tx
        .update(workspaceMembers)
        .set({ role: input.role })
        .where(and(eq(workspaceMembers.workspaceId, workspaceId), eq(workspaceMembers.userId, input.userId)))
        .returning({ userId: workspaceMembers.userId }),
    );
  } catch (e) {
    translate(e, "member");
  }
}

export async function setMemberStatus(
  tx: RlsTx,
  actor: Actor,
  workspaceId: string,
  input: { userId: string; status: "active" | "suspended" },
) {
  const target = await loadTarget(tx, workspaceId, input.userId);
  if (target.status === input.status) return;
  assertAllowed(
    canSetMemberStatus(actor, target),
    actor.userId === target.userId
      ? "You can't suspend yourself."
      : target.role === "owner"
        ? "Only an owner can suspend another owner."
        : "Only workspace admins can suspend members.",
  );
  try {
    expectOne(
      await tx
        .update(workspaceMembers)
        .set({ status: input.status })
        .where(and(eq(workspaceMembers.workspaceId, workspaceId), eq(workspaceMembers.userId, input.userId)))
        .returning({ userId: workspaceMembers.userId }),
    );
  } catch (e) {
    translate(e, "member");
  }
}

export async function removeMember(
  tx: RlsTx,
  actor: Actor,
  workspaceId: string,
  userId: string,
) {
  const target = await loadTarget(tx, workspaceId, userId);
  assertAllowed(
    canRemoveMember(actor, target),
    target.role === "owner"
      ? actor.userId === target.userId
        ? "Owners can't leave. Make another member an owner first; they can then change your role, and you can leave."
        : "Only an owner can remove another owner."
      : "Only workspace admins can remove members.",
  );
  try {
    expectOne(
      await tx
        .delete(workspaceMembers)
        .where(and(eq(workspaceMembers.workspaceId, workspaceId), eq(workspaceMembers.userId, userId)))
        .returning({ userId: workspaceMembers.userId }),
    );
  } catch (e) {
    translate(e, "member");
  }
}

/**
 * Step down from owner to admin, yourself (migration 0010). The database
 * function acts only on the caller's own row and refuses unless another
 * active owner remains, checked under a per-workspace lock.
 */
export async function stepDownAsOwner(tx: RlsTx, actor: Actor, workspaceId: string) {
  assertAllowed(actor.role === "owner", "Only an owner can step down.");
  try {
    await tx.execute(sql`select private.step_down_as_owner(${workspaceId}::uuid)`);
  } catch (e) {
    if (pgCode(e) === "23514") {
      throw new UserFacingError("Make another member an owner before stepping down. A workspace always keeps an active owner.");
    }
    translate(e, "member");
  }
}

/** Leave the workspace yourself (non-owners). RLS allows deleting only your own non-owner row. */
export async function leaveWorkspace(tx: RlsTx, actor: Actor, workspaceId: string) {
  return removeMember(tx, actor, workspaceId, actor.userId);
}

// ---------- Departments ----------

export async function createDepartment(tx: RlsTx, actor: Actor, workspaceId: string, name: string) {
  assertAllowed(canManageDepartments(actor), "Only workspace admins can manage departments.");
  try {
    const [row] = await tx
      .insert(departments)
      .values({ workspaceId, name })
      .returning({ id: departments.id });
    return row.id;
  } catch (e) {
    translate(e, "department");
  }
}

export async function renameDepartment(
  tx: RlsTx,
  actor: Actor,
  workspaceId: string,
  input: { id: string; name: string },
) {
  assertAllowed(canManageDepartments(actor), "Only workspace admins can manage departments.");
  try {
    const rows = await tx
      .update(departments)
      .set({ name: input.name })
      .where(and(eq(departments.workspaceId, workspaceId), eq(departments.id, input.id)))
      .returning({ id: departments.id });
    if (rows.length !== 1) throw new UserFacingError("That department doesn't exist.");
  } catch (e) {
    translate(e, "department");
  }
}

/** Deleting a department clears it from its members; nobody is removed. */
export async function deleteDepartment(tx: RlsTx, actor: Actor, workspaceId: string, id: string) {
  assertAllowed(canManageDepartments(actor), "Only workspace admins can manage departments.");
  try {
    const rows = await tx
      .delete(departments)
      .where(and(eq(departments.workspaceId, workspaceId), eq(departments.id, id)))
      .returning({ id: departments.id });
    if (rows.length !== 1) throw new UserFacingError("That department doesn't exist.");
  } catch (e) {
    translate(e, "department");
  }
}
