import { describe, expect, it } from "vitest";

import { disabledEmailSender, getEmailSender } from "@/lib/email";

import { inviteCreateSchema } from "./schemas";
import { generateInviteToken, hashInviteToken, inviteExpiry, inviteState, isWellFormedToken } from "./tokens";

describe("invite tokens", () => {
  it("are 256-bit base64url, unique, and stored only as a sha256 hex hash", () => {
    const a = generateInviteToken();
    const b = generateInviteToken();
    expect(a.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(a.token).not.toBe(b.token);
    expect(a.tokenHash).toMatch(/^[0-9a-f]{64}$/); // matches the database check
    expect(a.tokenHash).toBe(hashInviteToken(a.token));
    expect(a.tokenHash).not.toContain(a.token);
  });

  it("rejects malformed tokens before any lookup", () => {
    expect(isWellFormedToken(generateInviteToken().token)).toBe(true);
    for (const t of ["", "short", "x".repeat(44), "a".repeat(42) + "!", "../../etc/passwd"]) {
      expect(isWellFormedToken(t), t).toBe(false);
    }
  });
});

describe("inviteState", () => {
  const now = new Date("2026-11-18T12:00:00Z");
  const later = new Date("2026-11-25T12:00:00Z");
  it("pending / accepted / revoked / expired", () => {
    expect(inviteState({ acceptedAt: null, revokedAt: null, expiresAt: later }, now)).toBe("pending");
    expect(inviteState({ acceptedAt: now, revokedAt: null, expiresAt: later }, now)).toBe("accepted");
    expect(inviteState({ acceptedAt: null, revokedAt: now, expiresAt: later }, now)).toBe("revoked");
    expect(inviteState({ acceptedAt: null, revokedAt: null, expiresAt: now }, now)).toBe("expired");
  });
  it("expires 7 days after creation", () => {
    expect(inviteExpiry(now).toISOString()).toBe("2026-11-25T12:00:00.000Z");
  });
});

describe("inviteCreateSchema", () => {
  it("lowercases the email and nulls empty optionals", () => {
    expect(inviteCreateSchema.parse({ email: "  New.Hire@Example.COM ", role: "member", departmentId: "", jobTitle: "" })).toEqual({
      email: "new.hire@example.com",
      role: "member",
      departmentId: null,
      jobTitle: null,
    });
  });
  it("can't invite an owner, and rejects bad emails", () => {
    expect(inviteCreateSchema.safeParse({ email: "a@b.co", role: "owner", departmentId: "", jobTitle: "" }).success).toBe(false);
    expect(inviteCreateSchema.safeParse({ email: "not-an-email", role: "member", departmentId: "", jobTitle: "" }).success).toBe(false);
  });
});

describe("email sender", () => {
  it("is disabled by default and says so", async () => {
    expect(getEmailSender(undefined)).toBe(disabledEmailSender);
    expect(await disabledEmailSender.send({ to: "a@b.co", subject: "s", text: "t" })).toEqual({
      sent: false,
      reason: "Email delivery isn't set up yet.",
    });
  });
  it("fails loudly for a provider that isn't implemented", () => {
    expect(() => getEmailSender("resend")).toThrow(/isn't implemented/);
  });
});
