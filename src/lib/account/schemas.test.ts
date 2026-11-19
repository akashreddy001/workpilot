import { describe, expect, it } from "vitest";

import { displayNameSchema, isRecentRecovery, passwordChangeSchema, passwordResetSchema, resetRequestSchema } from "./schemas";

const now = 1_800_000_000;

describe("isRecentRecovery", () => {
  it("accepts an email-link (recovery or otp) login from the last hour only", () => {
    expect(isRecentRecovery({ amr: [{ method: "recovery", timestamp: now - 60 }] }, now)).toBe(true);
    expect(isRecentRecovery({ amr: [{ method: "otp", timestamp: now - 60 }] }, now)).toBe(true);
    expect(isRecentRecovery({ amr: [{ method: "otp", timestamp: now - 3601 }] }, now)).toBe(false);
    expect(isRecentRecovery({ amr: [{ method: "recovery", timestamp: now - 3601 }] }, now)).toBe(false);
  });
  it("rejects password and OAuth logins, missing amr, and junk", () => {
    expect(isRecentRecovery({ amr: [{ method: "password", timestamp: now }] }, now)).toBe(false);
    expect(isRecentRecovery({ amr: [{ method: "oauth", timestamp: now }] }, now)).toBe(false);
    expect(isRecentRecovery({}, now)).toBe(false);
    expect(isRecentRecovery({ amr: "recovery" }, now)).toBe(false);
    expect(isRecentRecovery({ amr: [{ method: "recovery", timestamp: "now" }] }, now)).toBe(false);
    expect(isRecentRecovery({ amr: [{ method: "recovery", timestamp: now + 3600 }] }, now)).toBe(false);
  });
});

describe("password rules", () => {
  it("change: needs the current password, 8+ chars, a match, and something new", () => {
    expect(passwordChangeSchema.safeParse({ current: "old-pass-1", password: "new-pass-1", confirm: "new-pass-1" }).success).toBe(true);
    const issues = (v: object) => passwordChangeSchema.safeParse(v).error?.issues.map((i) => `${String(i.path[0])}:${i.message}`);
    expect(issues({ current: "", password: "new-pass-1", confirm: "new-pass-1" })).toEqual(["current:Enter your current password."]);
    expect(issues({ current: "x", password: "short", confirm: "short" })).toEqual(["password:Use at least 8 characters."]);
    expect(issues({ current: "x", password: "new-pass-1", confirm: "new-pass-2" })).toEqual(["confirm:The passwords don't match."]);
    expect(issues({ current: "same-pass-1", password: "same-pass-1", confirm: "same-pass-1" })).toEqual([
      "password:Choose a password different from your current one.",
    ]);
  });
  it("rejects passwords longer than bcrypt's 72 bytes (counting multibyte characters)", () => {
    expect(passwordResetSchema.safeParse({ password: "a".repeat(72), confirm: "a".repeat(72) }).success).toBe(true);
    expect(passwordResetSchema.safeParse({ password: "a".repeat(73), confirm: "a".repeat(73) }).success).toBe(false);
    expect(passwordResetSchema.safeParse({ password: "é".repeat(37), confirm: "é".repeat(37) }).success).toBe(false);
  });
});

describe("other account inputs", () => {
  it("trims names and enforces length", () => {
    expect(displayNameSchema.parse("  Ada Lovelace ")).toBe("Ada Lovelace");
    expect(displayNameSchema.safeParse("A").success).toBe(false);
    expect(displayNameSchema.safeParse("x".repeat(81)).success).toBe(false);
  });
  it("normalises reset emails", () => {
    expect(resetRequestSchema.parse({ email: " Me@Example.COM " })).toEqual({ email: "me@example.com" });
    expect(resetRequestSchema.safeParse({ email: "nope" }).success).toBe(false);
  });
});
