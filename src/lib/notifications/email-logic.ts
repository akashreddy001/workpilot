// Pure rules for notification emails (no database, no network), so they can
// be unit tested. The sender that uses them is ./email.ts.

import type { EmailResult } from "@/lib/email";

import { describeNotification } from "./format";
import type { NotificationType } from "./queries";

/**
 * Types that are emailed. Comments stay in-app only. task_due_soon follows
 * the person's due-reminder switch; the others their task-activity switch.
 */
export const EMAILED_TYPES = [
  "task_due_soon",
  "task_assigned",
  "mention",
  "task_submitted",
  "task_approved",
  "task_rejected",
  "task_reopened",
] as const satisfies readonly NotificationType[];

export const MAX_ATTEMPTS = 5;
export const BATCH_SIZE = 20;
export const LEASE_SECONDS = 10 * 60;
export const DEFAULT_DAILY_LIMIT = 80;

/** Wait before the next try, after `attempts` failed tries: 1 min, 5 min, 30 min, 2 h. */
export function retryDelaySeconds(attempts: number): number {
  const steps = [60, 5 * 60, 30 * 60, 2 * 60 * 60];
  return steps[Math.min(Math.max(attempts, 1), steps.length) - 1];
}

/** Seconds from `now` to the next midnight UTC (when Resend's daily quota resets). */
export function secondsToUtcMidnight(now: Date): number {
  const next = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1);
  return Math.max(60, Math.ceil((next - now.getTime()) / 1000));
}

/** The daily cap for notification emails (NOTIFICATION_EMAIL_DAILY_LIMIT, default 80). */
export function dailyLimit(raw: string | undefined): number {
  const n = Number(raw);
  return Number.isInteger(n) && n >= 0 ? n : DEFAULT_DAILY_LIMIT;
}

export type Outcome =
  /** Resend accepted it (or already had: same idempotency key). */
  | { kind: "sent" }
  /** Try this one again after `delaySeconds`; `countAttempt` false for rate limits and quotas. */
  | { kind: "retry"; delaySeconds: number; countAttempt: boolean; code: string; stopBatch: boolean }
  /** Give up. */
  | { kind: "failed"; code: string };

/** What to do with a notification after one send attempt (`attempts` includes this one). */
export function outcomeFor(result: EmailResult, attempts: number, now: Date): Outcome {
  if (result.sent) return { kind: "sent" };
  const code = result.code ?? "not_sent";
  // Same key, different body: Resend already accepted the first request.
  if (code === "invalid_idempotent_request") return { kind: "sent" };
  if (code === "daily_quota_exceeded") {
    return { kind: "retry", delaySeconds: secondsToUtcMidnight(now), countAttempt: false, code, stopBatch: true };
  }
  if (code === "monthly_quota_exceeded") {
    return { kind: "retry", delaySeconds: 24 * 60 * 60, countAttempt: false, code, stopBatch: true };
  }
  if (code === "rate_limit_exceeded") {
    const wait = Math.min(Math.max(result.retryAfterSeconds ?? 60, 1), 60 * 60);
    return { kind: "retry", delaySeconds: wait, countAttempt: false, code, stopBatch: true };
  }
  // No code means a configuration problem on our side (e.g. a missing key):
  // it may be fixed, so retry like a temporary failure.
  const retryable = result.retryable ?? result.code === undefined;
  if (!retryable || attempts >= MAX_ATTEMPTS) return { kind: "failed", code };
  return { kind: "retry", delaySeconds: retryDelaySeconds(attempts), countAttempt: true, code, stopBatch: false };
}

export type EmailInput = {
  type: NotificationType;
  actorName: string | null;
  taskKey: string;
  taskTitle: string;
  workspaceName: string;
  taskUrl: string;
  accountUrl: string;
  /** task_due_soon only: the due date (YYYY-MM-DD). */
  dueDate?: string | null;
  /** Today in UTC (YYYY-MM-DD), for "due today" vs "due tomorrow". */
  today?: string;
};

/**
 * Subject and plain-text body. Says what happened and links to the task; no
 * comment or review text, so nothing private sits in an inbox.
 */
export function composeEmail(n: EmailInput): { subject: string; text: string } {
  const { headline } = describeNotification(
    { type: n.type, actorName: n.actorName, taskKey: n.taskKey, taskTitle: n.taskTitle, dueDate: n.dueDate ?? null, preview: null },
    n.today ?? "",
  );
  const subject = headline.replace(/[\r\n]+/g, " ").slice(0, 200);
  const text = [
    `${headline}.`,
    "",
    `Open the task: ${n.taskUrl}`,
    "",
    `Workspace: ${n.workspaceName}`,
    "",
    "--",
    n.type === "task_due_soon"
      ? "You're getting this because due-date reminders are on for your WorkPilot account."
      : "You're getting this because task activity emails are on for your WorkPilot account.",
    `Turn them off: ${n.accountUrl}`,
  ].join("\n");
  return { subject, text };
}
