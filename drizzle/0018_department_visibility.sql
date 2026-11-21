-- Migration 0018: permission model v2, phase 3 (visibility), part 2.
-- Hand-written. Plan: docs/proposals/phase-3-visibility-plan.md (D1-D4, D6,
-- D8-D10 as recommended; D5, D7, names and project descriptions stricter).
-- Proposal and risks: docs/proposals/0017-0018-visibility-proposal.sql.
-- Rollback: docs/proposals/0018-department-visibility-rollback.sql.
--
-- WHO SEES WHAT (enforced here for every signed-in request)
--   owner/admin: everything in their workspace.
--   manager:     projects of their department, projects an owner/admin
--                granted them, and their own assigned tasks; the tasks,
--                comments, files, checklists, reviews and history of those;
--                their department's members (and owners/admins).
--   employee:    only tasks assigned to them (and their comments, files,
--                checklists, reviews, history); the projects holding them
--                without the description; their own membership row.
--   names:       only people associated with what you can see, plus
--                owners/admins. Emails: yourself, or as an owner/admin.
--   Done tasks:  comments, files and checklists can't be edited or deleted
--                by anyone (new comments still allowed); reopening unlocks.
-- Uses 0017's values only inside function bodies and as text.

-- 1. Projects belong to a department (same workspace; cleared, not deleted,
--    when the department is deleted). Owners/admins set it.
ALTER TABLE public.projects ADD COLUMN department_id uuid;
--> statement-breakpoint
ALTER TABLE public.projects ADD CONSTRAINT projects_department_same_ws_fk
  FOREIGN KEY (department_id, workspace_id)
  REFERENCES public.departments (id, workspace_id) ON DELETE SET NULL (department_id);
--> statement-breakpoint
CREATE INDEX projects_department_idx ON public.projects (workspace_id, department_id);
--> statement-breakpoint

