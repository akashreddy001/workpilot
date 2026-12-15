import "server-only";

import { sql } from "drizzle-orm";

import { db } from "@/db";
import { disabledEmailSender, getEmailSender, type EmailSender } from "@/lib/email";

import { composeDigest, digestHour, type DigestItem } from "./digest-logic";
import { emailsSentTodayUtc } from "./email";
import { BATCH_SIZE, LEASE_SECONDS, dailyLimit, outcomeFor } from "./email-logic";

// The daily digest (migration 0023), run by the hourly job (./scheduler.ts).
//
//   1. create  once the hour reaches DIGEST_HOUR_UTC (default 2), one
//              notification_digests row for today per person with the digest
//              on, not suspended, and an active member of a live workspace.
//              Unique per person and day, so it's created once however often
//              the job runs.
//   2. skip    pending rows whose person turned the digest off or was
//              suspended, or that are from an earlier day (never sent late).
//   3. claim   like task emails: within the shared daily cap, FOR UPDATE SKIP
//              LOCKED, attempt counted, leased for 10 minutes.
//   4. send    the person's tasks, as of now; nothing to report → 'skipped'.
//              Idempotency-Key digest-<id>, so Resend sends it once.
//   5. record  sent / retry / failed, with the same rules as task emails.
//
// Uses the privileged connection (no signed-in user); every task listed must
// pass private.can_see_task for the recipient, like the app itself.

const PACE_MS = 150;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Tests only: limit a run to these people. */
type Scope = { userIds?: string[] };
const scoped = (column: string, s: Scope) =>
  s.userIds?.length
    ? sql`and ${sql.raw(column)} in (${sql.join(s.userIds.map((id) => sql`${id}::uuid`), sql`, `)})`
    : sql``;

/** Step 1. Returns how many digests were created. */
export async function createTodaysDigests(opts: Scope & { now?: Date; hour?: number } = {}): Promise<number> {
  const now = opts.now ?? new Date();
  if (now.getUTCHours() < (opts.hour ?? digestHour(process.env.DIGEST_HOUR_UTC))) return 0;
  const rows = await db.execute(sql`
    insert into public.notification_digests (user_id, digest_date)
    select u.id, ${now.toISOString().slice(0, 10)}::date
    from public.users u
    where u.email_digest and u.suspended_at is null ${scoped("u.id", opts)}
      and exists (select 1 from public.workspace_members m join public.workspaces w on w.id = m.workspace_id
                  where m.user_id = u.id and m.status = 'active' and w.suspended_at is null)
    on conflict (user_id, digest_date) do nothing
    returning id`);
  return rows.length;
}

/** What one person's digest lists for `day` (YYYY-MM-DD), as of now. */
export async function digestItems(userId: string, day: string): Promise<DigestItem[]> {
  return (await db.execute(sql`
    select w.name as "workspaceName", t.id as "taskId", p.key || '-' || t.number as "taskKey", t.title as "taskTitle",
           to_char(t.due_date, 'YYYY-MM-DD') as "dueDate",
           case when t.status = 'in_review' then 'review'
                when t.due_date < ${day}::date then 'overdue'
                when t.due_date = ${day}::date then 'today'
                else 'week' end as section
    from public.workspace_members m
    join public.workspaces w on w.id = m.workspace_id
    join public.projects p on p.workspace_id = m.workspace_id
    join public.tasks t on t.project_id = p.id
    where m.user_id = ${userId} and m.status = 'active'
      and (
        -- Their own open work that's overdue or due within 7 days (work they've
        -- submitted for review is waiting on someone else, so it's left out).
        (t.assignee_id = ${userId} and t.status in ('todo', 'in_progress') and t.due_date <= ${day}::date + 7)
        -- Owners and admins review, and managers their department's work
        -- (0024); never their own task.
        or (t.status = 'in_review' and t.assignee_id is distinct from ${userId}
            and (m.role in ('owner', 'admin') or (t.assignee_id is not null and private.is_department_reviewer(t.id, ${userId}))))
      )
      and private.can_see_task(t.id, ${userId})
    order by w.name, t.due_date nulls last, p.key, t.number`)) as unknown as DigestItem[];
}

