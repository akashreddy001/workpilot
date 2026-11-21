import "server-only";

import { and, eq, isNull, lte, sql } from "drizzle-orm";

import { db } from "@/db";
import type { RlsTx } from "@/db/rls";
import { users, workspaceInvites, workspaceMembers, workspaces } from "@/db/schema";
import type { SessionUser } from "@/lib/auth/dal";
import { PermissionError, assertAllowed, canInviteMembers, invitableRoles, type Actor } from "@/lib/auth/permissions";
import { lockAccountMemberships } from "@/lib/workspaces";
import { UserFacingError } from "@/lib/people/mutations";
import { FieldError } from "@/lib/projects/mutations";
import { enforceRateLimit } from "@/lib/security/rate-limit";

import type { InviteCreateInput } from "./schemas";
import { generateInviteToken, hashInviteToken, inviteExpiry, inviteState, isWellFormedToken } from "./tokens";

function pgError(error: unknown): { code?: string; constraint?: string } {
  const e = error as { code?: string; constraint_name?: string; cause?: { code?: string; constraint_name?: string } };
  return { code: e?.code ?? e?.cause?.code, constraint: e?.constraint_name ?? e?.cause?.constraint_name };
}

function translate(error: unknown): never {
  if (error instanceof PermissionError || error instanceof UserFacingError) throw error;
  const { code, constraint } = pgError(error);
  if (code === "23505" && constraint === "workspace_invites_pending_idx") {
    throw new FieldError("email", "This person already has a pending invitation.");
  }
  if (code === "23503" && constraint === "workspace_invites_department_same_ws_fk") {
    throw new FieldError("departmentId", "That department doesn't exist in this workspace.");
  }
  if (code === "42501") throw new PermissionError();
  throw error;
}

// ---------- Admin side (RLS) ----------

/**
 * Create an invitation. Returns the raw token exactly once (the database keeps
 * only its hash), so the caller can show or email the link.
 */
export async function createInvite(
  tx: RlsTx,
  actor: Actor,
  workspaceId: string,
  input: InviteCreateInput,
): Promise<{ id: string; token: string }> {
  assertAllowed(canInviteMembers(actor), "Only workspace admins can invite people.");
  assertAllowed(invitableRoles(actor).includes(input.role), "Only the owner can invite admins.");

  const [member] = await tx
    .select({ userId: workspaceMembers.userId })
    .from(workspaceMembers)
    .innerJoin(users, eq(users.id, workspaceMembers.userId))
    .where(and(eq(workspaceMembers.workspaceId, workspaceId), sql`lower(private.visible_email(${users.id})) = ${input.email}`))
    .limit(1);
  if (member) throw new FieldError("email", "This person is already a member of this workspace.");
  await enforceRateLimit(tx, "invite", actor.userId);

  try {
    // An expired invite still holds the "one pending invite per email" slot;
    // retire it so the person can be invited again.
    await tx
      .update(workspaceInvites)
      .set({ revokedAt: new Date() })
      .where(
        and(
          eq(workspaceInvites.workspaceId, workspaceId),
          eq(workspaceInvites.email, input.email),
          isNull(workspaceInvites.acceptedAt),
          isNull(workspaceInvites.revokedAt),
          lte(workspaceInvites.expiresAt, sql`now()`),
        ),
      );

    const { token, tokenHash } = generateInviteToken();
    const [row] = await tx
      .insert(workspaceInvites)
      .values({
        workspaceId,
        email: input.email,
        role: input.role,
        departmentId: input.departmentId,
        jobTitle: input.jobTitle,
        tokenHash,
        invitedBy: actor.userId,
        expiresAt: inviteExpiry(),
      })
      .returning({ id: workspaceInvites.id });
    return { id: row.id, token };
  } catch (e) {
    translate(e);
  }
}

/** Revoke a pending invitation. Its link stops working immediately. */
export async function revokeInvite(tx: RlsTx, actor: Actor, workspaceId: string, inviteId: string): Promise<void> {
  assertAllowed(canInviteMembers(actor), "Only workspace admins can manage invitations.");
  const [inv] = await tx
    .select({ role: workspaceInvites.role })
    .from(workspaceInvites)
    .where(and(eq(workspaceInvites.workspaceId, workspaceId), eq(workspaceInvites.id, inviteId)))
    .limit(1);
  if (inv && inv.role !== "owner") assertAllowed(invitableRoles(actor).includes(inv.role), "Only the owner can manage admin invitations.");
  try {
    const rows = await tx
      .update(workspaceInvites)
      .set({ revokedAt: new Date() })
      .where(
        and(
          eq(workspaceInvites.workspaceId, workspaceId),
          eq(workspaceInvites.id, inviteId),
          isNull(workspaceInvites.acceptedAt),
          isNull(workspaceInvites.revokedAt),
        ),
      )
      .returning({ id: workspaceInvites.id });
    if (rows.length !== 1) throw new UserFacingError("This invitation is no longer pending.");
  } catch (e) {
    translate(e);
  }
}

/**
 * Issue a fresh link for a pending or expired invitation (the old link is
 * revoked). Used when the link was lost: tokens are only shown once.
 */
