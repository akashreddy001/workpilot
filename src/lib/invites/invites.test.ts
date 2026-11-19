import { describe, expect, it, vi } from "vitest";

import { disabledEmailSender, getEmailSender, logEmailSender, resendEmailSender } from "@/lib/email";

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
    expect(() => getEmailSender("mailchimp")).toThrow(/isn't implemented/);
  });
});

describe("log sender (development only)", () => {
  it("prints the email instead of sending it", async () => {
    const lines: string[] = [];
    const result = await logEmailSender((l) => lines.push(l)).send({ to: "a@example.com", subject: "Hi\r\nthere", text: "Link: http://localhost:3000/invite/t" });
    expect(result).toEqual({ sent: true });
    expect(lines[0]).toContain("To: a@example.com");
    expect(lines[0]).toContain("Subject: Hi there");
    expect(lines[0]).toContain("http://localhost:3000/invite/t");
  });

  it("is refused in production, so invitation links never reach production logs", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    const result = await getEmailSender("log", { NODE_ENV: "production" }).send({ to: "a@example.com", subject: "s", text: "secret-link" });
    expect(result.sent).toBe(false);
    expect(info).not.toHaveBeenCalled();
    expect(JSON.stringify(error.mock.calls)).not.toContain("secret-link");
    error.mockRestore();
    info.mockRestore();
  });

  it("works in development", async () => {
    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    expect((await getEmailSender("log", { NODE_ENV: "development" }).send({ to: "a@example.com", subject: "s", text: "t" })).sent).toBe(true);
    expect(info).toHaveBeenCalledOnce();
    info.mockRestore();
  });
});

describe("Resend sender", () => {
  const msg = { to: "new.hire@example.com", subject: "Ana invited you\r\nBcc: x@evil.test", text: "Accept: https://app/invite/t" };
  const quiet = () => vi.spyOn(console, "error").mockImplementation(() => {});

  it("posts one message to Resend with the key as a bearer token", async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ id: "1" }), { status: 200 }));
    const sender = resendEmailSender({ apiKey: "re_test_key", from: "WorkPilot <no-reply@example.com>" }, fetchMock as typeof fetch);
    expect(await sender.send(msg)).toEqual({ sent: true });
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://api.resend.com/emails");
    expect((init.headers as Record<string, string>).Authorization).toBe("Bearer re_test_key");
    const body = JSON.parse(String(init.body));
    expect(body).toMatchObject({ from: "WorkPilot <no-reply@example.com>", to: ["new.hire@example.com"], text: msg.text });
    expect(body.subject).not.toMatch(/[\r\n]/);
  });

  it("an API error or network failure returns not-sent, and logs no key or recipient", async () => {
    const log = quiet();
    const rejected = resendEmailSender({ apiKey: "re_test_key", from: "a@b.co" }, (async () =>
      new Response(JSON.stringify({ name: "validation_error", message: "new.hire@example.com is bad" }), { status: 422 })) as typeof fetch);
    expect(await rejected.send(msg)).toMatchObject({ sent: false });
    const down = resendEmailSender({ apiKey: "re_test_key", from: "a@b.co" }, (async () => {
      throw new TypeError("fetch failed");
    }) as typeof fetch);
    expect(await down.send(msg)).toMatchObject({ sent: false });
    const logged = log.mock.calls.flat().join(" ");
    expect(logged).toContain("validation_error");
    expect(logged).not.toContain("re_test_key");
    expect(logged).not.toContain("new.hire@example.com");
    log.mockRestore();
  });

  it("missing settings don't break invites: not sent, and the gap is logged", async () => {
    const log = quiet();
    const sender = getEmailSender("resend", { RESEND_API_KEY: "", EMAIL_FROM: "a@b.co" });
    expect(await sender.send(msg)).toMatchObject({ sent: false });
    expect(log.mock.calls.flat().join(" ")).toContain("RESEND_API_KEY");
    log.mockRestore();
  });
});
