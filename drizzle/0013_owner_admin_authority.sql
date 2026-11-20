-- Migration 0013: permission model v2, phase 1 (owner and admin authority).
-- Hand-written. Proposal, risks and tests:
-- docs/proposals/0013-owner-admin-authority-proposal.sql. Rollback:
-- docs/proposals/0013-owner-admin-authority-rollback.sql.
--
-- WHAT CHANGES (who may WRITE; who may READ is unchanged until phase 3):
--   - Owners and admins alone create, edit, assign and delete projects and
--     tasks, manage labels, put labels on tasks and shape checklists.
--   - Managers and employees may work on tasks ASSIGNED TO THEM: move them
--     along the work steps (To do -> In progress -> In review, and back one
--     step), tick checklist items and attach evidence. A database trigger
--     refuses every other column change from them, whatever the request.
--   - Completing a task (-> Done), cancelling and reopening: owners and
--     admins only, and never on a task assigned to themselves.
--   - Only owners grant, change or remove the Admin role; admins manage
--     managers and employees only.
-- No tables, columns or data change. Comments are unchanged.

-- 1. Helper: is the caller the task's assignee (and an active member)?
CREATE FUNCTION private.is_task_assignee(t uuid)
RETURNS boolean
LANGUAGE sql STABLE
SET search_path = ''
AS $$
  SELECT coalesce((
    SELECT tk.assignee_id = (SELECT auth.uid()) AND private.has_project_role(tk.project_id, 'member')
    FROM public.tasks tk WHERE tk.id = t), false)
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION private.is_task_assignee(uuid) FROM PUBLIC, anon;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION private.is_task_assignee(uuid) TO authenticated;
--> statement-breakpoint

-- 2. "May edit a task's definition" (checklist structure, labels): owners
--    and admins only. Was: managers, or the assignee or reporter.
CREATE OR REPLACE FUNCTION private.can_edit_task(t uuid)
RETURNS boolean
LANGUAGE sql STABLE
SET search_path = ''
AS $$
  SELECT coalesce((
    SELECT private.has_project_role(tk.project_id, 'admin')
    FROM public.tasks tk WHERE tk.id = t), false)
$$;
--> statement-breakpoint

-- 3. Tasks. Insert: owners and admins (as reporter). Update: owners and
--    admins, or the assignee (the trigger below limits what they change).
ALTER POLICY tasks_insert ON public.tasks
  WITH CHECK (
    (project_id IN (SELECT private.my_project_ids('admin')))
    AND reporter_id = (SELECT auth.uid())
  );
--> statement-breakpoint
ALTER POLICY tasks_update ON public.tasks
  USING (
    (project_id IN (SELECT private.my_project_ids('admin')))
    OR ((project_id IN (SELECT private.my_project_ids('member'))) AND assignee_id = (SELECT auth.uid()))
  )
  WITH CHECK (
    (project_id IN (SELECT private.my_project_ids('admin')))
    OR ((project_id IN (SELECT private.my_project_ids('member'))) AND assignee_id = (SELECT auth.uid()))
  );
--> statement-breakpoint

-- 4. Assignment: owners and admins only (no more "take an unassigned task").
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
--> statement-breakpoint

-- 5. The work rules. For API callers (auth.uid() set):
--    owners and admins: anything, except completing a task assigned to
--      themselves (nobody approves their own work);
--    everyone else (only the assignee gets here, by the policy): status
--      only, along the work steps; every other column must stay the same.
--    Server-side code without a user (auth.uid() null) isn't affected.
CREATE FUNCTION private.enforce_task_work_rules()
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
--> statement-breakpoint
REVOKE ALL ON FUNCTION private.enforce_task_work_rules() FROM PUBLIC, anon, authenticated;
--> statement-breakpoint
CREATE TRIGGER tasks_enforce_work_rules BEFORE UPDATE ON public.tasks
  FOR EACH ROW EXECUTE FUNCTION private.enforce_task_work_rules();
--> statement-breakpoint

-- 6. Projects: create and edit by owners and admins (delete already admin).
ALTER POLICY projects_insert ON public.projects
  WITH CHECK (workspace_id IN (SELECT private.my_workspace_ids('admin')));
--> statement-breakpoint
ALTER POLICY projects_update ON public.projects
  USING (workspace_id IN (SELECT private.my_workspace_ids('admin')))
  WITH CHECK (workspace_id IN (SELECT private.my_workspace_ids('admin')));
--> statement-breakpoint

-- 7. Labels: managed by owners and admins (task labels follow can_edit_task).
ALTER POLICY labels_insert ON public.labels
  WITH CHECK (workspace_id IN (SELECT private.my_workspace_ids('admin')));
