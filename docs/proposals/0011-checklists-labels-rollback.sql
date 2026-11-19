-- Rollback for migration 0011 (checklists and labels). Run as `postgres` in
-- one transaction.
--
-- WARNING: this DELETES every checklist item and label (and their links to
-- tasks). Fine before anyone uses the features; after that, prefer a forward
-- fix in a new migration.
--
-- Afterwards, remove 0011's row from drizzle.__drizzle_migrations (the
-- newest row) so `drizzle-kit migrate` would apply it again if wanted, and
-- revert the schema.ts changes.

BEGIN;

-- Tables (their policies, triggers, grants and indexes go with them).
DROP TABLE IF EXISTS public.task_labels;
DROP TABLE IF EXISTS public.labels;
DROP TABLE IF EXISTS public.task_checklist_items;

DROP FUNCTION IF EXISTS private.prepare_task_label();
DROP FUNCTION IF EXISTS private.prepare_label();
DROP FUNCTION IF EXISTS private.checklist_item_changed();
DROP FUNCTION IF EXISTS private.prepare_checklist_item();
DROP FUNCTION IF EXISTS private.can_edit_task(uuid);

-- The 10 foreign-key indexes on existing tables (harmless to keep; dropped
-- here only for an exact return to the state before 0011).
DROP INDEX IF EXISTS public.notifications_workspace_idx;
DROP INDEX IF EXISTS public.notifications_actor_idx;
DROP INDEX IF EXISTS public.projects_owner_idx;
DROP INDEX IF EXISTS public.task_attachments_uploaded_by_idx;
DROP INDEX IF EXISTS public.task_comments_author_idx;
DROP INDEX IF EXISTS public.tasks_reporter_idx;
DROP INDEX IF EXISTS public.workspace_invites_invited_by_idx;
DROP INDEX IF EXISTS public.workspace_invites_accepted_by_idx;
DROP INDEX IF EXISTS public.workspace_invites_department_idx;
DROP INDEX IF EXISTS public.workspace_members_workspace_department_idx;

COMMIT;
