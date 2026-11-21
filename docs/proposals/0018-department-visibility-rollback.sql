-- Rollback for migration 0018 (department visibility). Restores every policy,
-- function and privilege exactly as before 0018 (generated from the live
-- definitions), then removes what 0018 added: project_access (grants are
-- deleted), projects.department_id, and the helper functions. History
-- entries stay. 0017's enum values stay (harmless). Run in ONE transaction,
-- then remove 0018's row from drizzle.__drizzle_migrations.

-- 1. Read and write rules as before.
ALTER POLICY projects_select ON public.projects
  USING ((workspace_id IN ( SELECT private.my_workspace_ids('member'::text) AS my_workspace_ids)));
ALTER POLICY tasks_select ON public.tasks
  USING ((project_id IN ( SELECT private.my_project_ids('member'::text) AS my_project_ids)));
ALTER POLICY tasks_update ON public.tasks
  USING (((project_id IN ( SELECT private.my_project_ids('admin'::text) AS my_project_ids)) OR ((project_id IN ( SELECT private.my_project_ids('member'::text) AS my_project_ids)) AND (assignee_id = ( SELECT auth.uid() AS uid)))))
  WITH CHECK (((project_id IN ( SELECT private.my_project_ids('admin'::text) AS my_project_ids)) OR ((project_id IN ( SELECT private.my_project_ids('member'::text) AS my_project_ids)) AND (assignee_id = ( SELECT auth.uid() AS uid)))));
ALTER POLICY comments_select ON public.task_comments
  USING ((task_id IN ( SELECT private.my_task_ids('member'::text) AS my_task_ids)));
ALTER POLICY comments_insert ON public.task_comments
  WITH CHECK (((task_id IN ( SELECT private.my_task_ids('member'::text) AS my_task_ids)) AND (author_id = ( SELECT auth.uid() AS uid))));
ALTER POLICY comments_update ON public.task_comments
  USING (((author_id = ( SELECT auth.uid() AS uid)) AND (task_id IN ( SELECT private.my_task_ids('member'::text) AS my_task_ids))))
  WITH CHECK ((author_id = ( SELECT auth.uid() AS uid)));
ALTER POLICY comments_delete ON public.task_comments
  USING ((((author_id = ( SELECT auth.uid() AS uid)) AND (task_id IN ( SELECT private.my_task_ids('member'::text) AS my_task_ids))) OR (task_id IN ( SELECT private.my_task_ids('admin'::text) AS my_task_ids))));
ALTER POLICY task_reviews_select ON public.task_reviews
  USING ((task_id IN ( SELECT private.my_task_ids('member'::text) AS my_task_ids)));
ALTER POLICY attachments_select ON public.task_attachments
  USING ((workspace_id IN ( SELECT private.my_workspace_ids('member'::text) AS my_workspace_ids)));
ALTER POLICY attachments_insert ON public.task_attachments
  WITH CHECK (((task_id IN ( SELECT private.my_task_ids('member'::text) AS my_task_ids)) AND (uploaded_by = ( SELECT auth.uid() AS uid)) AND ((task_id IN ( SELECT private.my_task_ids('admin'::text) AS my_task_ids)) OR private.is_task_assignee(task_id))));
ALTER POLICY attachments_delete ON public.task_attachments
  USING ((((uploaded_by = ( SELECT auth.uid() AS uid)) AND (workspace_id IN ( SELECT private.my_workspace_ids('member'::text) AS my_workspace_ids))) OR (workspace_id IN ( SELECT private.my_workspace_ids('admin'::text) AS my_workspace_ids))));
ALTER POLICY checklist_select ON public.task_checklist_items
  USING ((workspace_id IN ( SELECT private.my_workspace_ids('member'::text) AS my_workspace_ids)));
ALTER POLICY checklist_insert ON public.task_checklist_items
  WITH CHECK (private.can_edit_task(task_id));
ALTER POLICY checklist_update ON public.task_checklist_items
  USING ((private.can_edit_task(task_id) OR private.is_task_assignee(task_id)))
  WITH CHECK ((private.can_edit_task(task_id) OR private.is_task_assignee(task_id)));
ALTER POLICY checklist_delete ON public.task_checklist_items
  USING (private.can_edit_task(task_id));
ALTER POLICY task_labels_select ON public.task_labels
  USING ((workspace_id IN ( SELECT private.my_workspace_ids('member'::text) AS my_workspace_ids)));
ALTER POLICY activity_select ON public.activity_log
  USING ((workspace_id IN ( SELECT private.my_workspace_ids('member'::text) AS my_workspace_ids)));
ALTER POLICY members_select ON public.workspace_members
  USING (((user_id = ( SELECT auth.uid() AS uid)) OR (workspace_id IN ( SELECT private.my_workspace_ids('member'::text) AS my_workspace_ids))));
ALTER POLICY users_select ON public.users
  USING (((id = ( SELECT auth.uid() AS uid)) OR (EXISTS ( SELECT 1
   FROM workspace_members them
  WHERE ((them.user_id = users.id) AND (them.workspace_id IN ( SELECT private.my_workspace_ids('member'::text) AS my_workspace_ids)))))));
