-- Migration 0012: faster row-level security (set lookups instead of per-row checks).
-- Hand-written. Proposal, measurements and risks:
-- docs/proposals/0012-rls-set-lookups-proposal.sql. Rollback:
-- docs/proposals/0012-rls-set-lookups-rollback.sql.
--
-- WHY: the policies called private.has_role / has_project_role /
-- has_task_role once PER ROW, and each call looks the caller's membership up
-- again. With 5,000 tasks and 25,000 activity entries (Stage 12 load test)
-- that made the dashboard ~10 s, the board ~13 s and reports ~15 s.
--
-- WHAT: three helpers return, ONCE per query, the set of workspaces /
-- projects / tasks the caller may access at a minimum role, with exactly the
-- same rules as has_role (active membership, account and workspace not
-- suspended, role rank). Each policy then checks `x IN (SELECT helper(...))`,
-- which Postgres evaluates once and looks up in a hash. Same rules, same
-- results; only the way they're evaluated changes. No table, grant or trigger
-- changes. The per-row helpers stay (triggers and can_edit_task use them on
-- single rows).

CREATE FUNCTION private.my_workspace_ids(minimum text)
RETURNS SETOF uuid
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT m.workspace_id
  FROM public.workspace_members m
  JOIN public.workspaces w ON w.id = m.workspace_id
  JOIN public.users u ON u.id = m.user_id
  WHERE m.user_id = (SELECT auth.uid())
    AND m.status = 'active'
    AND w.suspended_at IS NULL
    AND u.suspended_at IS NULL
    AND private.role_rank(m.role::text) >= private.role_rank(minimum)
$$;
--> statement-breakpoint
CREATE FUNCTION private.my_project_ids(minimum text)
RETURNS SETOF uuid
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT p.id FROM public.projects p
  WHERE p.workspace_id IN (SELECT private.my_workspace_ids(minimum))
$$;
--> statement-breakpoint
CREATE FUNCTION private.my_task_ids(minimum text)
RETURNS SETOF uuid
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT t.id FROM public.tasks t
  JOIN public.projects p ON p.id = t.project_id
  WHERE p.workspace_id IN (SELECT private.my_workspace_ids(minimum))
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION private.my_workspace_ids(text) FROM PUBLIC, anon;
--> statement-breakpoint
REVOKE ALL ON FUNCTION private.my_project_ids(text) FROM PUBLIC, anon;
--> statement-breakpoint
REVOKE ALL ON FUNCTION private.my_task_ids(text) FROM PUBLIC, anon;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION private.my_workspace_ids(text), private.my_project_ids(text), private.my_task_ids(text) TO authenticated;
--> statement-breakpoint
-- The 39 policies below were generated from the live definitions (after
-- 0011): only the helper calls are replaced, everything else is unchanged.
ALTER POLICY activity_select ON public.activity_log
  USING ((workspace_id IN (SELECT private.my_workspace_ids('member'::text))));
--> statement-breakpoint
ALTER POLICY departments_delete ON public.departments
  USING ((workspace_id IN (SELECT private.my_workspace_ids('admin'::text))));
--> statement-breakpoint
ALTER POLICY departments_insert ON public.departments
  WITH CHECK ((workspace_id IN (SELECT private.my_workspace_ids('admin'::text))));
--> statement-breakpoint
ALTER POLICY departments_select ON public.departments
  USING ((workspace_id IN (SELECT private.my_workspace_ids('member'::text))));
--> statement-breakpoint
ALTER POLICY departments_update ON public.departments
  USING ((workspace_id IN (SELECT private.my_workspace_ids('admin'::text))))
  WITH CHECK ((workspace_id IN (SELECT private.my_workspace_ids('admin'::text))));
--> statement-breakpoint
ALTER POLICY labels_delete ON public.labels
  USING ((workspace_id IN (SELECT private.my_workspace_ids('manager'::text))));
--> statement-breakpoint
ALTER POLICY labels_insert ON public.labels
  WITH CHECK ((workspace_id IN (SELECT private.my_workspace_ids('manager'::text))));
--> statement-breakpoint
ALTER POLICY labels_select ON public.labels
  USING ((workspace_id IN (SELECT private.my_workspace_ids('member'::text))));
