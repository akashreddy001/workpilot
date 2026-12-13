-- PROPOSAL (not applied anywhere): migration 0022, email delivery state for
-- notifications and a per-person email preference. Review only. Rollback:
-- 0022-notification-emails-rollback.sql.
--
-- WHY: task notifications (assigned, mention, submitted for review, approved,
-- rejected, reopened) are emailed through the existing Resend sender. The app
-- needs to remember, per notification, whether its email was sent, how many
-- attempts failed and when to try again, so failures are retried instead of
-- lost and successes are never sent twice. Each person can turn emails off.
--
-- EXISTING ROWS: every notification that exists when this runs gets
-- email_status 'skipped', so no old notification is ever emailed. Only rows
-- inserted afterwards start as 'pending'. (ADD COLUMN with a constant default
-- is a metadata-only change in Postgres 11+: no table rewrite, no long lock.)
--
-- STATES (email_status):
--   pending  waiting to be sent or retried (email_next_attempt_at says when;
--            NULL means now)
--   sent     Resend accepted it (email_sent_at set)
--   skipped  never to be emailed: a type that isn't emailed, the recipient
--            turned emails off or is suspended/removed, too old (over 24 h),
--            or it existed before this migration
--   failed   gave up: a permanent error, or 5 attempts
--
-- NOT TOUCHED: the notification triggers, RLS policies, read_at, existing
-- grants. authenticated can read the new notification columns on its own rows
-- (existing table-level SELECT and RLS) but can't change them; it may change
-- only its own email_notifications (existing users_update_self policy).

-- 1. Notification email state.
ALTER TABLE public.notifications
  ADD COLUMN email_status text NOT NULL DEFAULT 'skipped',
  ADD COLUMN email_attempts smallint NOT NULL DEFAULT 0,
  ADD COLUMN email_next_attempt_at timestamptz,
  ADD COLUMN email_sent_at timestamptz,
  ADD COLUMN email_last_error text;
--> statement-breakpoint
-- New rows (from now on) start as pending.
ALTER TABLE public.notifications ALTER COLUMN email_status SET DEFAULT 'pending';
--> statement-breakpoint
ALTER TABLE public.notifications
  ADD CONSTRAINT notifications_email_status
    CHECK (email_status IN ('pending', 'sent', 'skipped', 'failed')),
  ADD CONSTRAINT notifications_email_attempts
    CHECK (email_attempts BETWEEN 0 AND 10),
  ADD CONSTRAINT notifications_email_sent_at
    CHECK ((email_status = 'sent') = (email_sent_at IS NOT NULL)),
  -- A short error code from Resend (e.g. rate_limit_exceeded), never an
  -- address or message text.
  ADD CONSTRAINT notifications_email_last_error
    CHECK (email_last_error IS NULL OR email_last_error ~ '^[a-z0-9_]{1,64}$');
--> statement-breakpoint
-- The sender's queue: only pending rows, oldest due first. Stays small.
CREATE INDEX notifications_email_pending_idx
  ON public.notifications (email_next_attempt_at NULLS FIRST, created_at)
  WHERE email_status = 'pending';
--> statement-breakpoint
-- 2. Per-person preference (on by default).
ALTER TABLE public.users
  ADD COLUMN email_notifications boolean NOT NULL DEFAULT true;
--> statement-breakpoint
GRANT UPDATE (email_notifications) ON public.users TO authenticated;
