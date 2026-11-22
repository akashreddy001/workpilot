-- Migration 0020: permission model v2, phase 4.2 (performance).
-- Replaces ONE function, private.my_visible_user_ids() (0018), with a faster
-- version that returns the same people. No table, policy, grant or data
-- changes. Rollback: re-run 0018's definition of the function
-- (docs/proposals/0020-visible-users-speed-rollback.sql).
--
-- WHY: on the load-test data (50 members, 5,000 tasks, 20,000 comments,
-- 25,000 history entries) the function took 347 ms for an owner, 89 ms for a
-- manager and 34 ms for an employee, and it runs for almost every page (any
-- query that shows a person's name reads public.users). Twenty requests at
-- once took 32.8 s (median) instead of 3.8 s.
--
-- WHAT CHANGES (same result, less work):
--   - Owners/admins may see every member of their workspace anyway: their
--     workspaces skip the "people connected to my tasks" part entirely.
--   - For workspaces where you're a manager or an employee, the visible tasks
--     and projects are computed once (MATERIALIZED) and each large table is
--     read once (assignee+reporter, reviewer+assignee, history actor and the
--     people it names in a single pass).
--   - Notification actors are read only for those workspaces too.
CREATE OR REPLACE FUNCTION private.my_visible_user_ids()
RETURNS SETOF uuid
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = ''
AS $$
  WITH me AS (
    SELECT m.workspace_id, m.role FROM public.workspace_members m
    WHERE m.user_id = (SELECT auth.uid()) AND m.workspace_id IN (SELECT private.my_workspace_ids('member'))
  ),
  -- Workspaces where you're a manager or an employee: only the people
  -- connected to what you can see there.
  na AS (SELECT workspace_id FROM me WHERE role NOT IN ('owner', 'admin')),
  vp AS MATERIALIZED (
    SELECT p.id, p.workspace_id, p.department_id, p.owner_id FROM public.projects p
    WHERE p.workspace_id IN (SELECT workspace_id FROM na) AND p.id IN (SELECT private.my_visible_project_ids())
  ),
  fp AS (SELECT id FROM vp WHERE id IN (SELECT private.my_full_project_ids())),
  vt AS MATERIALIZED (
    SELECT t.id, t.assignee_id, t.reporter_id FROM public.tasks t
    WHERE t.project_id IN (SELECT id FROM vp) AND t.id IN (SELECT private.my_visible_task_ids())
  )
  SELECT (SELECT auth.uid())
  -- Owners/admins: everyone in their workspace.
  UNION SELECT m.user_id FROM public.workspace_members m JOIN me ON me.workspace_id = m.workspace_id WHERE me.role IN ('owner', 'admin')
  UNION SELECT d.user_id FROM private.my_directory() d
  UNION SELECT m.user_id FROM public.workspace_members m WHERE m.workspace_id IN (SELECT workspace_id FROM na) AND m.role IN ('owner', 'admin')
  UNION SELECT x.u FROM vt CROSS JOIN LATERAL (VALUES (vt.assignee_id), (vt.reporter_id)) AS x(u)
  UNION SELECT c.author_id FROM public.task_comments c WHERE c.task_id IN (SELECT id FROM vt)
  UNION SELECT x.u FROM public.task_reviews r CROSS JOIN LATERAL (VALUES (r.reviewer_id), (r.assignee_id)) AS x(u) WHERE r.task_id IN (SELECT id FROM vt)
  UNION SELECT a.uploaded_by FROM public.task_attachments a WHERE a.task_id IN (SELECT id FROM vt)
  UNION SELECT ci.completed_by FROM public.task_checklist_items ci WHERE ci.task_id IN (SELECT id FROM vt)
  -- History of visible tasks: the actor, and (assignment entries only) the
  -- people they name.
  UNION SELECT l.actor_id FROM public.activity_log l WHERE l.task_id IN (SELECT id FROM vt)
  UNION SELECT private.try_uuid(l.details ->> k.key)
        FROM public.activity_log l CROSS JOIN (VALUES ('from'), ('to'), ('assignee')) AS k(key)
        WHERE l.task_id IN (SELECT id FROM vt) AND l.action::text IN ('task_assignee_changed', 'task_created')
          AND l.details ? k.key
  -- Project-level history of projects seen in full: the actor, and owner changes.
  UNION SELECT l.actor_id FROM public.activity_log l WHERE l.task_id IS NULL AND l.project_id IN (SELECT id FROM fp)
  UNION SELECT private.try_uuid(l.details ->> k.key)
        FROM public.activity_log l CROSS JOIN (VALUES ('from'), ('to')) AS k(key)
        WHERE l.task_id IS NULL AND l.project_id IN (SELECT id FROM fp) AND l.action::text = 'project_owner_changed'
  UNION SELECT vp.owner_id FROM vp
  -- Managers who can see the same projects (so mentions render).
  UNION SELECT m.user_id
        FROM vp JOIN public.workspace_members m ON m.workspace_id = vp.workspace_id
        WHERE m.role = 'manager' AND m.status = 'active'
          AND ((vp.department_id IS NOT NULL AND m.department_id = vp.department_id)
               OR EXISTS (SELECT 1 FROM public.project_access a WHERE a.project_id = vp.id AND a.user_id = m.user_id))
  UNION SELECT n.actor_id FROM public.notifications n
        WHERE n.recipient_id = (SELECT auth.uid()) AND n.workspace_id IN (SELECT workspace_id FROM na)
$$;
