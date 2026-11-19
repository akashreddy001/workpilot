import { describe, expect, it, vi } from "vitest";

import { confirmLink, resolveEmailLink, safeNext, type EmailLinkAuth } from "./email-links";

function fakeAuth(error: { code?: string } | null = null) {
  return {
    verifyOtp: vi.fn<EmailLinkAuth["verifyOtp"]>(async () => ({ error })),
    exchangeCodeForSession: vi.fn<EmailLinkAuth["exchangeCodeForSession"]>(async () => ({ error })),
  };
}
const q = (s: string) => new URLSearchParams(s);

describe("safeNext", () => {
  it("keeps same-site paths, including query strings", () => {
    expect(safeNext("/invite/abc?x=1")).toBe("/invite/abc?x=1");
    expect(safeNext("/reset-password")).toBe("/reset-password");
  });
  it("every accepted value stays on this site when resolved as a URL", () => {
    for (const v of ["/a?b=1#c", "/%2F%2Fevil.example", "/.//evil.example", "/x/../..//evil.example"]) {
      expect(new URL(safeNext(v), "https://workpilot.example.com").origin).toBe("https://workpilot.example.com");
    }
  });

  it.each([
    ["absolute URL", "https://evil.example/"],
    ["protocol-relative", "//evil.example"],
    ["backslash trick", "/\\evil.example"],
    ["tab trick", "/\t/evil.example"],
    ["newline", "/x\n"],
    ["javascript:", "javascript:alert(1)"],
    ["relative", "dashboard"],
    ["empty", ""],
    ["not a string", null],
  ])("refuses %s", (_label, value) => {
    expect(safeNext(value)).toBe("/dashboard");
  });
});

describe("confirmLink", () => {
  it("builds the /auth/confirm address with an encoded next", () => {
    expect(confirmLink("https://workpilot.example.com/", "/invite/a b")).toBe(
      "https://workpilot.example.com/auth/confirm?next=%2Finvite%2Fa%20b",
    );
  });
  it("never embeds an off-site next", () => {
    expect(confirmLink("http://localhost:3000", "//evil.example")).toBe("http://localhost:3000/auth/confirm?next=%2Fdashboard");
  });
});

describe("resolveEmailLink (/auth/confirm)", () => {
  it("confirms a sign-up link and goes to next (e.g. back to an invitation)", async () => {
    const auth = fakeAuth();
    const r = await resolveEmailLink(q("token_hash=h1&type=email&next=%2Finvite%2Ftok"), auth);
    expect(r).toEqual({ ok: true, path: "/invite/tok" });
    expect(auth.verifyOtp).toHaveBeenCalledWith({ type: "email", token_hash: "h1" });
  });

  it("accepts the older type=signup", async () => {
    expect(await resolveEmailLink(q("token_hash=h&type=signup"), fakeAuth())).toEqual({ ok: true, path: "/dashboard" });
  });

  it("sends a reset link to the new-password form, whatever next says", async () => {
    const r = await resolveEmailLink(q("token_hash=h&type=recovery&next=%2Fadmin"), fakeAuth());
    expect(r).toEqual({ ok: true, path: "/reset-password" });
  });

  it("handles the default template's ?code= link", async () => {
    const auth = fakeAuth();
    expect(await resolveEmailLink(q("code=c1&next=%2Ftasks"), auth)).toEqual({ ok: true, path: "/tasks" });
    expect(auth.exchangeCodeForSession).toHaveBeenCalledWith("c1");
  });

  it("refuses an off-site next after a valid token", async () => {
    expect(await resolveEmailLink(q("token_hash=h&type=email&next=https%3A%2F%2Fevil.example"), fakeAuth())).toEqual({
      ok: true,
      path: "/dashboard",
    });
  });

  it("reports an expired link separately", async () => {
    expect(await resolveEmailLink(q("token_hash=h&type=email"), fakeAuth({ code: "otp_expired" }))).toEqual({
      ok: false,
      reason: "expired",
    });
  });

  it("treats any other failure as invalid", async () => {
    expect(await resolveEmailLink(q("token_hash=h&type=recovery"), fakeAuth({ code: "bad_jwt" }))).toEqual({
      ok: false,
      reason: "invalid",
    });
  });

  it.each(["magiclink", "invite", "email_change", "sms", "nonsense"])("refuses link type %s without calling Supabase", async (type) => {
    const auth = fakeAuth();
    expect(await resolveEmailLink(q(`token_hash=h&type=${type}`), auth)).toEqual({ ok: false, reason: "invalid" });
    expect(auth.verifyOtp).not.toHaveBeenCalled();
  });

  it("refuses a link with no token", async () => {
    const auth = fakeAuth();
    expect(await resolveEmailLink(q("next=%2Fdashboard"), auth)).toEqual({ ok: false, reason: "invalid" });
    expect(auth.verifyOtp).not.toHaveBeenCalled();
    expect(auth.exchangeCodeForSession).not.toHaveBeenCalled();
  });
});
