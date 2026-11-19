-- Rollback for migration 0009 (activity history). Deletes ALL history.
-- Run as the database owner, in one transaction.
BEGIN;
DROP TRIGGER IF EXISTS tasks_log_activity ON public.tasks;
DROP TRIGGER IF EXISTS task_comments_log_activity ON public.task_comments;
DROP TRIGGER IF EXISTS task_attachments_log_activity ON public.task_attachments;
DROP TRIGGER IF EXISTS projects_log_activity ON public.projects;
DROP TABLE IF EXISTS public.activity_log;  -- drops its own guard triggers
DROP FUNCTION IF EXISTS private.log_task_activity();
DROP FUNCTION IF EXISTS private.log_comment_activity();
DROP FUNCTION IF EXISTS private.log_attachment_activity();
DROP FUNCTION IF EXISTS private.log_project_activity();
DROP FUNCTION IF EXISTS private.activity_log_is_append_only();
DROP TYPE IF EXISTS public.activity_action;
COMMIT;
