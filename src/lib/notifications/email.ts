import "server-only";

import { sql } from "drizzle-orm";
import { headers } from "next/headers";
import { after } from "next/server";

import { db } from "@/db";
import { disabledEmailSender, getEmailSender, type EmailSender } from "@/lib/email";

import {
  BATCH_SIZE,
  EMAILED_TYPES,
  LEASE_SECONDS,
  composeEmail,
  dailyLimit,
  outcomeFor,
} from "./email-logic";
import type { NotificationType } from "./queries";

// Emails for task notifications (migration 0022).
//
// The database triggers create notifications as before (and the hourly job in
// ./scheduler.ts creates due-soon reminders); each new row starts with
// email_status 'pending'. After a task change, the server action calls
// scheduleNotificationEmails(), which (after the response is sent) runs
// sendPendingNotificationEmails() until the queue is empty (at most 5 passes
// of 20, so a bulk edit of 100 tasks goes out at once). Each pass:
//
//   1. skip  pending rows that must never be emailed: a type that isn't
//            emailed, older than 24 h, recipient turned that kind of email off
//            (task activity / due reminders), a reminder that's no longer true
//            (task finished or submitted, reassigned, re-dated, or the date passed), or
//            the recipient can no longer see the task (private.can_see_task:
//            not an active member, suspended, or outside their view).
//   2. cap   stop if today's (UTC) notification and digest emails reached
//            NOTIFICATION_EMAIL_DAILY_LIMIT (default 80; Resend's free plan
//            allows 100 a day, shared with invitations and sign-up emails).
//   3. claim up to 20 due rows with FOR UPDATE SKIP LOCKED: the attempt is
//            counted and the row is leased for 10 minutes, so no other pass
//            picks it up meanwhile.
//   4. send  one at a time, each with Idempotency-Key notification-<id>, so
//            Resend never sends the same notification twice (24 h window),
//            even if we crash after it accepted the email.
//   5. record sent / retry later (1, 5, 30 min, 2 h) / failed (permanent
//            error or 5 attempts). Rate limits and quotas stop the pass and
//            push the rest back without using up attempts.
//
// Uses the privileged connection: the sender acts for no signed-in user and
// must read other people's addresses. It writes only the email_* columns.

const PACE_MS = 150; // at most ~7 emails a second (Resend allows 10 requests a second)

const emailedTypes = sql.join(
  EMAILED_TYPES.map((t) => sql`${t}`),
  sql`, `,
);

type Claimed = {
  id: string;
  attempts: number;
  type: NotificationType;
  email: string;
  actorName: string | null;
  taskId: string;
  dueDate: string | null;
  taskKey: string;
  taskTitle: string;
  workspaceName: string;
};

export type PassSummary = {
  claimed: number;
  sent: number;
  retry: number;
  failed: number;
  skipped: number;
  capped: boolean;
  /** A rate limit or quota stopped the pass. */
  stopped: boolean;
};

const MAX_PASSES = 5;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Notification and digest emails sent since midnight UTC. Both count toward
 * NOTIFICATION_EMAIL_DAILY_LIMIT, so together they stay inside Resend's quota.
 */
export async function emailsSentTodayUtc(): Promise<number> {
  const [{ n }] = (await db.execute(sql`
    with since as (select date_trunc('day', now() at time zone 'utc') at time zone 'utc' as t)
    select ((select count(*) from public.notifications, since where email_status = 'sent' and email_sent_at >= since.t)
          + (select count(*) from public.notification_digests, since where status = 'sent' and sent_at >= since.t))::int as n`)) as unknown as { n: number }[];
  return n;
}

