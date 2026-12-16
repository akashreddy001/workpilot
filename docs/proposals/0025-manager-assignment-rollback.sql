-- Rollback of 0025: only owners and admins create and assign tasks again.
-- Keeps every task managers created or assigned. Deploy the previous app first.
BEGIN;
ALTER POLICY tasks_update ON public.tasks
  USING (
    project_id IN (SELECT private.my_project_ids('admin'::text))
    OR (id IN (SELECT private.my_visible_task_ids()) AND assignee_id = (SELECT auth.uid())))
  WITH CHECK (
    project_id IN (SELECT private.my_project_ids('admin'::text))
    OR (id IN (SELECT private.my_visible_task_ids()) AND assignee_id = (SELECT auth.uid())));
ALTER POLICY tasks_insert ON public.tasks
  WITH CHECK (project_id IN (SELECT private.my_project_ids('admin'::text)) AND reporter_id = (SELECT auth.uid()));
CREATE OR REPLACE FUNCTION private.enforce_task_assignment()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF (SELECT auth.uid()) IS NOT NULL
     AND NEW.assignee_id IS DISTINCT FROM OLD.assignee_id
     AND NOT private.has_project_role(NEW.project_id, 'admin')
  THEN
    RAISE EXCEPTION 'Only owners and admins can assign tasks'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END;
$$;
CREATE OR REPLACE FUNCTION private.enforce_task_work_rules()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  uid uuid := (SELECT auth.uid());
  reviewed boolean := false;
BEGIN
  IF uid IS NULL THEN
    RETURN NEW;
  END IF;
  IF private.has_project_role(OLD.project_id, 'admin') THEN
    IF NEW.status IS DISTINCT FROM OLD.status THEN
      IF NEW.status = 'done' THEN
        IF NEW.assignee_id = uid THEN
          RAISE EXCEPTION 'You can''t approve a task assigned to you. Another owner or admin must complete it.'
            USING ERRCODE = 'insufficient_privilege';
        END IF;
        IF NOT EXISTS (SELECT 1 FROM public.task_reviews r WHERE r.task_id = NEW.id AND r.decision = 'approved'
                       AND r.reviewer_id = uid AND r.created_at = now()) THEN
          RAISE EXCEPTION 'A task is completed by approving it from review'
            USING ERRCODE = 'insufficient_privilege';
        END IF;
      ELSIF OLD.status = 'done' THEN
        IF NOT EXISTS (SELECT 1 FROM public.task_reviews r WHERE r.task_id = NEW.id AND r.decision = 'reopened'
                       AND r.reviewer_id = uid AND r.created_at = now()) THEN
          RAISE EXCEPTION 'Use Reopen to reopen a completed task'
            USING ERRCODE = 'insufficient_privilege';
        END IF;
      ELSIF OLD.status = 'in_review' AND NEW.status IN ('in_progress', 'todo')
            AND OLD.assignee_id IS DISTINCT FROM uid THEN
        IF NOT EXISTS (SELECT 1 FROM public.task_reviews r WHERE r.task_id = NEW.id AND r.decision = 'rejected'
                       AND r.reviewer_id = uid AND r.created_at = now()) THEN
          RAISE EXCEPTION 'Send submitted work back with feedback (Request changes)'
            USING ERRCODE = 'insufficient_privilege';
        END IF;
      END IF;
    END IF;
    RETURN NEW;
  END IF;
  IF OLD.status = 'in_review' AND NEW.status IN ('done', 'in_progress', 'todo') THEN
    reviewed := EXISTS (
      SELECT 1 FROM public.task_reviews r
      WHERE r.task_id = NEW.id AND r.reviewer_id = uid AND r.created_at = now()
        AND ((r.decision = 'approved' AND NEW.status = 'done')
             OR (r.decision = 'rejected' AND NEW.status::text = coalesce(r.return_to, 'in_progress'))));
  END IF;
  IF NEW.title IS DISTINCT FROM OLD.title
     OR NEW.description IS DISTINCT FROM OLD.description
     OR NEW.priority IS DISTINCT FROM OLD.priority
     OR NEW.due_date IS DISTINCT FROM OLD.due_date
     OR NEW.assignee_id IS DISTINCT FROM OLD.assignee_id
     OR NEW.reporter_id IS DISTINCT FROM OLD.reporter_id
     OR NEW.project_id IS DISTINCT FROM OLD.project_id
     OR NEW.position IS DISTINCT FROM OLD.position
     OR (NEW.completed_at IS DISTINCT FROM OLD.completed_at AND NOT reviewed)
  THEN
    RAISE EXCEPTION 'Only owners and admins can change a task''s details'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NEW.status IS DISTINCT FROM OLD.status AND NOT reviewed THEN
    IF OLD.status = 'in_review' THEN
      RAISE EXCEPTION 'Submitted work is locked until a reviewer responds'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF NOT ((OLD.status = 'todo' AND NEW.status = 'in_progress')
            OR (OLD.status = 'in_progress' AND NEW.status IN ('in_review', 'todo')))
    THEN
      RAISE EXCEPTION 'Only owners and admins can make that status change'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
DROP FUNCTION private.manager_can_assign(uuid, uuid);
DROP FUNCTION private.manages_project(uuid);
COMMIT;
