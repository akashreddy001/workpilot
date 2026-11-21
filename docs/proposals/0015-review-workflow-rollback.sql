-- Rollback for migration 0015 (review workflow). Restores 0013's task work
-- rules exactly and removes everything 0015 added. Deletes all review records
-- (task_reviews) and the review notifications that point at them. Run in ONE
-- transaction, then remove 0015's row from drizzle.__drizzle_migrations.
-- 0014's enum values stay (Postgres can't remove enum values); unused, they
-- are harmless. Tasks completed by approval stay Done.

DROP TRIGGER IF EXISTS tasks_enforce_insert_status ON public.tasks;
DROP FUNCTION IF EXISTS private.enforce_task_insert_status();
DROP TRIGGER IF EXISTS tasks_notify_submitted ON public.tasks;
DROP FUNCTION IF EXISTS private.notify_task_submitted();

CREATE OR REPLACE FUNCTION private.enforce_task_work_rules()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  uid uuid := (SELECT auth.uid());
BEGIN
  IF uid IS NULL THEN
    RETURN NEW;
  END IF;
  IF private.has_project_role(OLD.project_id, 'admin') THEN
    IF NEW.status = 'done' AND OLD.status IS DISTINCT FROM 'done' AND NEW.assignee_id = uid THEN
      RAISE EXCEPTION 'You can''t approve a task assigned to you. Another owner or admin must complete it.'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.title IS DISTINCT FROM OLD.title
     OR NEW.description IS DISTINCT FROM OLD.description
     OR NEW.priority IS DISTINCT FROM OLD.priority
     OR NEW.due_date IS DISTINCT FROM OLD.due_date
     OR NEW.assignee_id IS DISTINCT FROM OLD.assignee_id
     OR NEW.reporter_id IS DISTINCT FROM OLD.reporter_id
     OR NEW.project_id IS DISTINCT FROM OLD.project_id
     OR NEW.position IS DISTINCT FROM OLD.position
     OR NEW.completed_at IS DISTINCT FROM OLD.completed_at
  THEN
    RAISE EXCEPTION 'Only owners and admins can change a task''s details'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NEW.status IS DISTINCT FROM OLD.status AND NOT (
       (OLD.status = 'todo' AND NEW.status = 'in_progress')
    OR (OLD.status = 'in_progress' AND NEW.status IN ('in_review', 'todo'))
    OR (OLD.status = 'in_review' AND NEW.status = 'in_progress'))
  THEN
    RAISE EXCEPTION 'Only owners and admins can make that status change'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END;
$$;

-- Review notifications point at reviews; remove them with the column.
DELETE FROM public.notifications WHERE review_id IS NOT NULL OR type::text = 'task_submitted';
ALTER TABLE public.notifications DROP CONSTRAINT IF EXISTS notifications_review_types;
DROP INDEX IF EXISTS public.notifications_review_idx;
ALTER TABLE public.notifications DROP COLUMN IF EXISTS review_id;

-- History entries of reviews stay (append-only; they describe what happened).
DROP TABLE IF EXISTS public.task_reviews;
DROP FUNCTION IF EXISTS private.prepare_task_review();
DROP FUNCTION IF EXISTS private.apply_task_review();
DROP FUNCTION IF EXISTS private.task_reviews_are_append_only();
DROP FUNCTION IF EXISTS private.record_task_review();
