import { describe, expect, it } from "vitest";

import { contentSecurityPolicy, securityHeaders } from "./headers";
import { LIMITS, exceeded, failedLoginGuard } from "./limits";
import { errorLogLine, stripQuery } from "./log";
import { canCreateWorkspace, newWorkspacesMode } from "./workspace-creation";

const SUPA = "https://abc123.supabase.co";

describe("security headers", () => {
  it("production CSP is locked down and allows only our Supabase project", () => {
    const csp = contentSecurityPolicy({ isDev: false, supabaseUrl: SUPA });
    expect(csp).toContain("default-src 'self'");
    expect(csp).toContain("object-src 'none'");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toContain("form-action 'self'");
    expect(csp).toContain(`connect-src 'self' ${SUPA} wss://abc123.supabase.co`);
    expect(csp).toContain("upgrade-insecure-requests");
    expect(csp).not.toContain("unsafe-eval");
    expect(csp.match(/https?:\/\/[^\s;]+/g)).toEqual([SUPA]);
  });
  it("development adds only what dev tools need", () => {
    const csp = contentSecurityPolicy({ isDev: true, supabaseUrl: SUPA });
    expect(csp).toContain("'unsafe-eval'");
    expect(csp).toContain("ws:");
    expect(csp).not.toContain("upgrade-insecure-requests");
  });
  it("a bad Supabase URL just means no extra origins", () => {
    expect(contentSecurityPolicy({ isDev: false, supabaseUrl: "not a url" })).toContain("connect-src 'self';");
  });
  it("HSTS only in production", () => {
    const keys = (isDev: boolean) => securityHeaders({ isDev, supabaseUrl: SUPA }).map((h) => h.key);
    expect(keys(false)).toContain("Strict-Transport-Security");
    expect(keys(true)).not.toContain("Strict-Transport-Security");
    expect(keys(false)).toEqual(expect.arrayContaining(["X-Frame-Options", "X-Content-Type-Options", "Referrer-Policy", "Permissions-Policy"]));
  });
});

describe("rate limit rules", () => {
  it("reports the first limit reached, checking every window", () => {
    expect(exceeded(LIMITS.comment, [9, 9])).toBeNull();
    expect(exceeded(LIMITS.comment, [10, 10])?.max).toBe(10);
    expect(exceeded(LIMITS.comment, [0, 300])?.max).toBe(300);
  });
  it("locks an email+address after 10 failures in 15 minutes, then forgets them", () => {
    const key = `test-${Math.random()}`;
    const t0 = 1_000_000;
    for (let i = 0; i < 9; i++) failedLoginGuard.recordFailure(key, t0 + i);
    expect(failedLoginGuard.isLocked(key, t0 + 10)).toBe(false);
    failedLoginGuard.recordFailure(key, t0 + 10);
    expect(failedLoginGuard.isLocked(key, t0 + 11)).toBe(true);
    expect(failedLoginGuard.isLocked(key, t0 + 15 * 60_000 + 20)).toBe(false);
    failedLoginGuard.recordFailure(key, t0);
    failedLoginGuard.clear(key);
    expect(failedLoginGuard.isLocked(key, t0)).toBe(false);
  });
});

describe("error log lines", () => {
  it("never include query strings, and cut long messages", () => {
    expect(stripQuery("/auth/confirm?token_hash=secret&type=recovery")).toBe("/auth/confirm");
    expect(stripQuery("/x#frag")).toBe("/x");
    const line = JSON.parse(
      errorLogLine(
        { error: Object.assign(new Error("boom ".repeat(200)), { digest: "123" }), path: "/reset-password?code=abc", method: "POST", routeType: "action" },
        new Date("2026-11-19T00:00:00Z"),
      ),
    );
    expect(line).toMatchObject({ level: "error", path: "/reset-password", method: "POST", digest: "123", routeType: "action", time: "2026-11-19T00:00:00.000Z" });
    expect(line.message.length).toBeLessThanOrEqual(300);
    expect(JSON.stringify(line)).not.toContain("abc");
  });
});

describe("new workspace rule (F1)", () => {
  it("defaults to first-only and fails closed on unknown values", () => {
    expect(newWorkspacesMode(undefined)).toBe("first-only");
    expect(newWorkspacesMode("")).toBe("first-only");
    expect(newWorkspacesMode("yes")).toBe("first-only");
    expect(newWorkspacesMode(" Open ")).toBe("open");
  });
  it("first-only allows a workspace only while none exists", () => {
    expect(canCreateWorkspace("first-only", 0)).toBe(true);
    expect(canCreateWorkspace("first-only", 1)).toBe(false);
    expect(canCreateWorkspace("open", 5)).toBe(true);
  });
});
