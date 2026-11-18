-- =============================================================================
-- ROLLBACK for 0002_roles_status + 0003_authz_rls + 0004_fix_task_claim.
-- (0004 only replaces the tasks_update policy, which step 2 drops.)
--
-- When you'd need this: only if the migration APPLIED SUCCESSFULLY and you
-- later want it gone. If the migration FAILS, nothing is needed: Drizzle runs
-- all pending migrations in one transaction, so a failure changes nothing.
--
-- Run as one transaction (e.g. Supabase SQL editor, or psql with -1).
-- Step 5b deletes the audit log; see the warning there.
-- Afterwards also: delete drizzle/0002_*.sql, 0003_*.sql, 0004_*.sql, their
-- snapshot files and journal entries, and revert src/db/schema.ts.
-- =============================================================================
BEGIN;

-- 1. Triggers
DROP TRIGGER IF EXISTS admin_audit_log_no_truncate ON public.admin_audit_log;
DROP TRIGGER IF EXISTS admin_audit_log_no_update_delete ON public.admin_audit_log;
DROP TRIGGER IF EXISTS tasks_enforce_assignment ON public.tasks;
DROP TRIGGER IF EXISTS workspace_members_keep_owner ON public.workspace_members;

-- 2. Policies
DROP POLICY IF EXISTS users_select ON public.users;
DROP POLICY IF EXISTS users_update_self ON public.users;
DROP POLICY IF EXISTS workspaces_select ON public.workspaces;
DROP POLICY IF EXISTS workspaces_update ON public.workspaces;
DROP POLICY IF EXISTS workspaces_delete ON public.workspaces;
DROP POLICY IF EXISTS members_select ON public.workspace_members;
DROP POLICY IF EXISTS members_insert ON public.workspace_members;
DROP POLICY IF EXISTS members_update ON public.workspace_members;
DROP POLICY IF EXISTS members_delete ON public.workspace_members;
DROP POLICY IF EXISTS projects_select ON public.projects;
DROP POLICY IF EXISTS projects_insert ON public.projects;
DROP POLICY IF EXISTS projects_update ON public.projects;
DROP POLICY IF EXISTS projects_delete ON public.projects;
DROP POLICY IF EXISTS tasks_select ON public.tasks;
DROP POLICY IF EXISTS tasks_insert ON public.tasks;
DROP POLICY IF EXISTS tasks_update ON public.tasks;
DROP POLICY IF EXISTS tasks_delete ON public.tasks;
DROP POLICY IF EXISTS comments_select ON public.task_comments;
DROP POLICY IF EXISTS comments_insert ON public.task_comments;
DROP POLICY IF EXISTS comments_update ON public.task_comments;
DROP POLICY IF EXISTS comments_delete ON public.task_comments;

-- 3. Helper functions and schema. RESTRICT (default): fails loudly if anything
--    unexpected still depends on them, instead of silently dropping it.
DROP FUNCTION IF EXISTS private.audit_log_is_append_only();
DROP FUNCTION IF EXISTS private.enforce_task_assignment();
DROP FUNCTION IF EXISTS private.keep_an_owner();
DROP FUNCTION IF EXISTS private.has_task_role(uuid, text);
DROP FUNCTION IF EXISTS private.has_project_role(uuid, text);
DROP FUNCTION IF EXISTS private.has_role(uuid, text);
DROP FUNCTION IF EXISTS private.my_role(uuid);
DROP FUNCTION IF EXISTS private.role_rank(text);
DROP SCHEMA IF EXISTS private;

-- 4. Grants: remove what 0003 granted to authenticated. RLS stays enabled with
--    no policies, so the API is fully closed again (the pre-migration state).
--    The old loose REFERENCES/TRIGGER grants are deliberately NOT restored.
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM authenticated, anon;

-- 5. Membership status
ALTER TABLE public.workspace_members DROP COLUMN IF EXISTS status;
DROP TYPE IF EXISTS public.member_status;

-- 5b. Super Admin tables and suspension columns.
--     WARNING: this permanently deletes the audit log and the Super Admin list.
--     Export them first if they hold anything you need:
--       SELECT * FROM public.admin_audit_log;  SELECT * FROM public.platform_admins;
--     Suspended workspaces/users become active again once the columns are gone.
DROP TABLE IF EXISTS public.admin_audit_log;
DROP TABLE IF EXISTS public.platform_admins;
ALTER TABLE public.workspaces DROP COLUMN IF EXISTS suspended_reason;
ALTER TABLE public.workspaces DROP COLUMN IF EXISTS suspended_at;
ALTER TABLE public.users DROP COLUMN IF EXISTS suspended_reason;
ALTER TABLE public.users DROP COLUMN IF EXISTS suspended_at;

-- 6. 'manager' enum value: Postgres can't drop an enum value. It stays,
--    unused and harmless. Make sure no one still has it:
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.workspace_members WHERE role::text = 'manager') THEN
    RAISE EXCEPTION 'Some members are still managers; change their role first';
  END IF;
END $$;

-- 7. Drizzle's migration history (so a future `db:migrate` re-applies cleanly).
--    Replace with the three newest ids shown by:
--    SELECT id, hash FROM drizzle.__drizzle_migrations ORDER BY id;
-- DELETE FROM drizzle.__drizzle_migrations WHERE id IN (<0002>, <0003>, <0004>);

COMMIT;