ALTER POLICY task_attachments_delete ON storage.objects
  USING (((bucket_id = 'task-attachments'::text) AND ((EXISTS ( SELECT 1
   FROM task_attachments a
  WHERE ((a.object_path = objects.name) AND (a.uploaded_by = ( SELECT auth.uid() AS uid))))) OR private.has_role(private.try_uuid((storage.foldername(name))[1]), 'admin'::text))));

-- 2. Privileges as before.
GRANT SELECT ON public.users TO authenticated;
GRANT SELECT ON public.workspaces TO authenticated;
GRANT SELECT ON public.projects TO authenticated;
REVOKE INSERT (department_id), UPDATE (department_id) ON public.projects FROM authenticated;

-- 3. Functions 0018 replaced, as before.
CREATE OR REPLACE FUNCTION private.notify_task_comment()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  ws uuid;
  t_assignee uuid;
  t_reporter uuid;
  mentioned uuid[];
BEGIN
  SELECT p.workspace_id, t.assignee_id, t.reporter_id
    INTO ws, t_assignee, t_reporter
  FROM public.tasks t JOIN public.projects p ON p.id = t.project_id
  WHERE t.id = NEW.task_id;

  SELECT coalesce(array_agg(u), '{}') INTO mentioned FROM (
    SELECT DISTINCT m[1]::uuid AS u
    FROM regexp_matches(NEW.body,
      '<@([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})>', 'g') AS m
    LIMIT 20
  ) x
  WHERE u IS DISTINCT FROM NEW.author_id AND private.is_active_member(ws, u);

  INSERT INTO public.notifications (workspace_id, recipient_id, actor_id, type, task_id, comment_id)
  SELECT ws, u, NEW.author_id, 'mention', NEW.task_id, NEW.id FROM unnest(mentioned) AS u;

  INSERT INTO public.notifications (workspace_id, recipient_id, actor_id, type, task_id, comment_id)
  SELECT DISTINCT ws, r, NEW.author_id, 'task_comment'::public.notification_type, NEW.task_id, NEW.id
  FROM unnest(ARRAY[t_assignee, t_reporter]) AS r
  WHERE r IS NOT NULL
    AND r IS DISTINCT FROM NEW.author_id
    AND NOT (r = ANY (mentioned))
    AND private.is_active_member(ws, r);

  RETURN NULL;
END;
$function$;

CREATE OR REPLACE FUNCTION private.log_project_activity()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  actor uuid := (SELECT auth.uid());
  pr public.projects%ROWTYPE := COALESCE(NEW, OLD);
BEGIN
  -- Workspace being deleted: its history goes with it.
  IF NOT EXISTS (SELECT 1 FROM public.workspaces w WHERE w.id = pr.workspace_id) THEN RETURN NULL; END IF;
  IF TG_OP = 'INSERT' THEN
    INSERT INTO public.activity_log (workspace_id, project_id, actor_id, action, label)
    VALUES (pr.workspace_id, pr.id, actor, 'project_created', pr.name);
  ELSIF TG_OP = 'DELETE' THEN
    INSERT INTO public.activity_log (workspace_id, project_id, actor_id, action, label)
    VALUES (pr.workspace_id, pr.id, actor, 'project_deleted', pr.name);
  ELSE
    INSERT INTO public.activity_log (workspace_id, project_id, actor_id, action, label, details)
    SELECT pr.workspace_id, pr.id, actor, c.action, NEW.name, c.details
    FROM (VALUES
      (OLD.status IS DISTINCT FROM NEW.status, 'project_status_changed'::public.activity_action,
         jsonb_build_object('from', OLD.status, 'to', NEW.status)),
      (OLD.owner_id IS DISTINCT FROM NEW.owner_id, 'project_owner_changed',
         jsonb_build_object('from', OLD.owner_id, 'to', NEW.owner_id)),
      (OLD.due_date IS DISTINCT FROM NEW.due_date, 'project_due_date_changed',
         jsonb_build_object('from', OLD.due_date, 'to', NEW.due_date)),
      (OLD.name IS DISTINCT FROM NEW.name, 'project_renamed',
         jsonb_build_object('from', OLD.name, 'to', NEW.name))
    ) AS c(changed, action, details)
    WHERE c.changed;
  END IF;
  RETURN NULL;
END;
$function$;

-- 4. Remove what 0018 added.
DROP TABLE public.project_access;
DROP FUNCTION private.prepare_project_access();
DROP FUNCTION private.log_project_access();
DROP FUNCTION private.task_audience(uuid);
DROP FUNCTION private.visible_email(uuid);
DROP FUNCTION private.project_description(uuid);
DROP FUNCTION private.task_is_locked(uuid);
DROP FUNCTION private.my_visible_user_ids();
DROP FUNCTION private.can_see_task(uuid, uuid);
DROP FUNCTION private.my_directory();
DROP FUNCTION private.my_visible_project_ids();
DROP FUNCTION private.my_visible_task_ids();
DROP FUNCTION private.my_full_project_ids();
DROP INDEX public.projects_department_idx;
ALTER TABLE public.projects DROP CONSTRAINT projects_department_same_ws_fk;
ALTER TABLE public.projects DROP COLUMN department_id;
