import { describe, expect, it, vi } from "vitest";

import { isRetryable, resendEmailSender } from "@/lib/email";

import { composeEmail, dailyLimit, EMAILED_TYPES, MAX_ATTEMPTS, outcomeFor, retryDelaySeconds, secondsToUtcMidnight } from "./email-logic";

const NOW = new Date("2026-12-13T22:30:00Z");
const fail = (code?: string, extra: object = {}) => ({ sent: false as const, reason: "x", ...(code ? { code } : {}), ...extra });

describe("which notifications are emailed", () => {
  it("assignment, mention, review steps and due reminders; not comments", () => {
    expect([...EMAILED_TYPES].sort()).toEqual(
      ["mention", "task_approved", "task_assigned", "task_due_soon", "task_rejected", "task_reopened", "task_submitted"].sort(),
    );
  });
});

describe("outcome of one attempt", () => {
  it("accepted, or already accepted under the same key, is sent", () => {
    expect(outcomeFor({ sent: true }, 1, NOW)).toEqual({ kind: "sent" });
    expect(outcomeFor(fail("invalid_idempotent_request", { retryable: false }), 2, NOW)).toEqual({ kind: "sent" });
  });

  it("temporary failures retry with growing waits, then give up after 5 attempts", () => {
    expect(retryDelaySeconds(1)).toBe(60);
    expect(retryDelaySeconds(2)).toBe(300);
    expect(retryDelaySeconds(3)).toBe(1800);
    expect(retryDelaySeconds(4)).toBe(7200);
    expect(outcomeFor(fail("application_error", { retryable: true }), 1, NOW)).toMatchObject({ kind: "retry", delaySeconds: 60, countAttempt: true, stopBatch: false });
    expect(outcomeFor(fail("network_error", { retryable: true }), MAX_ATTEMPTS, NOW)).toEqual({ kind: "failed", code: "network_error" });
  });

  it("permanent errors fail at once", () => {
    expect(outcomeFor(fail("validation_error", { retryable: false }), 1, NOW)).toEqual({ kind: "failed", code: "validation_error" });
  });

  it("rate limits and quotas stop the batch and don't use up attempts", () => {
    expect(outcomeFor(fail("rate_limit_exceeded", { retryable: true, retryAfterSeconds: 3 }), 4, NOW)).toMatchObject({
      kind: "retry", delaySeconds: 3, countAttempt: false, stopBatch: true,
    });
    expect(outcomeFor(fail("daily_quota_exceeded", { retryable: true }), 1, NOW)).toMatchObject({
      kind: "retry", delaySeconds: 90 * 60, countAttempt: false, stopBatch: true,
    });
    expect(outcomeFor(fail("monthly_quota_exceeded", { retryable: true }), 1, NOW)).toMatchObject({ delaySeconds: 86400, countAttempt: false });
  });

  it("a misconfigured sender (no code) retries, so fixing the settings recovers", () => {
    expect(outcomeFor(fail(), 1, NOW)).toMatchObject({ kind: "retry", countAttempt: true });
  });

  it("time to midnight UTC is at least a minute", () => {
    expect(secondsToUtcMidnight(new Date("2026-12-13T23:59:59.500Z"))).toBe(60);
  });

  it("daily limit defaults to 80 and accepts a whole number", () => {
    expect(dailyLimit(undefined)).toBe(80);
    expect(dailyLimit("abc")).toBe(80);
    expect(dailyLimit("25")).toBe(25);
  });
});

describe("email wording", () => {
  it("says what happened and links to the task and the opt-out, without line breaks in the subject", () => {
    const { subject, text } = composeEmail({
      type: "task_assigned",
      actorName: "Ana\r\nBcc: x@evil.test",
      taskKey: "WEB-7",
      taskTitle: "Fix login",
      workspaceName: "Acme",
      taskUrl: "https://app.test/tasks/1",
      accountUrl: "https://app.test/account",
    });
    expect(subject).not.toMatch(/[\r\n]/);
    expect(subject).toContain("assigned you WEB-7 Fix login");
    expect(text).toContain("Open the task: https://app.test/tasks/1");
    expect(text).toContain("Turn them off: https://app.test/account");
  });

  it("uses 'Someone' when the actor is unknown", () => {
    expect(composeEmail({ type: "task_submitted", actorName: null, taskKey: "A-1", taskTitle: "T", workspaceName: "W", taskUrl: "u", accountUrl: "a" }).subject)
      .toBe("Someone submitted A-1 T for review");
  });

  it("due reminders say tomorrow or today, and point to the reminder switch", () => {
    const base = { type: "task_due_soon" as const, actorName: null, taskKey: "A-1", taskTitle: "Ship", workspaceName: "W", taskUrl: "u", accountUrl: "a", today: "2026-12-14" };
    expect(composeEmail({ ...base, dueDate: "2026-12-15" }).subject).toBe("A-1 Ship is due tomorrow");
    const sameDay = composeEmail({ ...base, dueDate: "2026-12-14" });
    expect(sameDay.subject).toBe("A-1 Ship is due today");
    expect(sameDay.text).toContain("due-date reminders are on");
    expect(composeEmail({ ...base, type: "task_assigned" }).text).toContain("task activity emails are on");
  });
});

describe("Resend sender: retry details and idempotency", () => {
  const msg = { to: "a@example.com", subject: "s", text: "t", idempotencyKey: "notification-123" };

  it("sends the Idempotency-Key header", async () => {
    const fetchMock = vi.fn(async () => new Response("{}", { status: 200 }));
    await resendEmailSender({ apiKey: "k", from: "f@example.com" }, fetchMock as typeof fetch).send(msg);
    const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect((init.headers as Record<string, string>)["Idempotency-Key"]).toBe("notification-123");
  });

  it("reports Resend's error code, whether to retry, and retry-after", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const limited = resendEmailSender({ apiKey: "k", from: "f@example.com" }, (async () =>
      new Response(JSON.stringify({ name: "rate_limit_exceeded" }), { status: 429, headers: { "retry-after": "2" } })) as typeof fetch);
    expect(await limited.send(msg)).toMatchObject({ sent: false, code: "rate_limit_exceeded", retryable: true, retryAfterSeconds: 2 });
    const timeout = resendEmailSender({ apiKey: "k", from: "f@example.com" }, (async () => {
      throw new DOMException("timed out", "TimeoutError");
    }) as typeof fetch);
    expect(await timeout.send(msg)).toMatchObject({ sent: false, code: "timeout", retryable: true });
    log.mockRestore();
  });

  it("classifies statuses", () => {
    expect(isRetryable(429, "daily_quota_exceeded")).toBe(true);
    expect(isRetryable(503, "service_unavailable")).toBe(true);
    expect(isRetryable(409, "concurrent_idempotent_requests")).toBe(true);
    expect(isRetryable(409, "invalid_idempotent_request")).toBe(false);
    expect(isRetryable(403, "validation_error")).toBe(false);
  });
});