-- 2. Cross-department access: an owner/admin gives one manager one project.
CREATE TABLE public.project_access (
  project_id uuid NOT NULL REFERENCES public.projects(id) ON DELETE CASCADE,
  user_id uuid NOT NULL,
  workspace_id uuid NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  granted_by uuid REFERENCES public.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (project_id, user_id),
  -- Leaving (or being removed from) the workspace removes the grant.
  CONSTRAINT project_access_member_fk FOREIGN KEY (workspace_id, user_id)
    REFERENCES public.workspace_members (workspace_id, user_id) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE INDEX project_access_user_idx ON public.project_access (user_id);
--> statement-breakpoint
CREATE INDEX project_access_workspace_idx ON public.project_access (workspace_id, user_id);
--> statement-breakpoint
ALTER TABLE public.project_access ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
GRANT SELECT, DELETE ON public.project_access TO authenticated;
--> statement-breakpoint
GRANT INSERT (project_id, user_id) ON public.project_access TO authenticated;
--> statement-breakpoint
CREATE POLICY project_access_select ON public.project_access FOR SELECT TO authenticated
  USING ((workspace_id IN (SELECT private.my_workspace_ids('admin'))) OR user_id = (SELECT auth.uid()));
--> statement-breakpoint
CREATE POLICY project_access_insert ON public.project_access FOR INSERT TO authenticated
  WITH CHECK ((workspace_id IN (SELECT private.my_workspace_ids('admin'))) AND granted_by = (SELECT auth.uid()));
--> statement-breakpoint
CREATE POLICY project_access_delete ON public.project_access FOR DELETE TO authenticated
  USING (workspace_id IN (SELECT private.my_workspace_ids('admin')));
--> statement-breakpoint
-- SECURITY DEFINER so its lookups don't depend on what the caller can see;
-- it first refuses anyone who isn't an owner/admin of the project's
-- workspace (the insert policy checks the same).
CREATE FUNCTION private.prepare_project_access()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  ws uuid;
BEGIN
  SELECT p.workspace_id INTO ws FROM public.projects p WHERE p.id = NEW.project_id;
  IF ws IS NULL OR ((SELECT auth.uid()) IS NOT NULL AND NOT private.has_role(ws, 'admin')) THEN
    RAISE EXCEPTION 'Only owners and admins can give project access' USING ERRCODE = 'insufficient_privilege';
  END IF;
  NEW.workspace_id := ws;
  NEW.granted_by := (SELECT auth.uid());
  NEW.created_at := now();
  IF NOT EXISTS (SELECT 1 FROM public.workspace_members m
                 WHERE m.workspace_id = ws AND m.user_id = NEW.user_id AND m.status = 'active' AND m.role = 'manager') THEN
    RAISE EXCEPTION 'Project access can only be given to an active manager of this workspace' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION private.prepare_project_access() FROM PUBLIC, anon, authenticated;
--> statement-breakpoint
CREATE TRIGGER project_access_prepare BEFORE INSERT ON public.project_access
  FOR EACH ROW EXECUTE FUNCTION private.prepare_project_access();
--> statement-breakpoint
-- Granting and revoking are recorded (SECURITY DEFINER: callers can't write
-- history; the function only describes this row).
CREATE FUNCTION private.log_project_access()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  g public.project_access%ROWTYPE := COALESCE(NEW, OLD);
  pname text;
BEGIN
  SELECT p.name INTO pname FROM public.projects p WHERE p.id = g.project_id;
  -- Removed along with the project, workspace or membership: nothing to record.
  IF pname IS NULL OR (TG_OP = 'DELETE' AND NOT EXISTS (
       SELECT 1 FROM public.workspace_members m WHERE m.workspace_id = g.workspace_id AND m.user_id = g.user_id)) THEN
    RETURN NULL;
  END IF;
  INSERT INTO public.activity_log (workspace_id, project_id, actor_id, action, label, details)
  VALUES (g.workspace_id, g.project_id, (SELECT auth.uid()),
          (CASE WHEN TG_OP = 'INSERT' THEN 'project_access_granted' ELSE 'project_access_revoked' END)::public.activity_action,
          pname, jsonb_build_object('user', g.user_id));
  RETURN NULL;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION private.log_project_access() FROM PUBLIC, anon, authenticated;
--> statement-breakpoint
CREATE TRIGGER project_access_log AFTER INSERT OR DELETE ON public.project_access
  FOR EACH ROW EXECUTE FUNCTION private.log_project_access();
--> statement-breakpoint

-- 3. Visibility helpers. Set-based and SECURITY DEFINER like 0012's: they
--    read memberships, departments and grants for the CALLER only
--    (auth.uid()), and active, unsuspended memberships only.
--    Projects shown in full: all for owners/admins; a manager's
--    department's projects and granted projects.
CREATE FUNCTION private.my_full_project_ids()
RETURNS SETOF uuid
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT p.id
  FROM public.projects p
  JOIN public.workspace_members m ON m.workspace_id = p.workspace_id AND m.user_id = (SELECT auth.uid())
  WHERE p.workspace_id IN (SELECT private.my_workspace_ids('member'))
    AND (m.role IN ('owner', 'admin')
         OR (m.role = 'manager'
             AND ((p.department_id IS NOT NULL AND p.department_id = m.department_id)
                  OR EXISTS (SELECT 1 FROM public.project_access a WHERE a.project_id = p.id AND a.user_id = m.user_id))))
$$;
--> statement-breakpoint
-- Tasks: every task of a full project, plus tasks assigned to you.
CREATE FUNCTION private.my_visible_task_ids()
RETURNS SETOF uuid
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT t.id FROM public.tasks t WHERE t.project_id IN (SELECT private.my_full_project_ids())
  UNION
  SELECT t.id FROM public.tasks t JOIN public.projects p ON p.id = t.project_id
  WHERE t.assignee_id = (SELECT auth.uid()) AND p.workspace_id IN (SELECT private.my_workspace_ids('member'))
$$;
--> statement-breakpoint
-- Projects listed at all: full projects, plus those holding your tasks.
CREATE FUNCTION private.my_visible_project_ids()
RETURNS SETOF uuid
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT private.my_full_project_ids()
  UNION
  SELECT t.project_id FROM public.tasks t JOIN public.projects p ON p.id = t.project_id
  WHERE t.assignee_id = (SELECT auth.uid()) AND p.workspace_id IN (SELECT private.my_workspace_ids('member'))
$$;
--> statement-breakpoint
-- Membership rows (the directory): owners/admins all; managers their
-- department and the owners/admins; everyone their own row.
CREATE FUNCTION private.my_directory()
RETURNS TABLE (workspace_id uuid, user_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT m.workspace_id, m.user_id
  FROM public.workspace_members m
  JOIN public.workspace_members me ON me.workspace_id = m.workspace_id AND me.user_id = (SELECT auth.uid())
  WHERE me.workspace_id IN (SELECT private.my_workspace_ids('member'))
    AND (me.role IN ('owner', 'admin')
         OR m.user_id = me.user_id
         OR (me.role = 'manager'
             AND (m.role IN ('owner', 'admin') OR (me.department_id IS NOT NULL AND m.department_id = me.department_id))))
$$;
--> statement-breakpoint
-- Can this person see this task? (Mentions and notifications.)
CREATE FUNCTION private.can_see_task(t uuid, u uuid)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.tasks tk
    JOIN public.projects p ON p.id = tk.project_id
    JOIN public.workspace_members m ON m.workspace_id = p.workspace_id AND m.user_id = u AND m.status = 'active'
    JOIN public.workspaces w ON w.id = p.workspace_id AND w.suspended_at IS NULL
    JOIN public.users usr ON usr.id = u AND usr.suspended_at IS NULL
    WHERE tk.id = t
      AND (m.role IN ('owner', 'admin')
           OR tk.assignee_id = u
           OR (m.role = 'manager'
               AND ((p.department_id IS NOT NULL AND p.department_id = m.department_id)
                    OR EXISTS (SELECT 1 FROM public.project_access a WHERE a.project_id = p.id AND a.user_id = u)))))
$$;
--> statement-breakpoint
-- People whose NAME you may see: yourself, your directory, the owners and
-- admins, everyone associated with the tasks and projects you can see
-- (assignee, reporter, commenters, reviewers, uploaders, checklist
-- completers, people named in their history, project owners), people who
-- can see the same projects (so mentions render), and whoever caused your
-- notifications.
CREATE FUNCTION private.my_visible_user_ids()
RETURNS SETOF uuid
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = ''
AS $$
  WITH me AS (
    SELECT m.workspace_id FROM public.workspace_members m
    WHERE m.user_id = (SELECT auth.uid()) AND m.workspace_id IN (SELECT private.my_workspace_ids('member'))
  ),
  vt AS (SELECT private.my_visible_task_ids() AS id),
  vp AS (SELECT private.my_visible_project_ids() AS id),
  fp AS (SELECT private.my_full_project_ids() AS id)
  SELECT (SELECT auth.uid())
  UNION SELECT d.user_id FROM private.my_directory() d
  UNION SELECT m.user_id FROM public.workspace_members m WHERE m.workspace_id IN (SELECT workspace_id FROM me) AND m.role IN ('owner', 'admin')
  UNION SELECT t.assignee_id FROM public.tasks t WHERE t.id IN (SELECT id FROM vt)
  UNION SELECT t.reporter_id FROM public.tasks t WHERE t.id IN (SELECT id FROM vt)
  UNION SELECT c.author_id FROM public.task_comments c WHERE c.task_id IN (SELECT id FROM vt)
  UNION SELECT r.reviewer_id FROM public.task_reviews r WHERE r.task_id IN (SELECT id FROM vt)
  UNION SELECT r.assignee_id FROM public.task_reviews r WHERE r.task_id IN (SELECT id FROM vt)
  UNION SELECT a.uploaded_by FROM public.task_attachments a WHERE a.task_id IN (SELECT id FROM vt)
  UNION SELECT ci.completed_by FROM public.task_checklist_items ci WHERE ci.task_id IN (SELECT id FROM vt)
  UNION SELECT l.actor_id FROM public.activity_log l WHERE l.task_id IN (SELECT id FROM vt)
  UNION SELECT private.try_uuid(l.details ->> k.key)
        FROM public.activity_log l CROSS JOIN (VALUES ('from'), ('to'), ('assignee')) AS k(key)
        WHERE l.task_id IN (SELECT id FROM vt) AND l.action::text IN ('task_assignee_changed', 'task_created')
  UNION SELECT l.actor_id FROM public.activity_log l WHERE l.task_id IS NULL AND l.project_id IN (SELECT id FROM fp)
  UNION SELECT private.try_uuid(l.details ->> k.key)
        FROM public.activity_log l CROSS JOIN (VALUES ('from'), ('to')) AS k(key)
        WHERE l.task_id IS NULL AND l.project_id IN (SELECT id FROM fp) AND l.action::text = 'project_owner_changed'
  UNION SELECT p.owner_id FROM public.projects p WHERE p.id IN (SELECT id FROM vp)
  UNION SELECT m.user_id
        FROM public.projects p JOIN public.workspace_members m ON m.workspace_id = p.workspace_id
        WHERE p.id IN (SELECT id FROM vp) AND m.role = 'manager' AND m.status = 'active'
          AND ((p.department_id IS NOT NULL AND m.department_id = p.department_id)
               OR EXISTS (SELECT 1 FROM public.project_access a WHERE a.project_id = p.id AND a.user_id = m.user_id))
  UNION SELECT n.actor_id FROM public.notifications n WHERE n.recipient_id = (SELECT auth.uid())
$$;
--> statement-breakpoint
-- Approved work is locked (Done): no edits or deletions of its comments,
-- files or checklist. Reopening (a review) unlocks it.
CREATE FUNCTION private.task_is_locked(t uuid)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT coalesce((SELECT tk.status = 'done' FROM public.tasks tk WHERE tk.id = t), false)
$$;
--> statement-breakpoint
-- A project's description, only for those who see the project in full
-- (employees don't get it).
CREATE FUNCTION private.project_description(p uuid)
RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT pr.description FROM public.projects pr WHERE pr.id = p AND pr.id IN (SELECT private.my_full_project_ids())
$$;
--> statement-breakpoint
-- A person's email: to themselves, and to owners/admins of a workspace
-- they belong to.
CREATE FUNCTION private.visible_email(u uuid)
RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT usr.email::text FROM public.users usr
  WHERE usr.id = u
    AND (u = (SELECT auth.uid())
         OR EXISTS (SELECT 1 FROM public.workspace_members m
                    WHERE m.user_id = u AND m.workspace_id IN (SELECT private.my_workspace_ids('admin'))))
$$;
--> statement-breakpoint
-- Who can be mentioned on a task: the active members who can see it. Only
-- for callers who can see the task themselves. Names only, no emails.
CREATE FUNCTION private.task_audience(t uuid)
RETURNS TABLE (user_id uuid, name text)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT m.user_id, coalesce(nullif(btrim(usr.name), ''), 'Unnamed member')
  FROM public.tasks tk
  JOIN public.projects p ON p.id = tk.project_id
  JOIN public.workspace_members m ON m.workspace_id = p.workspace_id AND m.status = 'active'
  JOIN public.users usr ON usr.id = m.user_id AND usr.suspended_at IS NULL
  WHERE tk.id = t
    AND private.can_see_task(t, (SELECT auth.uid()))
    AND private.can_see_task(t, m.user_id)
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION private.my_full_project_ids(), private.my_visible_task_ids(), private.my_visible_project_ids(),
  private.my_directory(), private.can_see_task(uuid, uuid), private.my_visible_user_ids(), private.task_is_locked(uuid),
  private.project_description(uuid), private.visible_email(uuid), private.task_audience(uuid) FROM PUBLIC, anon;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION private.my_full_project_ids(), private.my_visible_task_ids(), private.my_visible_project_ids(),
  private.my_directory(), private.my_visible_user_ids(), private.task_is_locked(uuid),
  private.project_description(uuid), private.visible_email(uuid), private.task_audience(uuid) TO authenticated;
--> statement-breakpoint
-- can_see_task(t, u) answers for ANY person: only triggers use it.
REVOKE ALL ON FUNCTION private.can_see_task(uuid, uuid) FROM authenticated;
--> statement-breakpoint

-- 4. Read rules: scoped by the helpers (owners/admins still see all).
--    Projects, tasks and memberships are checked by the row's own columns
--    (workspace, project, assignee) rather than by id, so a row just inserted
--    with RETURNING passes too (the helpers' snapshot predates it).
ALTER POLICY projects_select ON public.projects
  USING ((workspace_id IN (SELECT private.my_workspace_ids('admin')))
         OR (id IN (SELECT private.my_visible_project_ids())));
--> statement-breakpoint
ALTER POLICY tasks_select ON public.tasks
  USING ((project_id IN (SELECT private.my_full_project_ids()))
         OR (assignee_id = (SELECT auth.uid()) AND project_id IN (SELECT private.my_project_ids('member'))));
--> statement-breakpoint
ALTER POLICY tasks_update ON public.tasks
  USING ((project_id IN (SELECT private.my_project_ids('admin')))
         OR ((id IN (SELECT private.my_visible_task_ids())) AND assignee_id = (SELECT auth.uid())))
  WITH CHECK ((project_id IN (SELECT private.my_project_ids('admin')))
         OR ((id IN (SELECT private.my_visible_task_ids())) AND assignee_id = (SELECT auth.uid())));
--> statement-breakpoint
ALTER POLICY comments_select ON public.task_comments
  USING (task_id IN (SELECT private.my_visible_task_ids()));
--> statement-breakpoint
ALTER POLICY comments_insert ON public.task_comments
  WITH CHECK ((task_id IN (SELECT private.my_visible_task_ids())) AND author_id = (SELECT auth.uid()));
--> statement-breakpoint
ALTER POLICY comments_update ON public.task_comments
  USING (author_id = (SELECT auth.uid()) AND (task_id IN (SELECT private.my_visible_task_ids())) AND NOT private.task_is_locked(task_id))
  WITH CHECK (author_id = (SELECT auth.uid()) AND NOT private.task_is_locked(task_id));
--> statement-breakpoint
ALTER POLICY comments_delete ON public.task_comments
  USING (NOT private.task_is_locked(task_id)
         AND ((author_id = (SELECT auth.uid()) AND (task_id IN (SELECT private.my_visible_task_ids())))
              OR (task_id IN (SELECT private.my_task_ids('admin')))));
--> statement-breakpoint
ALTER POLICY task_reviews_select ON public.task_reviews
  USING (task_id IN (SELECT private.my_visible_task_ids()));
--> statement-breakpoint
ALTER POLICY attachments_select ON public.task_attachments
  USING (task_id IN (SELECT private.my_visible_task_ids()));
--> statement-breakpoint
ALTER POLICY attachments_insert ON public.task_attachments
  WITH CHECK ((task_id IN (SELECT private.my_visible_task_ids())) AND uploaded_by = (SELECT auth.uid())
              AND ((task_id IN (SELECT private.my_task_ids('admin'))) OR private.is_task_assignee(task_id))
              AND NOT private.task_is_locked(task_id));
--> statement-breakpoint
ALTER POLICY attachments_delete ON public.task_attachments
  USING (NOT private.task_is_locked(task_id)
         AND ((uploaded_by = (SELECT auth.uid()) AND (task_id IN (SELECT private.my_visible_task_ids())))
              OR (workspace_id IN (SELECT private.my_workspace_ids('admin')))));
--> statement-breakpoint
ALTER POLICY checklist_select ON public.task_checklist_items
  USING (task_id IN (SELECT private.my_visible_task_ids()));
--> statement-breakpoint
ALTER POLICY checklist_insert ON public.task_checklist_items
  WITH CHECK (private.can_edit_task(task_id) AND NOT private.task_is_locked(task_id));
--> statement-breakpoint
ALTER POLICY checklist_update ON public.task_checklist_items
  USING ((private.can_edit_task(task_id) OR private.is_task_assignee(task_id)) AND NOT private.task_is_locked(task_id))
  WITH CHECK ((private.can_edit_task(task_id) OR private.is_task_assignee(task_id)) AND NOT private.task_is_locked(task_id));
--> statement-breakpoint
ALTER POLICY checklist_delete ON public.task_checklist_items
  USING (private.can_edit_task(task_id) AND NOT private.task_is_locked(task_id));
--> statement-breakpoint
ALTER POLICY task_labels_select ON public.task_labels
  USING (task_id IN (SELECT private.my_visible_task_ids()));
--> statement-breakpoint
-- History: owners/admins all; others the entries of tasks they can see and
-- project-level entries of projects they see in full (grant records:
-- owners/admins only).
ALTER POLICY activity_select ON public.activity_log
  USING ((workspace_id IN (SELECT private.my_workspace_ids('admin')))
         OR (action::text NOT IN ('project_access_granted', 'project_access_revoked')
             AND ((task_id IS NOT NULL AND task_id IN (SELECT private.my_visible_task_ids()))
                  OR (task_id IS NULL AND project_id IN (SELECT private.my_full_project_ids())))));
--> statement-breakpoint
ALTER POLICY members_select ON public.workspace_members
  USING (user_id = (SELECT auth.uid())
         OR (workspace_id IN (SELECT private.my_workspace_ids('admin')))
         OR ((workspace_id, user_id) IN (SELECT d.workspace_id, d.user_id FROM private.my_directory() d)));
--> statement-breakpoint
ALTER POLICY users_select ON public.users
  USING (id IN (SELECT private.my_visible_user_ids()));
--> statement-breakpoint
-- Files: deleting an approved task's files is refused too (reading already
-- follows task_attachments' rule through its EXISTS).
ALTER POLICY task_attachments_delete ON storage.objects
  USING (bucket_id = 'task-attachments'
         AND NOT private.task_is_locked(private.try_uuid((storage.foldername(name))[2]))
         AND ((EXISTS (SELECT 1 FROM public.task_attachments a
                       WHERE a.object_path = objects.name AND a.uploaded_by = (SELECT auth.uid())))
              OR private.has_role(private.try_uuid((storage.foldername(name))[1]), 'admin')));
--> statement-breakpoint

-- 5. Privacy: emails, suspension reasons and project descriptions are not
--    readable by signed-in users at all (the helper functions above return
--    them to whoever may see them). The Super Admin console uses the server
--    connection and is unaffected.
REVOKE SELECT ON public.users FROM authenticated;
--> statement-breakpoint
GRANT SELECT (id, name, avatar_url, created_at, updated_at, suspended_at) ON public.users TO authenticated;
--> statement-breakpoint
REVOKE SELECT ON public.workspaces FROM authenticated;
--> statement-breakpoint
GRANT SELECT (id, name, slug, created_at, updated_at, suspended_at) ON public.workspaces TO authenticated;
--> statement-breakpoint
REVOKE SELECT ON public.projects FROM authenticated;
--> statement-breakpoint
GRANT SELECT (id, workspace_id, key, name, status, owner_id, start_date, due_date, created_at, updated_at, task_seq, department_id)
  ON public.projects TO authenticated;
--> statement-breakpoint
GRANT INSERT (department_id), UPDATE (department_id) ON public.projects TO authenticated;
--> statement-breakpoint

-- 6. Mentions and comment notifications only reach people who can see the
--    task (0007's function, plus can_see_task).
CREATE OR REPLACE FUNCTION private.notify_task_comment()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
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
  WHERE u IS DISTINCT FROM NEW.author_id AND private.is_active_member(ws, u) AND private.can_see_task(NEW.task_id, u);

  INSERT INTO public.notifications (workspace_id, recipient_id, actor_id, type, task_id, comment_id)
  SELECT ws, u, NEW.author_id, 'mention', NEW.task_id, NEW.id FROM unnest(mentioned) AS u;

  INSERT INTO public.notifications (workspace_id, recipient_id, actor_id, type, task_id, comment_id)
  SELECT DISTINCT ws, r, NEW.author_id, 'task_comment'::public.notification_type, NEW.task_id, NEW.id
  FROM unnest(ARRAY[t_assignee, t_reporter]) AS r
  WHERE r IS NOT NULL
    AND r IS DISTINCT FROM NEW.author_id
    AND NOT (r = ANY (mentioned))
    AND private.is_active_member(ws, r)
    AND private.can_see_task(NEW.task_id, r);

  RETURN NULL;
END;
$$;
--> statement-breakpoint

-- 7. Changing a project's department is recorded (0009's function, plus one row).
CREATE OR REPLACE FUNCTION private.log_project_activity()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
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
         jsonb_build_object('from', OLD.name, 'to', NEW.name)),
      (OLD.department_id IS DISTINCT FROM NEW.department_id, 'project_department_changed'::text::public.activity_action,
         jsonb_build_object('from', OLD.department_id, 'to', NEW.department_id))
    ) AS c(changed, action, details)
    WHERE c.changed;
  END IF;
  RETURN NULL;
END;
$$;
