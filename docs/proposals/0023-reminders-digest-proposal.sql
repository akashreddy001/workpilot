-- PROPOSAL (not applied anywhere): migration 0023, due-date reminder and daily
-- digest emails. Review only. Rollback: 0023-reminders-digest-rollback.sql.
--
-- WHY: an hourly job inside the app (1) creates due-soon reminders for every
-- assignee, not only for people who open WorkPilot, and emails them through
-- the existing notification-email queue (0022), and (2) sends one digest email
-- a day to people who ask for it. Each person chooses, separately:
--   email_notifications   task activity emails (exists since 0022)
--   email_due_reminders   "due tomorrow / due today" emails   (new, on)
--   email_digest          one summary email a day             (new, off: opt-in)
--
-- DUPLICATE PROTECTION: due reminders already have a unique index (one per
-- person, task and due date, notifications_due_soon_once_idx, 0007). Digests
-- get one row per person per UTC day (unique index below), claimed with the
-- same lease/retry pattern as 0022 and sent with a Resend idempotency key.
-- Two job runs at once, or a restart mid-run, can't send anything twice.
--
-- ACCESS: notification_digests is server-only. RLS is on with no policies, and
-- anon/authenticated get no grants (0003 removed their default privileges), so
-- the Data API and signed-in users can't read or write it. backup_reader gets
-- SELECT automatically through its default privileges (production only).
-- authenticated may update only its own two new preference columns (existing
-- users_update_self policy), as with email_notifications.
--
-- NOT TOUCHED: notifications, their triggers and existing grants and policies.

-- 1. Preferences.
ALTER TABLE public.users
  ADD COLUMN email_due_reminders boolean NOT NULL DEFAULT true,
  ADD COLUMN email_digest boolean NOT NULL DEFAULT false;
--> statement-breakpoint
GRANT UPDATE (email_due_reminders, email_digest) ON public.users TO authenticated;
--> statement-breakpoint
-- 2. One digest per person per UTC day, with its delivery state.
--   pending  waiting to be sent or retried (next_attempt_at; NULL means now)
--   sent     Resend accepted it (sent_at set)
--   skipped  nothing to report, digest turned off, or the person is suspended
--   failed   gave up: a permanent error, or 5 attempts
CREATE TABLE public.notification_digests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL
    CONSTRAINT notification_digests_user_id_users_id_fk REFERENCES public.users(id) ON DELETE CASCADE,
  digest_date date NOT NULL,
  status text NOT NULL DEFAULT 'pending',
  attempts smallint NOT NULL DEFAULT 0,
  next_attempt_at timestamptz,
  sent_at timestamptz,
  last_error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT notification_digests_status CHECK (status IN ('pending', 'sent', 'skipped', 'failed')),
  CONSTRAINT notification_digests_attempts CHECK (attempts BETWEEN 0 AND 10),
  CONSTRAINT notification_digests_sent_at CHECK ((status = 'sent') = (sent_at IS NOT NULL)),
  -- A short error code from Resend, never an address or message text.
  CONSTRAINT notification_digests_last_error CHECK (last_error IS NULL OR last_error ~ '^[a-z0-9_]{1,64}$')
);
--> statement-breakpoint
CREATE UNIQUE INDEX notification_digests_user_date_idx ON public.notification_digests (user_id, digest_date);
--> statement-breakpoint
-- The sender's queue: only pending rows, oldest due first. Stays small.
CREATE INDEX notification_digests_pending_idx
  ON public.notification_digests (next_attempt_at NULLS FIRST, created_at)
  WHERE status = 'pending';
--> statement-breakpoint
ALTER TABLE public.notification_digests ENABLE ROW LEVEL SECURITY;
