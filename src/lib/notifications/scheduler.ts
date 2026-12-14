import "server-only";

import { createTodaysDigests, sendPendingDigests } from "./digest";
import { drainNotificationEmails, emailConfigured } from "./email";
import { BATCH_SIZE } from "./email-logic";
import { syncAllDueSoon } from "./queries";

// The hourly job (started from src/instrumentation.ts in production).
//
// Each run:
//   1. creates due-soon reminders for every assignee whose open task is due
//      today or tomorrow (UTC), so people who don't open WorkPilot get them
//      too (in the app, and by email if their due-reminder switch is on);
//   2. once the hour reaches DIGEST_HOUR_UTC, creates today's digest for
//      everyone who turned it on (./digest.ts);
//   3. drains the notification email queue (./email.ts), which also retries
//      anything waiting since the last task change;
//   4. sends pending digests (task emails go first: both share the daily cap).
//
// Nothing here relies on running exactly once. Reminders are unique per
// person, task and due date, digests per person and day; emails are claimed with FOR UPDATE SKIP LOCKED
// and sent with an idempotency key. So a restart, a deploy overlapping the old
// server, or two servers running at once can't send anything twice, and a
// missed run is caught up by the next one.
//
// Railway runs one long-lived server, so a timer is enough: no cron service,
// no public endpoint, no secret. If the server is down, so is the site.

const FIRST_RUN_MS = 60 * 1000; // a minute after start, once the server is up
const EVERY_MS = 60 * 60 * 1000;

export type JobSummary = { reminders: number; digestsCreated: number; digestsSent: number; emailed: boolean };

const MAX_DIGEST_BATCHES = 5; // 100 digests per run; the rest go next hour

/** One run of the hourly job. Never throws. */
export async function runScheduledJobs(): Promise<JobSummary> {
  const summary: JobSummary = { reminders: 0, digestsCreated: 0, digestsSent: 0, emailed: false };
  try {
    summary.reminders = await syncAllDueSoon();
    summary.digestsCreated = await createTodaysDigests();
    const origin = process.env.NEXT_PUBLIC_SITE_URL?.replace(/\/+$/, "");
    if (emailConfigured() && origin) {
      // Task emails first: they're time-sensitive and share the daily cap.
      await drainNotificationEmails(origin);
      for (let i = 0; i < MAX_DIGEST_BATCHES; i++) {
        const batch = await sendPendingDigests({ origin });
        summary.digestsSent += batch.sent;
        if (batch.claimed < BATCH_SIZE || batch.capped || batch.stopped) break;
      }
      summary.emailed = true;
    }
    console.info(JSON.stringify({ level: "info", event: "scheduled_jobs", ...summary, siteUrlSet: Boolean(origin) }));
  } catch (error) {
    console.error(JSON.stringify({ level: "error", event: "scheduled_jobs_failed", error: error instanceof Error ? error.name : "unknown" }));
  }
  return summary;
}

const started = Symbol.for("workpilot.scheduler.started");

/**
 * Start the hourly job once per server process. Only in production
 * (`next start`), so `next dev` and tests never run it; SCHEDULER=off turns it
 * off there too.
 */
export function startScheduler(): void {
  if (process.env.NODE_ENV !== "production" || process.env.SCHEDULER === "off") return;
  const g = globalThis as typeof globalThis & { [started]?: boolean };
  if (g[started]) return;
  g[started] = true;

  const tick = async () => {
    await runScheduledJobs();
    setTimeout(tick, EVERY_MS).unref();
  };
  setTimeout(tick, FIRST_RUN_MS).unref();
}
