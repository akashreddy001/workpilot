-- Migration 0026: managers don't review owners' and admins' work.
-- Hand-written. Rollback: docs/proposals/0026-manager-review-limit-rollback.sql.
--
-- WHAT CHANGES
--   - A manager can no longer approve or send back a task assigned to an
--     owner or admin, even in their own department: only owners and admins
--     can. It leaves the manager's review queue, and they aren't told when
--     such work is submitted.
--   - The assignee's CURRENT role counts (a suspended owner or admin still
--     counts as one).
-- UNCHANGED: managers still review employees' and other managers' work in
--   their department; everything owners and admins can do; nobody reviews
--   their own task; who sees what; all existing rows.
-- One function is replaced (0024's, plus the last NOT EXISTS before the
-- submitter check). The review policy, the trigger, the queue, the
-- notifications and the daily digest all ask it.
CREATE OR REPLACE FUNCTION private.is_department_reviewer(t uuid, u uuid)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.tasks tk
    JOIN public.projects p ON p.id = tk.project_id
    JOIN public.workspaces w ON w.id = p.workspace_id AND w.suspended_at IS NULL
    JOIN public.workspace_members m ON m.workspace_id = p.workspace_id AND m.user_id = u AND m.status = 'active'
    JOIN public.users usr ON usr.id = u AND usr.suspended_at IS NULL
    WHERE tk.id = t
      AND m.role = 'manager'
      AND p.department_id IS NOT NULL
      AND p.department_id = m.department_id
      AND tk.assignee_id IS DISTINCT FROM u
      AND NOT EXISTS (
        SELECT 1 FROM public.workspace_members am
        WHERE am.workspace_id = p.workspace_id AND am.user_id = tk.assignee_id
          AND am.role IN ('owner', 'admin'))
      AND u IS DISTINCT FROM (
        SELECT l.actor_id FROM public.activity_log l
        WHERE l.task_id = tk.id AND l.action::text = 'task_status_changed' AND l.details ->> 'to' = 'in_review'
        ORDER BY l.created_at DESC, l.id DESC LIMIT 1))
$$;
