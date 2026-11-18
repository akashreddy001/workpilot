import { createHash, randomBytes } from "node:crypto";

// Invite tokens: 32 random bytes (256 bits), base64url in the link. Only the
// SHA-256 hex digest is stored (workspace_invites.token_hash), so a database
// leak doesn't reveal working invite links.

const TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;

export function generateInviteToken(): { token: string; tokenHash: string } {
  const token = randomBytes(32).toString("base64url");
  return { token, tokenHash: hashInviteToken(token) };
}

export function hashInviteToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

/** Cheap shape check before touching the database. */
export function isWellFormedToken(token: string): boolean {
  return TOKEN_RE.test(token);
}

export const INVITE_TTL_DAYS = 7;

export function inviteExpiry(now: Date = new Date()): Date {
  return new Date(now.getTime() + INVITE_TTL_DAYS * 86_400_000);
}

export type InviteState = "pending" | "accepted" | "revoked" | "expired";

export function inviteState(
  invite: { acceptedAt: Date | null; revokedAt: Date | null; expiresAt: Date },
  now: Date = new Date(),
): InviteState {
  if (invite.acceptedAt) return "accepted";
  if (invite.revokedAt) return "revoked";
  if (invite.expiresAt.getTime() <= now.getTime()) return "expired";
  return "pending";
}