/** One pass of the queue. Never throws for a single email; returns counts. */
export async function sendPendingNotificationEmails(opts: {
  origin: string;
  sender?: EmailSender;
  limit?: number;
  paceMs?: number;
  /** Tests only: limit the pass to one workspace's notifications. */
  workspaceId?: string;
}): Promise<PassSummary> {
  const sender = opts.sender ?? getEmailSender();
  const summary: PassSummary = { claimed: 0, sent: 0, retry: 0, failed: 0, skipped: 0, capped: false, stopped: false };
  // Email not set up (e.g. development): leave rows pending; they expire
  // to 'skipped' after 24 h if email is never switched on.
  if (sender === disabledEmailSender) return summary;
  const inScope = opts.workspaceId ? sql`and workspace_id = ${opts.workspaceId}` : sql``;

  // 1. Skip what must never be emailed. Only due rows: a row leased by
  // another pass (or waiting to retry) is checked again once it's due.
  const skipped = await db.execute(sql`
    update public.notifications n set email_status = 'skipped', email_next_attempt_at = null
    from public.users u
    where n.email_status = 'pending' and u.id = n.recipient_id
      and (n.email_next_attempt_at is null or n.email_next_attempt_at <= now())
      ${opts.workspaceId ? sql`and n.workspace_id = ${opts.workspaceId}` : sql``}
      and (n.type::text not in (${emailedTypes})
        or n.created_at < now() - interval '24 hours'
        -- Each kind follows its own switch on the Account page.
        or (n.type = 'task_due_soon' and not u.email_due_reminders)
        or (n.type <> 'task_due_soon' and not u.email_notifications)
        -- A reminder is only worth sending while it's still true: the task is
        -- still theirs to do (not finished, not already submitted for review),
        -- still due on that date, and the date hasn't passed. (The in-app
        -- reminder stays either way.)
        or (n.type = 'task_due_soon' and (n.due_date < current_date or not exists (
              select 1 from public.tasks t where t.id = n.task_id and t.assignee_id = n.recipient_id
                and t.due_date = n.due_date and t.status in ('todo', 'in_progress'))))
        -- Same rule as the in-app list: the recipient must still be able to
        -- see the task (active member, nobody suspended, and the task visible
        -- to their role). A mention of someone who can't see the task is
        -- never emailed, so its title doesn't leak.
        or not private.can_see_task(n.task_id, n.recipient_id))`);
  summary.skipped = skipped.count ?? 0;

  // 2. Daily cap.
  const limit = opts.limit ?? dailyLimit(process.env.NOTIFICATION_EMAIL_DAILY_LIMIT);
  const room = Math.min(BATCH_SIZE, limit - (await emailsSentTodayUtc()));
  if (room <= 0) {
    summary.capped = true;
    return summary;
  }

  // 3. Claim.
  const claimed = (await db.execute(sql`
    with due as (
      select id from public.notifications
      where email_status = 'pending' and (email_next_attempt_at is null or email_next_attempt_at <= now()) ${inScope}
      order by email_next_attempt_at nulls first, created_at
      limit ${room}
      for update skip locked
    ), leased as (
      update public.notifications n
      set email_attempts = n.email_attempts + 1,
          email_next_attempt_at = now() + make_interval(secs => ${LEASE_SECONDS})
      from due where n.id = due.id
      returning n.id, n.email_attempts, n.type, n.recipient_id, n.actor_id, n.task_id, n.workspace_id, n.due_date, n.created_at
    )
    select l.id, l.email_attempts as attempts, l.type, r.email,
           nullif(btrim(a.name), '') as "actorName",
           t.id as "taskId", to_char(l.due_date, 'YYYY-MM-DD') as "dueDate", p.key || '-' || t.number as "taskKey", t.title as "taskTitle", w.name as "workspaceName"
    from leased l
    join public.users r on r.id = l.recipient_id
    left join public.users a on a.id = l.actor_id
    join public.tasks t on t.id = l.task_id
    join public.projects p on p.id = t.project_id
    join public.workspaces w on w.id = l.workspace_id
    order by l.created_at`)) as unknown as Claimed[];
  summary.claimed = claimed.length;

  // 4–5. Send and record.
  const origin = opts.origin.replace(/\/+$/, "");
  const todayUtc = new Date().toISOString().slice(0, 10); // like due dates
  for (let i = 0; i < claimed.length; i++) {
    const n = claimed[i];
    const message = composeEmail({
      type: n.type,
      actorName: n.actorName,
      taskKey: n.taskKey,
      taskTitle: n.taskTitle,
      workspaceName: n.workspaceName,
      taskUrl: `${origin}/tasks/${n.taskId}`,
      accountUrl: `${origin}/account`,
      dueDate: n.dueDate,
      today: todayUtc,
    });
    let result;
    try {
      result = await sender.send({ to: n.email, ...message, idempotencyKey: `notification-${n.id}` });
    } catch {
      result = { sent: false as const, reason: "The email couldn't be sent.", code: "sender_error", retryable: true };
    }
    const outcome = outcomeFor(result, n.attempts, new Date());
    const mine = sql`id = ${n.id} and email_status = 'pending' and email_attempts = ${n.attempts}`;

    if (outcome.kind === "sent") {
      await db.execute(sql`update public.notifications
        set email_status = 'sent', email_sent_at = now(), email_next_attempt_at = null, email_last_error = null
        where ${mine}`);
      summary.sent++;
    } else if (outcome.kind === "failed") {
      await db.execute(sql`update public.notifications
        set email_status = 'failed', email_next_attempt_at = null, email_last_error = ${outcome.code}
        where ${mine}`);
      summary.failed++;
    } else {
      // Rate limits and quotas: put this one and the rest of the batch back,
      // without counting the attempt, and stop.
      const rows = outcome.stopBatch ? claimed.slice(i) : [n];
      for (const r of rows) {
        await db.execute(sql`update public.notifications
          set email_next_attempt_at = now() + make_interval(secs => ${outcome.delaySeconds}),
              email_last_error = ${outcome.code},
              email_attempts = email_attempts - ${outcome.countAttempt ? 0 : 1}
          where id = ${r.id} and email_status = 'pending' and email_attempts = ${r.attempts}`);
        summary.retry++;
      }
      if (outcome.stopBatch) {
        summary.stopped = true;
        break;
      }
    }
    if (i < claimed.length - 1) await sleep(opts.paceMs ?? PACE_MS);
  }

  if (summary.sent || summary.retry || summary.failed) {
    console.info(JSON.stringify({ level: "info", event: "notification_emails", ...summary }));
  }
  return summary;
}