export type DigestSummary = { claimed: number; sent: number; empty: number; retry: number; failed: number; skipped: number; capped: boolean; stopped: boolean };

/** Steps 2–5, one batch. Never throws for a single email. */
export async function sendPendingDigests(opts: Scope & { origin: string; sender?: EmailSender; limit?: number; paceMs?: number }): Promise<DigestSummary> {
  const sender = opts.sender ?? getEmailSender();
  const summary: DigestSummary = { claimed: 0, sent: 0, empty: 0, retry: 0, failed: 0, skipped: 0, capped: false, stopped: false };
  if (sender === disabledEmailSender) return summary;

  // 2. Skip.
  const skipped = await db.execute(sql`
    update public.notification_digests g set status = 'skipped', next_attempt_at = null
    from public.users u
    where g.status = 'pending' and u.id = g.user_id ${scoped("g.user_id", opts)}
      and (g.next_attempt_at is null or g.next_attempt_at <= now())
      and (not u.email_digest or u.suspended_at is not null or g.digest_date < (now() at time zone 'utc')::date)`);
  summary.skipped = skipped.count ?? 0;

  // 3. Cap and claim.
  const limit = opts.limit ?? dailyLimit(process.env.NOTIFICATION_EMAIL_DAILY_LIMIT);
  const room = Math.min(BATCH_SIZE, limit - (await emailsSentTodayUtc()));
  if (room <= 0) {
    summary.capped = true;
    return summary;
  }
  const claimed = (await db.execute(sql`
    with due as (
      select id from public.notification_digests
      where status = 'pending' and (next_attempt_at is null or next_attempt_at <= now()) ${scoped("user_id", opts)}
      order by next_attempt_at nulls first, created_at
      limit ${room}
      for update skip locked
    ), leased as (
      update public.notification_digests g
      set attempts = g.attempts + 1, next_attempt_at = now() + make_interval(secs => ${LEASE_SECONDS})
      from due where g.id = due.id
      returning g.id, g.attempts, g.user_id, g.digest_date
    )
    select l.id, l.attempts, l.user_id as "userId", to_char(l.digest_date, 'YYYY-MM-DD') as day, u.email
    from leased l join public.users u on u.id = l.user_id`)) as unknown as { id: string; attempts: number; userId: string; day: string; email: string }[];
  summary.claimed = claimed.length;

  // 4–5. Send and record.
  const origin = opts.origin.replace(/\/+$/, "");
  for (let i = 0; i < claimed.length; i++) {
    const d = claimed[i];
    const mine = sql`id = ${d.id} and status = 'pending' and attempts = ${d.attempts}`;
    const message = composeDigest({ items: await digestItems(d.userId, d.day), origin, accountUrl: `${origin}/account` });
    if (!message) {
      await db.execute(sql`update public.notification_digests set status = 'skipped', next_attempt_at = null where ${mine}`);
      summary.empty++;
      continue;
    }
    let result;
    try {
      result = await sender.send({ to: d.email, ...message, idempotencyKey: `digest-${d.id}` });
    } catch {
      result = { sent: false as const, reason: "The email couldn't be sent.", code: "sender_error", retryable: true };
    }
    const outcome = outcomeFor(result, d.attempts, new Date());
    if (outcome.kind === "sent") {
      await db.execute(sql`update public.notification_digests
        set status = 'sent', sent_at = now(), next_attempt_at = null, last_error = null where ${mine}`);
      summary.sent++;
    } else if (outcome.kind === "failed") {
      await db.execute(sql`update public.notification_digests
        set status = 'failed', next_attempt_at = null, last_error = ${outcome.code} where ${mine}`);
      summary.failed++;
    } else {
      const rows = outcome.stopBatch ? claimed.slice(i) : [d];
      for (const r of rows) {
        await db.execute(sql`update public.notification_digests
          set next_attempt_at = now() + make_interval(secs => ${outcome.delaySeconds}),
              last_error = ${outcome.code},
              attempts = attempts - ${outcome.countAttempt ? 0 : 1}
          where id = ${r.id} and status = 'pending' and attempts = ${r.attempts}`);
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
    console.info(JSON.stringify({ level: "info", event: "digest_emails", ...summary }));
  }
  return summary;
}
