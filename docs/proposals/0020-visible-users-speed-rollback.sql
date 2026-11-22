-- Rollback for migration 0020: restores 0018's private.my_visible_user_ids()
-- exactly (slower, same results). No data changes. Run in ONE transaction,
-- then remove 0020's row from drizzle.__drizzle_migrations.

CREATE OR REPLACE FUNCTION private.my_visible_user_ids()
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