/** Whether an email provider is configured (EMAIL_PROVIDER set and not "disabled"). */
export function emailConfigured(): boolean {
  return Boolean(process.env.EMAIL_PROVIDER) && process.env.EMAIL_PROVIDER !== "disabled";
}

let running: Promise<unknown> | null = null;

/**
 * Passes until the queue is empty (at most 5), so a bulk edit isn't left
 * waiting. If a drain is already running in this process, waits for it
 * instead of starting another (rows it didn't take wait for the next one).
 * Never throws.
 */
export async function drainNotificationEmails(origin: string): Promise<void> {
  if (running) {
    await running;
    return;
  }
  const drain = async () => {
    for (let i = 0; i < MAX_PASSES; i++) {
      const pass = await sendPendingNotificationEmails({ origin });
      if (pass.claimed < BATCH_SIZE || pass.capped || pass.stopped) return;
    }
  };
  try {
    running = drain();
    await running;
  } catch (error) {
    console.error(JSON.stringify({ level: "error", event: "notification_emails_failed", error: error instanceof Error ? error.name : "unknown" }));
  } finally {
    running = null;
  }
}

/**
 * Call from a server action after a task change. Drains the queue after the
 * response is sent; never throws into the action.
 */
export function scheduleNotificationEmails() {
  if (!emailConfigured()) return;
  after(async () => {
    try {
      const configured = process.env.NEXT_PUBLIC_SITE_URL?.replace(/\/+$/, "");
      const origin = configured || (await headers()).get("origin");
      if (origin) await drainNotificationEmails(origin);
    } catch (error) {
      console.error(JSON.stringify({ level: "error", event: "notification_emails_failed", error: error instanceof Error ? error.name : "unknown" }));
    }
  });
}
