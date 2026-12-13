-- Rollback for migration 0022 (notification emails). Removes the email state
-- and the preference; notifications themselves are kept.
-- Run as the database owner, in one transaction. Deploy the app version
-- without notification emails first, or it will fail on the missing columns.
BEGIN;
REVOKE UPDATE (email_notifications) ON public.users FROM authenticated;
ALTER TABLE public.users DROP COLUMN IF EXISTS email_notifications;
DROP INDEX IF EXISTS public.notifications_email_pending_idx;
ALTER TABLE public.notifications
  DROP CONSTRAINT IF EXISTS notifications_email_last_error,
  DROP CONSTRAINT IF EXISTS notifications_email_sent_at,
  DROP CONSTRAINT IF EXISTS notifications_email_attempts,
  DROP CONSTRAINT IF EXISTS notifications_email_status,
  DROP COLUMN IF EXISTS email_last_error,
  DROP COLUMN IF EXISTS email_sent_at,
  DROP COLUMN IF EXISTS email_next_attempt_at,
  DROP COLUMN IF EXISTS email_attempts,
  DROP COLUMN IF EXISTS email_status;
COMMIT;
