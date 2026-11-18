-- =============================================================================
-- ROLLBACK for migration 0005 (applied as drizzle/0005_people_invites.sql).
-- (Includes the amendment: full-column INSERT grants + forced-default triggers.)
-- Only needed if 0005 APPLIED SUCCESSFULLY and must be undone later. If it
-- fails while applying, nothing is needed (single transaction).
--
-- WARNING: permanently deletes departments, employee job titles and
-- department assignments, and ALL invitations. Export first if needed:
--   SELECT * FROM public.departments; SELECT * FROM public.workspace_invites;
-- Run as one transaction. Afterwards remove drizzle/0005_*.sql, its snapshot
-- and journal entry, revert schema.ts, and delete its row from
-- drizzle.__drizzle_migrations.
-- =============================================================================
BEGIN;

-- Policies
DROP POLICY IF EXISTS invites_update ON public.workspace_invites;
DROP POLICY IF EXISTS invites_insert ON public.workspace_invites;
DROP POLICY IF EXISTS invites_select ON public.workspace_invites;
DROP POLICY IF EXISTS departments_delete ON public.departments;
DROP POLICY IF EXISTS departments_update ON public.departments;
DROP POLICY IF EXISTS departments_insert ON public.departments;
DROP POLICY IF EXISTS departments_select ON public.departments;

-- Grants back to the 0003/0004 state (column-level INSERT lists)
REVOKE INSERT ON public.projects, public.tasks, public.task_comments,
                 public.workspace_members FROM authenticated;
REVOKE UPDATE (department_id, job_title) ON public.workspace_members FROM authenticated;
GRANT INSERT (workspace_id, user_id, role) ON public.workspace_members TO authenticated;
GRANT INSERT (workspace_id, key, name, description, status, owner_id, start_date, due_date)
  ON public.projects TO authenticated;
GRANT INSERT (project_id, number, title, description, status, priority,
              assignee_id, reporter_id, due_date, position) ON public.tasks TO authenticated;
GRANT INSERT (task_id, author_id, body) ON public.task_comments TO authenticated;

-- Triggers
DROP TRIGGER IF EXISTS projects_check_owner ON public.projects;
DROP TRIGGER IF EXISTS tasks_check_people ON public.tasks;
DROP TRIGGER IF EXISTS tasks_assign_number ON public.tasks;
DROP TRIGGER IF EXISTS projects_reset_task_seq ON public.projects;
DROP TRIGGER IF EXISTS workspace_members_set_joined_at ON public.workspace_members;
DROP TRIGGER IF EXISTS workspace_invites_set_created_at ON public.workspace_invites;
DROP TRIGGER IF EXISTS departments_set_timestamps ON public.departments;
DROP TRIGGER IF EXISTS task_comments_set_timestamps ON public.task_comments;
DROP TRIGGER IF EXISTS tasks_set_timestamps ON public.tasks;
DROP TRIGGER IF EXISTS projects_set_timestamps ON public.projects;
DROP TRIGGER IF EXISTS workspaces_set_timestamps ON public.workspaces;
DROP TRIGGER IF EXISTS users_set_timestamps ON public.users;

-- Functions
DROP FUNCTION IF EXISTS private.check_project_owner();
DROP FUNCTION IF EXISTS private.check_task_people();
DROP FUNCTION IF EXISTS private.is_active_member(uuid, uuid);
DROP FUNCTION IF EXISTS private.assign_task_number();
DROP FUNCTION IF EXISTS private.reset_task_seq();
DROP FUNCTION IF EXISTS private.set_joined_at();
DROP FUNCTION IF EXISTS private.set_created_at();
DROP FUNCTION IF EXISTS private.set_timestamps();

-- Tables and columns
DROP TABLE IF EXISTS public.workspace_invites;
ALTER TABLE public.workspace_members DROP CONSTRAINT IF EXISTS workspace_members_department_same_ws_fk;
ALTER TABLE public.workspace_members DROP CONSTRAINT IF EXISTS workspace_members_job_title_length;
DROP INDEX IF EXISTS public.workspace_members_department_idx;
ALTER TABLE public.workspace_members DROP COLUMN IF EXISTS job_title;
ALTER TABLE public.workspace_members DROP COLUMN IF EXISTS department_id;
DROP TABLE IF EXISTS public.departments;
-- task_seq is dropped; existing task numbers on tasks are kept as they are.
ALTER TABLE public.projects DROP COLUMN IF EXISTS task_seq;

COMMIT;
