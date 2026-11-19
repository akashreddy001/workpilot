-- Rollback for migration 0012 (RLS set lookups). Run as postgres in one transaction.
-- Restores the 39 policies exactly as they were after 0011 (generated from the
-- live definitions) and drops the three helpers. No data changes.
-- Afterwards, remove 0012's row from drizzle.__drizzle_migrations (the newest row).

BEGIN;

ALTER POLICY activity_select ON public.activity_log
  USING (private.has_role(workspace_id, 'member'::text));
ALTER POLICY departments_delete ON public.departments
  USING (private.has_role(workspace_id, 'admin'::text));
ALTER POLICY departments_insert ON public.departments
  WITH CHECK (private.has_role(workspace_id, 'admin'::text));
ALTER POLICY departments_select ON public.departments
  USING (private.has_role(workspace_id, 'member'::text));
ALTER POLICY departments_update ON public.departments
  USING (private.has_role(workspace_id, 'admin'::text))
  WITH CHECK (private.has_role(workspace_id, 'admin'::text));
ALTER POLICY labels_delete ON public.labels
  USING (private.has_role(workspace_id, 'manager'::text));
ALTER POLICY labels_insert ON public.labels
  WITH CHECK (private.has_role(workspace_id, 'manager'::text));
ALTER POLICY labels_select ON public.labels
  USING (private.has_role(workspace_id, 'member'::text));
ALTER POLICY labels_update ON public.labels
  USING (private.has_role(workspace_id, 'manager'::text))
  WITH CHECK (private.has_role(workspace_id, 'manager'::text));
ALTER POLICY notifications_select ON public.notifications
  USING (((recipient_id = ( SELECT auth.uid() AS uid)) AND private.has_role(workspace_id, 'member'::text)));
ALTER POLICY notifications_update ON public.notifications
  USING (((recipient_id = ( SELECT auth.uid() AS uid)) AND private.has_role(workspace_id, 'member'::text)))
  WITH CHECK ((recipient_id = ( SELECT auth.uid() AS uid)));
ALTER POLICY projects_delete ON public.projects
  USING (private.has_role(workspace_id, 'admin'::text));
ALTER POLICY projects_insert ON public.projects
  WITH CHECK (private.has_role(workspace_id, 'manager'::text));
ALTER POLICY projects_select ON public.projects
  USING (private.has_role(workspace_id, 'member'::text));
ALTER POLICY projects_update ON public.projects
  USING (private.has_role(workspace_id, 'manager'::text))
  WITH CHECK (private.has_role(workspace_id, 'manager'::text));
ALTER POLICY attachments_delete ON public.task_attachments
  USING ((((uploaded_by = ( SELECT auth.uid() AS uid)) AND private.has_role(workspace_id, 'member'::text)) OR private.has_role(workspace_id, 'admin'::text)));
ALTER POLICY attachments_insert ON public.task_attachments
  WITH CHECK ((private.has_task_role(task_id, 'member'::text) AND (uploaded_by = ( SELECT auth.uid() AS uid))));
ALTER POLICY attachments_select ON public.task_attachments
  USING (private.has_role(workspace_id, 'member'::text));
ALTER POLICY checklist_select ON public.task_checklist_items
  USING (private.has_role(workspace_id, 'member'::text));
ALTER POLICY comments_delete ON public.task_comments
  USING ((((author_id = ( SELECT auth.uid() AS uid)) AND private.has_task_role(task_id, 'member'::text)) OR private.has_task_role(task_id, 'admin'::text)));
ALTER POLICY comments_insert ON public.task_comments
  WITH CHECK ((private.has_task_role(task_id, 'member'::text) AND (author_id = ( SELECT auth.uid() AS uid))));
ALTER POLICY comments_select ON public.task_comments
  USING (private.has_task_role(task_id, 'member'::text));
ALTER POLICY comments_update ON public.task_comments
  USING (((author_id = ( SELECT auth.uid() AS uid)) AND private.has_task_role(task_id, 'member'::text)))
  WITH CHECK ((author_id = ( SELECT auth.uid() AS uid)));
ALTER POLICY task_labels_select ON public.task_labels
  USING (private.has_role(workspace_id, 'member'::text));