--> statement-breakpoint
ALTER POLICY labels_update ON public.labels
  USING ((workspace_id IN (SELECT private.my_workspace_ids('manager'::text))))
  WITH CHECK ((workspace_id IN (SELECT private.my_workspace_ids('manager'::text))));
--> statement-breakpoint
ALTER POLICY notifications_select ON public.notifications
  USING (((recipient_id = ( SELECT auth.uid() AS uid)) AND (workspace_id IN (SELECT private.my_workspace_ids('member'::text)))));
--> statement-breakpoint
ALTER POLICY notifications_update ON public.notifications
  USING (((recipient_id = ( SELECT auth.uid() AS uid)) AND (workspace_id IN (SELECT private.my_workspace_ids('member'::text)))))
  WITH CHECK ((recipient_id = ( SELECT auth.uid() AS uid)));
--> statement-breakpoint
ALTER POLICY projects_delete ON public.projects
  USING ((workspace_id IN (SELECT private.my_workspace_ids('admin'::text))));
--> statement-breakpoint
ALTER POLICY projects_insert ON public.projects
  WITH CHECK ((workspace_id IN (SELECT private.my_workspace_ids('manager'::text))));
--> statement-breakpoint
ALTER POLICY projects_select ON public.projects
  USING ((workspace_id IN (SELECT private.my_workspace_ids('member'::text))));
--> statement-breakpoint
ALTER POLICY projects_update ON public.projects
  USING ((workspace_id IN (SELECT private.my_workspace_ids('manager'::text))))
  WITH CHECK ((workspace_id IN (SELECT private.my_workspace_ids('manager'::text))));
--> statement-breakpoint
ALTER POLICY attachments_delete ON public.task_attachments
  USING ((((uploaded_by = ( SELECT auth.uid() AS uid)) AND (workspace_id IN (SELECT private.my_workspace_ids('member'::text)))) OR (workspace_id IN (SELECT private.my_workspace_ids('admin'::text)))));
--> statement-breakpoint
ALTER POLICY attachments_insert ON public.task_attachments
  WITH CHECK (((task_id IN (SELECT private.my_task_ids('member'::text))) AND (uploaded_by = ( SELECT auth.uid() AS uid))));
--> statement-breakpoint
ALTER POLICY attachments_select ON public.task_attachments
  USING ((workspace_id IN (SELECT private.my_workspace_ids('member'::text))));
--> statement-breakpoint
ALTER POLICY checklist_select ON public.task_checklist_items
  USING ((workspace_id IN (SELECT private.my_workspace_ids('member'::text))));
--> statement-breakpoint
ALTER POLICY comments_delete ON public.task_comments
  USING ((((author_id = ( SELECT auth.uid() AS uid)) AND (task_id IN (SELECT private.my_task_ids('member'::text)))) OR (task_id IN (SELECT private.my_task_ids('admin'::text)))));
--> statement-breakpoint
ALTER POLICY comments_insert ON public.task_comments
  WITH CHECK (((task_id IN (SELECT private.my_task_ids('member'::text))) AND (author_id = ( SELECT auth.uid() AS uid))));
--> statement-breakpoint
ALTER POLICY comments_select ON public.task_comments
  USING ((task_id IN (SELECT private.my_task_ids('member'::text))));
--> statement-breakpoint
ALTER POLICY comments_update ON public.task_comments
  USING (((author_id = ( SELECT auth.uid() AS uid)) AND (task_id IN (SELECT private.my_task_ids('member'::text)))))
  WITH CHECK ((author_id = ( SELECT auth.uid() AS uid)));
--> statement-breakpoint
ALTER POLICY task_labels_select ON public.task_labels
  USING ((workspace_id IN (SELECT private.my_workspace_ids('member'::text))));
--> statement-breakpoint
ALTER POLICY tasks_delete ON public.tasks
  USING ((project_id IN (SELECT private.my_project_ids('admin'::text))));
--> statement-breakpoint
ALTER POLICY tasks_insert ON public.tasks
  WITH CHECK (((project_id IN (SELECT private.my_project_ids('member'::text))) AND (reporter_id = ( SELECT auth.uid() AS uid)) AND ((assignee_id IS NULL) OR (assignee_id = ( SELECT auth.uid() AS uid)) OR (project_id IN (SELECT private.my_project_ids('manager'::text))))));
--> statement-breakpoint
ALTER POLICY tasks_select ON public.tasks
  USING ((project_id IN (SELECT private.my_project_ids('member'::text))));
