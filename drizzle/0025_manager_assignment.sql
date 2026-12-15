-- Migration 0025: managers create and assign tasks in their own department.
-- Hand-written. Rollback: docs/proposals/0025-manager-assignment-rollback.sql.
--
-- WHAT CHANGES
--   - A manager can create tasks in projects of THEIR OWN department, and
--     assign, reassign or unassign tasks there that are To do or In progress.
--   - They can assign only active people who belong to that same department
--     (themselves included; they still can't review their own work).
--   - Access granted to another department's project stays view-only.
-- UNCHANGED: owners and admins; editing a task's other details, its
--   checklist and labels, deleting tasks, projects (owners and admins only);
--   who sees what; the review rules and submission lock; all existing rows.
-- No table, column or row is changed: two functions are added, two replaced,
-- two policies altered.

-- 1. Is the caller an active manager of this project's own department?
--    SECURITY DEFINER like 0018/0024's helpers: returns only yes/no.
CREATE FUNCTION private.manages_project(p uuid)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.projects pr
    JOIN public.workspaces w ON w.id = pr.workspace_id AND w.suspended_at IS NULL
    JOIN public.workspace_members m ON m.workspace_id = pr.workspace_id AND m.status = 'active'
    JOIN public.users u ON u.id = m.user_id AND u.suspended_at IS NULL
    WHERE pr.id = p
      AND m.user_id = (SELECT auth.uid())
      AND m.role = 'manager'
      AND pr.department_id IS NOT NULL
      AND pr.department_id = m.department_id)
$$;
--> statement-breakpoint
-- 2. May the caller, as its manager, give this project's work to this person?
--    NULL (nobody) is allowed.
CREATE FUNCTION private.manager_can_assign(p uuid, assignee uuid)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT private.manages_project(p) AND (assignee IS NULL OR EXISTS (
    SELECT 1
    FROM public.projects pr
    JOIN public.workspace_members m ON m.workspace_id = pr.workspace_id AND m.status = 'active'
    JOIN public.users u ON u.id = m.user_id AND u.suspended_at IS NULL
    WHERE pr.id = p AND m.user_id = assignee AND m.department_id = pr.department_id))
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION private.manages_project(uuid), private.manager_can_assign(uuid, uuid) FROM PUBLIC, anon;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION private.manages_project(uuid), private.manager_can_assign(uuid, uuid) TO authenticated;
--> statement-breakpoint

-- 3. Creating. A manager's new task starts in To do, reported by them.
ALTER POLICY tasks_insert ON public.tasks
  WITH CHECK (
    reporter_id = (SELECT auth.uid())
    AND (project_id IN (SELECT private.my_project_ids('admin'::text))
         OR (status = 'todo' AND private.manager_can_assign(project_id, assignee_id))));
--> statement-breakpoint

-- 4. Assigning. The policy lets a manager's update reach the triggers below,
--    which allow the assignee to change and nothing else.
ALTER POLICY tasks_update ON public.tasks
  USING (
    project_id IN (SELECT private.my_project_ids('admin'::text))
    OR (id IN (SELECT private.my_visible_task_ids()) AND assignee_id = (SELECT auth.uid()))
    OR private.manages_project(project_id))
  WITH CHECK (
    project_id IN (SELECT private.my_project_ids('admin'::text))
    OR (id IN (SELECT private.my_visible_task_ids()) AND assignee_id = (SELECT auth.uid()))
    OR private.manages_project(project_id));
--> statement-breakpoint
CREATE OR REPLACE FUNCTION private.enforce_task_assignment()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF (SELECT auth.uid()) IS NOT NULL
     AND NEW.assignee_id IS DISTINCT FROM OLD.assignee_id
     AND NOT private.has_project_role(NEW.project_id, 'admin')
     AND NOT (OLD.status IN ('todo', 'in_progress')
              AND private.manager_can_assign(OLD.project_id, NEW.assignee_id))
  THEN
    RAISE EXCEPTION 'Only owners, admins and the department''s manager can assign tasks, and managers only within their department'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
-- As in 0024, except the two parts that mention 0025 or manages_project.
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
     OR (NEW.assignee_id IS DISTINCT FROM OLD.assignee_id AND NOT private.manages_project(OLD.project_id))
     OR NEW.reporter_id IS DISTINCT FROM OLD.reporter_id
     OR NEW.project_id IS DISTINCT FROM OLD.project_id
     OR NEW.position IS DISTINCT FROM OLD.position
     OR (NEW.completed_at IS DISTINCT FROM OLD.completed_at AND NOT reviewed)
  THEN
    RAISE EXCEPTION 'Only owners and admins can change a task''s details'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NEW.status IS DISTINCT FROM OLD.status AND NOT reviewed THEN
    -- Since 0025 a manager's reassignment also reaches this point: the work
    -- steps stay the assignee's alone.
    IF OLD.assignee_id IS DISTINCT FROM uid THEN
      RAISE EXCEPTION 'Only the assignee can change this task''s status'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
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