ALTER POLICY tasks_delete ON public.tasks
  USING (private.has_project_role(project_id, 'admin'::text));
ALTER POLICY tasks_insert ON public.tasks
  WITH CHECK ((private.has_project_role(project_id, 'member'::text) AND (reporter_id = ( SELECT auth.uid() AS uid)) AND ((assignee_id IS NULL) OR (assignee_id = ( SELECT auth.uid() AS uid)) OR private.has_project_role(project_id, 'manager'::text))));
ALTER POLICY tasks_select ON public.tasks
  USING (private.has_project_role(project_id, 'member'::text));
ALTER POLICY tasks_update ON public.tasks
  USING ((private.has_project_role(project_id, 'manager'::text) OR (private.has_project_role(project_id, 'member'::text) AND ((assignee_id = ( SELECT auth.uid() AS uid)) OR (reporter_id = ( SELECT auth.uid() AS uid)) OR (assignee_id IS NULL)))))
  WITH CHECK ((private.has_project_role(project_id, 'manager'::text) OR (private.has_project_role(project_id, 'member'::text) AND ((assignee_id = ( SELECT auth.uid() AS uid)) OR (reporter_id = ( SELECT auth.uid() AS uid))))));
ALTER POLICY users_select ON public.users
  USING (((id = ( SELECT auth.uid() AS uid)) OR (EXISTS ( SELECT 1
   FROM workspace_members them
  WHERE ((them.user_id = users.id) AND private.has_role(them.workspace_id, 'member'::text))))));
ALTER POLICY invites_insert ON public.workspace_invites
  WITH CHECK ((private.has_role(workspace_id, 'admin'::text) AND (invited_by = ( SELECT auth.uid() AS uid)) AND (accepted_at IS NULL) AND (accepted_by IS NULL) AND (revoked_at IS NULL)));
ALTER POLICY invites_select ON public.workspace_invites
  USING (private.has_role(workspace_id, 'admin'::text));
ALTER POLICY invites_update ON public.workspace_invites
  USING ((private.has_role(workspace_id, 'admin'::text) AND (accepted_at IS NULL)))
  WITH CHECK (private.has_role(workspace_id, 'admin'::text));
ALTER POLICY members_delete ON public.workspace_members
  USING ((((user_id = ( SELECT auth.uid() AS uid)) AND (role <> 'owner'::member_role)) OR (private.has_role(workspace_id, 'admin'::text) AND (user_id <> ( SELECT auth.uid() AS uid)) AND ((role <> 'owner'::member_role) OR private.has_role(workspace_id, 'owner'::text)))));
ALTER POLICY members_insert ON public.workspace_members
  WITH CHECK ((private.has_role(workspace_id, 'admin'::text) AND (user_id <> ( SELECT auth.uid() AS uid)) AND ((role <> 'owner'::member_role) OR private.has_role(workspace_id, 'owner'::text))));
ALTER POLICY members_select ON public.workspace_members
  USING (((user_id = ( SELECT auth.uid() AS uid)) OR private.has_role(workspace_id, 'member'::text)));
ALTER POLICY members_update ON public.workspace_members
  USING ((private.has_role(workspace_id, 'admin'::text) AND (user_id <> ( SELECT auth.uid() AS uid)) AND ((role <> 'owner'::member_role) OR private.has_role(workspace_id, 'owner'::text))))
  WITH CHECK ((private.has_role(workspace_id, 'admin'::text) AND (user_id <> ( SELECT auth.uid() AS uid)) AND ((role <> 'owner'::member_role) OR private.has_role(workspace_id, 'owner'::text))));
ALTER POLICY workspaces_delete ON public.workspaces
  USING (private.has_role(id, 'owner'::text));
ALTER POLICY workspaces_select ON public.workspaces
  USING (private.has_role(id, 'member'::text));
ALTER POLICY workspaces_update ON public.workspaces
  USING (private.has_role(id, 'admin'::text))
  WITH CHECK (private.has_role(id, 'admin'::text));

DROP FUNCTION IF EXISTS private.my_task_ids(text);
DROP FUNCTION IF EXISTS private.my_project_ids(text);
DROP FUNCTION IF EXISTS private.my_workspace_ids(text);

COMMIT;
