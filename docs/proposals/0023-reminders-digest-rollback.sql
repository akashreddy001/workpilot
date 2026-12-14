-- Rollback for migration 0023 (due-date reminder and digest emails). Removes
-- the digest table (its delivery history is lost) and the two preferences.
-- Due-soon notifications themselves are kept.
-- Run as the database owner, in one transaction. Deploy the app version
-- without reminders/digests first, or it will fail on the missing objects.
BEGIN;
DROP TABLE IF EXISTS public.notification_digests;
REVOKE UPDATE (email_due_reminders, email_digest) ON public.users FROM authenticated;
ALTER TABLE public.users
  DROP COLUMN IF EXISTS email_digest,
  DROP COLUMN IF EXISTS email_due_reminders;
COMMIT;
