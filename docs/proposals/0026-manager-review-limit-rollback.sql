-- Rollback for 0026: the function exactly as in 0024.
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
      AND u IS DISTINCT FROM (
        SELECT l.actor_id FROM public.activity_log l
        WHERE l.task_id = tk.id AND l.action::text = 'task_status_changed' AND l.details ->> 'to' = 'in_review'
        ORDER BY l.created_at DESC, l.id DESC LIMIT 1))
$$;