--> statement-breakpoint
ALTER POLICY tasks_update ON public.tasks
  USING (((project_id IN (SELECT private.my_project_ids('manager'::text))) OR ((project_id IN (SELECT private.my_project_ids('member'::text))) AND ((assignee_id = ( SELECT auth.uid() AS uid)) OR (reporter_id = ( SELECT auth.uid() AS uid)) OR (assignee_id IS NULL)))))
  WITH CHECK (((project_id IN (SELECT private.my_project_ids('manager'::text))) OR ((project_id IN (SELECT private.my_project_ids('member'::text))) AND ((assignee_id = ( SELECT auth.uid() AS uid)) OR (reporter_id = ( SELECT auth.uid() AS uid))))));
--> statement-breakpoint
ALTER POLICY users_select ON public.users
  USING (((id = ( SELECT auth.uid() AS uid)) OR (EXISTS ( SELECT 1
   FROM workspace_members them
  WHERE ((them.user_id = users.id) AND (them.workspace_id IN (SELECT private.my_workspace_ids('member'::text))))))));
--> statement-breakpoint
ALTER POLICY invites_insert ON public.workspace_invites
  WITH CHECK (((workspace_id IN (SELECT private.my_workspace_ids('admin'::text))) AND (invited_by = ( SELECT auth.uid() AS uid)) AND (accepted_at IS NULL) AND (accepted_by IS NULL) AND (revoked_at IS NULL)));
--> statement-breakpoint
ALTER POLICY invites_select ON public.workspace_invites
  USING ((workspace_id IN (SELECT private.my_workspace_ids('admin'::text))));
--> statement-breakpoint
ALTER POLICY invites_update ON public.workspace_invites
  USING (((workspace_id IN (SELECT private.my_workspace_ids('admin'::text))) AND (accepted_at IS NULL)))
  WITH CHECK ((workspace_id IN (SELECT private.my_workspace_ids('admin'::text))));
--> statement-breakpoint
ALTER POLICY members_delete ON public.workspace_members
  USING ((((user_id = ( SELECT auth.uid() AS uid)) AND (role <> 'owner'::member_role)) OR ((workspace_id IN (SELECT private.my_workspace_ids('admin'::text))) AND (user_id <> ( SELECT auth.uid() AS uid)) AND ((role <> 'owner'::member_role) OR (workspace_id IN (SELECT private.my_workspace_ids('owner'::text)))))));
--> statement-breakpoint
ALTER POLICY members_insert ON public.workspace_members
  WITH CHECK (((workspace_id IN (SELECT private.my_workspace_ids('admin'::text))) AND (user_id <> ( SELECT auth.uid() AS uid)) AND ((role <> 'owner'::member_role) OR (workspace_id IN (SELECT private.my_workspace_ids('owner'::text))))));
--> statement-breakpoint
ALTER POLICY members_select ON public.workspace_members
  USING (((user_id = ( SELECT auth.uid() AS uid)) OR (workspace_id IN (SELECT private.my_workspace_ids('member'::text)))));
--> statement-breakpoint
ALTER POLICY members_update ON public.workspace_members
  USING (((workspace_id IN (SELECT private.my_workspace_ids('admin'::text))) AND (user_id <> ( SELECT auth.uid() AS uid)) AND ((role <> 'owner'::member_role) OR (workspace_id IN (SELECT private.my_workspace_ids('owner'::text))))))
  WITH CHECK (((workspace_id IN (SELECT private.my_workspace_ids('admin'::text))) AND (user_id <> ( SELECT auth.uid() AS uid)) AND ((role <> 'owner'::member_role) OR (workspace_id IN (SELECT private.my_workspace_ids('owner'::text))))));
--> statement-breakpoint
ALTER POLICY workspaces_delete ON public.workspaces
  USING ((id IN (SELECT private.my_workspace_ids('owner'::text))));
--> statement-breakpoint
ALTER POLICY workspaces_select ON public.workspaces
  USING ((id IN (SELECT private.my_workspace_ids('member'::text))));
--> statement-breakpoint
ALTER POLICY workspaces_update ON public.workspaces
  USING ((id IN (SELECT private.my_workspace_ids('admin'::text))))
  WITH CHECK ((id IN (SELECT private.my_workspace_ids('admin'::text))));