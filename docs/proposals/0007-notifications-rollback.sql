-- Rollback for migration 0007 (notifications). Deletes all notifications.
-- Run as the database owner, in one transaction.
BEGIN;
DROP TRIGGER IF EXISTS task_comments_notify ON public.task_comments;
DROP TRIGGER IF EXISTS tasks_notify_assigned ON public.tasks;
DROP FUNCTION IF EXISTS private.notify_task_comment();
DROP FUNCTION IF EXISTS private.notify_task_assigned();
DROP TABLE IF EXISTS public.notifications;
DROP TYPE IF EXISTS public.notification_type;
COMMIT;
