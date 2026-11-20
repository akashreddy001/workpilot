-- Rollback for migration 0013 (owner and admin authority).
-- (enforce_task_assignment's body keeps the CRLF line endings it was stored
-- with, so the restored text is byte-identical.)
-- Restores every policy and function exactly as it was after 0012 (taken
-- from the live development database on 2026-11-21) and drops what 0013
-- added. No data changes. Run in ONE transaction, then remove 0013's row from
-- drizzle.__drizzle_migrations.

DROP TRIGGER IF EXISTS tasks_enforce_work_rules ON public.tasks;
DROP TRIGGER IF EXISTS task_checklist_items_enforce_work_rules ON public.task_checklist_items;
DROP FUNCTION IF EXISTS private.enforce_task_work_rules();
DROP FUNCTION IF EXISTS private.enforce_checklist_work_rules();

CREATE OR REPLACE FUNCTION private.can_edit_task(t uuid)
RETURNS boolean
LANGUAGE sql STABLE
SET search_path = ''
AS $$
  SELECT coalesce((
    SELECT private.has_project_role(tk.project_id, 'manager')
        OR (private.has_project_role(tk.project_id, 'member')
            AND (tk.assignee_id = (SELECT auth.uid()) OR tk.reporter_id = (SELECT auth.uid())))
    FROM public.tasks tk WHERE tk.id = t), false)
$$;

CREATE OR REPLACE FUNCTION private.enforce_task_assignment()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  uid uuid := (SELECT auth.uid());
BEGIN
  IF uid IS NOT NULL
     AND NEW.assignee_id IS DISTINCT FROM OLD.assignee_id
     AND NOT private.has_project_role(NEW.project_id, 'manager')
     AND NOT (OLD.assignee_id IS NULL AND NEW.assignee_id = uid)
  THEN
    RAISE EXCEPTION 'Only managers and admins can reassign tasks'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END;
$$;

ALTER POLICY tasks_insert ON public.tasks
  WITH CHECK ((project_id IN (SELECT private.my_project_ids('member'))) AND (reporter_id = (SELECT auth.uid()))
    AND ((assignee_id IS NULL) OR (assignee_id = (SELECT auth.uid())) OR (project_id IN (SELECT private.my_project_ids('manager')))));
ALTER POLICY tasks_update ON public.tasks
  USING ((project_id IN (SELECT private.my_project_ids('manager'))) OR ((project_id IN (SELECT private.my_project_ids('member')))
    AND ((assignee_id = (SELECT auth.uid())) OR (reporter_id = (SELECT auth.uid())) OR (assignee_id IS NULL))))
  WITH CHECK ((project_id IN (SELECT private.my_project_ids('manager'))) OR ((project_id IN (SELECT private.my_project_ids('member')))
    AND ((assignee_id = (SELECT auth.uid())) OR (reporter_id = (SELECT auth.uid())))));

ALTER POLICY projects_insert ON public.projects
  WITH CHECK (workspace_id IN (SELECT private.my_workspace_ids('manager')));
ALTER POLICY projects_update ON public.projects
  USING (workspace_id IN (SELECT private.my_workspace_ids('manager')))
  WITH CHECK (workspace_id IN (SELECT private.my_workspace_ids('manager')));

ALTER POLICY labels_insert ON public.labels
  WITH CHECK (workspace_id IN (SELECT private.my_workspace_ids('manager')));
ALTER POLICY labels_update ON public.labels
  USING (workspace_id IN (SELECT private.my_workspace_ids('manager')))
  WITH CHECK (workspace_id IN (SELECT private.my_workspace_ids('manager')));
ALTER POLICY labels_delete ON public.labels
  USING (workspace_id IN (SELECT private.my_workspace_ids('manager')));

ALTER POLICY checklist_update ON public.task_checklist_items
  USING (private.can_edit_task(task_id))
  WITH CHECK (private.can_edit_task(task_id));

ALTER POLICY attachments_insert ON public.task_attachments
  WITH CHECK ((task_id IN (SELECT private.my_task_ids('member'))) AND (uploaded_by = (SELECT auth.uid())));

ALTER POLICY members_update ON public.workspace_members
  USING ((workspace_id IN (SELECT private.my_workspace_ids('admin'))) AND (user_id <> (SELECT auth.uid()))
    AND ((role <> 'owner'::member_role) OR (workspace_id IN (SELECT private.my_workspace_ids('owner')))))
  WITH CHECK ((workspace_id IN (SELECT private.my_workspace_ids('admin'))) AND (user_id <> (SELECT auth.uid()))
    AND ((role <> 'owner'::member_role) OR (workspace_id IN (SELECT private.my_workspace_ids('owner')))));
ALTER POLICY members_insert ON public.workspace_members
  WITH CHECK ((workspace_id IN (SELECT private.my_workspace_ids('admin'))) AND (user_id <> (SELECT auth.uid()))
    AND ((role <> 'owner'::member_role) OR (workspace_id IN (SELECT private.my_workspace_ids('owner')))));
ALTER POLICY members_delete ON public.workspace_members
  USING (((user_id = (SELECT auth.uid())) AND (role <> 'owner'::member_role))
    OR ((workspace_id IN (SELECT private.my_workspace_ids('admin'))) AND (user_id <> (SELECT auth.uid()))
      AND ((role <> 'owner'::member_role) OR (workspace_id IN (SELECT private.my_workspace_ids('owner'))))));

ALTER POLICY invites_insert ON public.workspace_invites
  WITH CHECK ((workspace_id IN (SELECT private.my_workspace_ids('admin'))) AND (invited_by = (SELECT auth.uid()))
    AND (accepted_at IS NULL) AND (accepted_by IS NULL) AND (revoked_at IS NULL));
ALTER POLICY invites_update ON public.workspace_invites
  USING ((workspace_id IN (SELECT private.my_workspace_ids('admin'))) AND (accepted_at IS NULL))
  WITH CHECK (workspace_id IN (SELECT private.my_workspace_ids('admin')));

DROP FUNCTION IF EXISTS private.is_task_assignee(uuid);