export async function renewInvite(
  tx: RlsTx,
  actor: Actor,
  workspaceId: string,
  inviteId: string,
): Promise<{ id: string; token: string; email: string }> {
  assertAllowed(canInviteMembers(actor), "Only workspace admins can manage invitations.");
  const [old] = await tx
    .select({
      email: workspaceInvites.email,
      role: workspaceInvites.role,
      departmentId: workspaceInvites.departmentId,
      jobTitle: workspaceInvites.jobTitle,
      acceptedAt: workspaceInvites.acceptedAt,
      revokedAt: workspaceInvites.revokedAt,
      expiresAt: workspaceInvites.expiresAt,
    })
    .from(workspaceInvites)
    .where(and(eq(workspaceInvites.workspaceId, workspaceId), eq(workspaceInvites.id, inviteId)))
    .limit(1);
  if (!old) throw new UserFacingError("That invitation doesn't exist.");
  const state = inviteState(old);
  if (state === "accepted" || state === "revoked") throw new UserFacingError("This invitation is no longer pending.");

  if (state === "pending") await revokeInvite(tx, actor, workspaceId, inviteId);
  const created = await createInvite(tx, actor, workspaceId, {
    email: old.email,
    role: old.role as InviteCreateInput["role"],
    departmentId: old.departmentId,
    jobTitle: old.jobTitle,
  });
  return { ...created, email: old.email };
}

// ---------- Invitee side (privileged) ----------

export type AcceptFailure =
  | "invalid"
  | "expired"
  | "revoked"
  | "accepted"
  | "wrong_email"
  | "unverified"
  | "account_suspended"
  | "workspace_suspended"
  | "already_member"
  | "has_workspace";

export class InviteAcceptError extends UserFacingError {
  constructor(public reason: AcceptFailure) {
    super(ACCEPT_MESSAGES[reason]);
    this.name = "InviteAcceptError";
  }
}

export const ACCEPT_MESSAGES: Record<AcceptFailure, string> = {
  invalid: "This invitation link isn't valid.",
  expired: "This invitation has expired. Ask the person who invited you for a new link.",
  revoked: "This invitation was withdrawn.",
  accepted: "This invitation has already been used.",
  wrong_email: "This invitation was sent to a different email address.",
  unverified: "Confirm your email address before accepting.",
  account_suspended: "Your account is suspended.",
  workspace_suspended: "This workspace is suspended, so it can't accept new members right now.",
  already_member: "You're already a member of this workspace.",
  has_workspace: "Your account already belongs to a workspace. WorkPilot supports one workspace per account for now.",
};

/**
 * Accept an invitation as the signed-in user. Runs on the privileged
 * connection because the invitee isn't a member yet, so every rule RLS would
 * normally enforce is checked here explicitly, inside one transaction with the
 * invite row locked (two tabs can't both use it):
 *   - token matches a pending, unexpired invite
 *   - the account's confirmed email (from auth.users, not the request) equals
 *     the invited email
 *   - account and workspace aren't suspended
 *   - the account has no workspace yet (one workspace per account for now)
 * Returns the workspace id.
 */
export async function acceptInvite(user: SessionUser, token: string, conn: typeof db = db): Promise<string> {
  if (!isWellFormedToken(token)) throw new InviteAcceptError("invalid");

  return conn.transaction(async (tx) => {
    const [invite] = await tx
      .select({
        id: workspaceInvites.id,
        workspaceId: workspaceInvites.workspaceId,
        email: workspaceInvites.email,
        role: workspaceInvites.role,
        departmentId: workspaceInvites.departmentId,
        jobTitle: workspaceInvites.jobTitle,
        expiresAt: workspaceInvites.expiresAt,
        acceptedAt: workspaceInvites.acceptedAt,
        revokedAt: workspaceInvites.revokedAt,
      })
      .from(workspaceInvites)
      .where(eq(workspaceInvites.tokenHash, hashInviteToken(token)))
      .for("update")
      .limit(1);
    if (!invite) throw new InviteAcceptError("invalid");

    const state = inviteState(invite);
    if (state !== "pending") throw new InviteAcceptError(state);

    const [account] = await tx.execute<{ email: string | null; email_confirmed_at: Date | null }>(
      sql`select email, email_confirmed_at from auth.users where id = ${user.id}`,
    );
    if (!account?.email) throw new InviteAcceptError("invalid");
    if (account.email.toLowerCase() !== invite.email) throw new InviteAcceptError("wrong_email");
    if (!account.email_confirmed_at) throw new InviteAcceptError("unverified");

    // The sign-up trigger normally creates the profile row.
    await tx
      .insert(users)
      .values({ id: user.id, email: account.email })
      .onConflictDoNothing({ target: users.id });
    const [profile] = await tx
      .select({ suspendedAt: users.suspendedAt })
      .from(users)
      .where(eq(users.id, user.id))
      .limit(1);
    if (profile?.suspendedAt) throw new InviteAcceptError("account_suspended");

    const [workspace] = await tx
      .select({ suspendedAt: workspaces.suspendedAt })
      .from(workspaces)
      .where(eq(workspaces.id, invite.workspaceId))
      .limit(1);
    if (!workspace) throw new InviteAcceptError("invalid");
    if (workspace.suspendedAt) throw new InviteAcceptError("workspace_suspended");

    // Serialize with any other join or workspace creation for this account.
    await lockAccountMemberships(tx, user.id);
    const memberships = await tx
      .select({ workspaceId: workspaceMembers.workspaceId })
      .from(workspaceMembers)
      .where(eq(workspaceMembers.userId, user.id));
    if (memberships.some((m) => m.workspaceId === invite.workspaceId)) throw new InviteAcceptError("already_member");
    if (memberships.length > 0) throw new InviteAcceptError("has_workspace");

    await tx.insert(workspaceMembers).values({
      workspaceId: invite.workspaceId,
      userId: user.id,
      role: invite.role,
      departmentId: invite.departmentId,
      jobTitle: invite.jobTitle,
    });
    await tx
      .update(workspaceInvites)
      .set({ acceptedAt: new Date(), acceptedBy: user.id })
      .where(eq(workspaceInvites.id, invite.id));

    return invite.workspaceId;
  });
}