--> statement-breakpoint
ALTER POLICY labels_update ON public.labels
  USING (workspace_id IN (SELECT private.my_workspace_ids('admin')))
  WITH CHECK (workspace_id IN (SELECT private.my_workspace_ids('admin')));
--> statement-breakpoint
ALTER POLICY labels_delete ON public.labels
  USING (workspace_id IN (SELECT private.my_workspace_ids('admin')));
--> statement-breakpoint

-- 8. Checklists: owners and admins shape them (insert/delete via
--    can_edit_task); the assignee may also update, but only to tick.
ALTER POLICY checklist_update ON public.task_checklist_items
  USING (private.can_edit_task(task_id) OR private.is_task_assignee(task_id))
  WITH CHECK (private.can_edit_task(task_id) OR private.is_task_assignee(task_id));
--> statement-breakpoint
CREATE FUNCTION private.enforce_checklist_work_rules()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF (SELECT auth.uid()) IS NOT NULL
     AND NOT private.can_edit_task(OLD.task_id)
     AND (NEW.body IS DISTINCT FROM OLD.body OR NEW.position IS DISTINCT FROM OLD.position)
  THEN
    RAISE EXCEPTION 'Only owners and admins can change checklist items. You can tick them.'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION private.enforce_checklist_work_rules() FROM PUBLIC, anon, authenticated;
--> statement-breakpoint
CREATE TRIGGER task_checklist_items_enforce_work_rules BEFORE UPDATE ON public.task_checklist_items
  FOR EACH ROW EXECUTE FUNCTION private.enforce_checklist_work_rules();
--> statement-breakpoint

-- 9. Attachments: owners, admins and the task's assignee may add files
--    (everyone who can see the task can still download them).
ALTER POLICY attachments_insert ON public.task_attachments
  WITH CHECK (
    (task_id IN (SELECT private.my_task_ids('member')))
    AND uploaded_by = (SELECT auth.uid())
    AND ((task_id IN (SELECT private.my_task_ids('admin'))) OR private.is_task_assignee(task_id))
  );
--> statement-breakpoint

-- 10. Members: admins manage managers and employees only; the Admin and
--     Owner roles are the owner's. Nobody changes their own membership.
ALTER POLICY members_update ON public.workspace_members
  USING (
    (workspace_id IN (SELECT private.my_workspace_ids('admin')))
    AND user_id <> (SELECT auth.uid())
    AND (role IN ('manager', 'member') OR (workspace_id IN (SELECT private.my_workspace_ids('owner'))))
  )
  WITH CHECK (
    (workspace_id IN (SELECT private.my_workspace_ids('admin')))
    AND user_id <> (SELECT auth.uid())
    AND (role IN ('manager', 'member') OR (workspace_id IN (SELECT private.my_workspace_ids('owner'))))
  );
--> statement-breakpoint
ALTER POLICY members_insert ON public.workspace_members
  WITH CHECK (
    (workspace_id IN (SELECT private.my_workspace_ids('admin')))
    AND user_id <> (SELECT auth.uid())
    AND (role IN ('manager', 'member') OR (workspace_id IN (SELECT private.my_workspace_ids('owner'))))
  );
--> statement-breakpoint
ALTER POLICY members_delete ON public.workspace_members
  USING (
    (user_id = (SELECT auth.uid()) AND role <> 'owner')
    OR (
      (workspace_id IN (SELECT private.my_workspace_ids('admin')))
      AND user_id <> (SELECT auth.uid())
      AND (role IN ('manager', 'member') OR (workspace_id IN (SELECT private.my_workspace_ids('owner'))))
    )
  );
--> statement-breakpoint

-- 11. Invitations: admins invite managers and employees; only owners invite
--     admins (owners can't be invited at all: existing check constraint).
ALTER POLICY invites_insert ON public.workspace_invites
  WITH CHECK (
    (workspace_id IN (SELECT private.my_workspace_ids('admin')))
    AND invited_by = (SELECT auth.uid())
    AND accepted_at IS NULL AND accepted_by IS NULL AND revoked_at IS NULL
    AND (role IN ('manager', 'member') OR (workspace_id IN (SELECT private.my_workspace_ids('owner'))))
  );
--> statement-breakpoint
ALTER POLICY invites_update ON public.workspace_invites
  USING (
    (workspace_id IN (SELECT private.my_workspace_ids('admin')))
    AND accepted_at IS NULL
    AND (role IN ('manager', 'member') OR (workspace_id IN (SELECT private.my_workspace_ids('owner'))))
  )
  WITH CHECK (
    (workspace_id IN (SELECT private.my_workspace_ids('admin')))
    AND (role IN ('manager', 'member') OR (workspace_id IN (SELECT private.my_workspace_ids('owner'))))
  );
