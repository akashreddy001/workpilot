-- =============================================================================
-- APPROVED AND APPLIED as drizzle/0002_roles_status.sql + 0003_authz_rls.sql,
-- with the tasks_update policy later corrected by 0004_fix_task_claim.sql.
-- Kept for review history; the drizzle/ files are the source of truth.
-- Steps 3 and 4: database authorization + RLS.
-- After approval this becomes two Drizzle migrations:
--   0002_roles_status  (generated from schema.ts: manager role, membership
--                       status, suspensions, platform_admins, admin_audit_log)
--   0003_authz_rls     (hand-written: private helpers, grants, policies, triggers)
-- Drizzle applies all pending migrations in ONE transaction
-- (drizzle-orm/pg-core/dialect.js migrate()), so any error rolls back both.
-- Postgres can't USE a newly added enum value in the transaction that adds it,
-- so 0003 never casts 'manager' to member_role: roles are compared as text.
-- =============================================================================


-- ---------------------------------------------------------------------------
-- MIGRATION 0002_roles_status
-- ---------------------------------------------------------------------------

-- New role between admin and employee. Existing values are unchanged.
-- NOTE: enum values can't be removed later without rebuilding the type.
ALTER TYPE public.member_role ADD VALUE IF NOT EXISTS 'manager';

-- "Active membership": suspended members keep their history but lose access.
CREATE TYPE public.member_status AS ENUM ('active', 'suspended');
ALTER TABLE public.workspace_members
  ADD COLUMN status public.member_status NOT NULL DEFAULT 'active';

-- Super Admin (platform operator) ------------------------------------------
-- NOT a workspace role: it never appears in member_role, can't be granted by
-- any workspace owner, and has no RLS bypass. Super Admins act only through
-- the server (which connects as postgres) on audited admin screens.

-- Platform-wide suspension, set only by Super Admins via the server.
-- Workspace admins can't touch these columns (no column grant in 0003).
ALTER TABLE public.workspaces ADD COLUMN suspended_at timestamptz;
ALTER TABLE public.workspaces ADD COLUMN suspended_reason text;
ALTER TABLE public.users ADD COLUMN suspended_at timestamptz;
ALTER TABLE public.users ADD COLUMN suspended_reason text;

-- Who is a Super Admin. Granted ONLY by running SQL as the database owner
-- (e.g. Supabase SQL editor). No API grant, no policy, no app code writes here.
CREATE TABLE public.platform_admins (
  user_id uuid PRIMARY KEY REFERENCES public.users(id) ON DELETE CASCADE,
  granted_at timestamptz NOT NULL DEFAULT now(),
  granted_by text NOT NULL,   -- free text, e.g. 'akash via SQL editor'
  note text
);
ALTER TABLE public.platform_admins ENABLE ROW LEVEL SECURITY;

-- Append-only record of every Super Admin action (and support views).
-- No foreign keys on workspace/target so entries survive deletions.
CREATE TABLE public.admin_audit_log (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  actor_id uuid NOT NULL,      -- the Super Admin's user id
  actor_email text NOT NULL,   -- copied at write time, survives account changes
  action text NOT NULL,        -- e.g. 'workspace.view', 'workspace.suspend', 'ownership.recover'
  workspace_id uuid,
  target_user_id uuid,
  reason text,
  details jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX admin_audit_log_workspace_idx ON public.admin_audit_log (workspace_id, created_at DESC);
CREATE INDEX admin_audit_log_actor_idx ON public.admin_audit_log (actor_id, created_at DESC);
ALTER TABLE public.admin_audit_log ENABLE ROW LEVEL SECURITY;


-- ---------------------------------------------------------------------------
-- MIGRATION 0003_authz_rls
-- ---------------------------------------------------------------------------

-- 1. Private schema for helpers. Not in the API's exposed schemas
--    (only public and graphql_public are), so these can't be called as RPC.
CREATE SCHEMA IF NOT EXISTS private;
REVOKE ALL ON SCHEMA private FROM PUBLIC;
GRANT USAGE ON SCHEMA private TO authenticated;

-- 2. Role ranking: owner 4 > admin 3 > manager 2 > member (employee) 1.
CREATE FUNCTION private.role_rank(r text)
RETURNS int
LANGUAGE sql IMMUTABLE PARALLEL SAFE
SET search_path = ''
AS $$
  SELECT CASE r WHEN 'owner' THEN 4 WHEN 'admin' THEN 3
                WHEN 'manager' THEN 2 WHEN 'member' THEN 1 ELSE 0 END
$$;

-- 3. SECURITY DEFINER function 1 of 2 (the other is the 7a trigger).
--    Returns the CALLER's active role in a workspace, or NULL.
--    Why definer: policies on workspace_members must read workspace_members;
--    as invoker that would re-enter the same policy (infinite recursion).
--    Why it's safe:
--      - only ever looks up auth.uid(); it can't report other users' roles
--      - returns NULL for "not a member" and "no such workspace" alike (no oracle)
--      - search_path = '' and fully qualified names (no search_path hijack)
--      - lives in private (not exposed); EXECUTE only for authenticated
--      - STABLE, read-only, no dynamic SQL
--    "Active" means: membership active AND workspace not suspended AND user
--    not suspended. So a Super Admin suspension cuts off API access for every
--    policy at once, because every policy goes through this function.
CREATE FUNCTION private.my_role(ws uuid)
RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT m.role::text
  FROM public.workspace_members m
  JOIN public.workspaces w ON w.id = m.workspace_id
  JOIN public.users u ON u.id = m.user_id
  WHERE m.workspace_id = ws
    AND m.user_id = (SELECT auth.uid())
    AND m.status = 'active'
    AND w.suspended_at IS NULL
    AND u.suspended_at IS NULL
$$;

-- 4. Invoker helpers (run with the caller's rights, so RLS still applies).
CREATE FUNCTION private.has_role(ws uuid, minimum text)
RETURNS boolean
LANGUAGE sql STABLE
SET search_path = ''
AS $$
  SELECT coalesce(private.role_rank(private.my_role(ws)) >= private.role_rank(minimum), false)
$$;

-- Project -> workspace lookup as the caller: non-members can't see the project
-- row, so this returns false without revealing whether the project exists.
CREATE FUNCTION private.has_project_role(p uuid, minimum text)
RETURNS boolean
LANGUAGE sql STABLE
SET search_path = ''
AS $$
  SELECT coalesce(
    (SELECT private.has_role(pr.workspace_id, minimum) FROM public.projects pr WHERE pr.id = p),
    false)
$$;

CREATE FUNCTION private.has_task_role(t uuid, minimum text)
RETURNS boolean
LANGUAGE sql STABLE
SET search_path = ''
AS $$
  SELECT coalesce(
    (SELECT private.has_project_role(tk.project_id, minimum) FROM public.tasks tk WHERE tk.id = t),
    false)
$$;

REVOKE ALL ON ALL FUNCTIONS IN SCHEMA private FROM PUBLIC;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA private TO authenticated;

-- 5. Least-privilege table grants.
--    anon: nothing. authenticated: only what the policies below can allow,
--    with column lists so keys and ownership columns can't be rewritten
--    (no moving a project to another workspace, a task to another project,
--    or a membership to another user).
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM anon, authenticated;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public
  REVOKE ALL ON TABLES FROM anon, authenticated;

GRANT SELECT ON public.users TO authenticated;
GRANT UPDATE (name, avatar_url) ON public.users TO authenticated;

GRANT SELECT, DELETE ON public.workspaces TO authenticated;
GRANT UPDATE (name, slug) ON public.workspaces TO authenticated;
-- No INSERT: workspaces are created by the server (onboarding), which
-- connects as postgres and creates workspace + owner atomically.

GRANT SELECT, DELETE ON public.workspace_members TO authenticated;
GRANT INSERT (workspace_id, user_id, role) ON public.workspace_members TO authenticated;
GRANT UPDATE (role, status) ON public.workspace_members TO authenticated;

GRANT SELECT, DELETE ON public.projects TO authenticated;
GRANT INSERT (workspace_id, key, name, description, status, owner_id, start_date, due_date)
  ON public.projects TO authenticated;
GRANT UPDATE (key, name, description, status, owner_id, start_date, due_date)
  ON public.projects TO authenticated;

GRANT SELECT, DELETE ON public.tasks TO authenticated;
GRANT INSERT (project_id, number, title, description, status, priority,
              assignee_id, reporter_id, due_date, position)
  ON public.tasks TO authenticated;
GRANT UPDATE (title, description, status, priority, assignee_id, due_date,
              position, completed_at)
  ON public.tasks TO authenticated;

GRANT SELECT, DELETE ON public.task_comments TO authenticated;
GRANT INSERT (task_id, author_id, body) ON public.task_comments TO authenticated;
GRANT UPDATE (body) ON public.task_comments TO authenticated;

-- platform_admins and admin_audit_log: NO grants to anon or authenticated
-- (the REVOKE ALL above already covers them), RLS enabled with NO policies.
-- Only the database owner (the server's postgres connection, or the SQL
-- editor) can read or write them. Nobody can make themselves a Super Admin
-- through the API, and nobody can read who the Super Admins are.
-- Note: suspended_at / suspended_reason are deliberately missing from the
-- UPDATE column lists on workspaces and users above.

-- 6. Policies. All are TO authenticated; anon has no policies (and no grants).
--    auth.uid() is wrapped in SELECT so Postgres evaluates it once per query.

-- users: yourself, plus people who share an active workspace with you.
CREATE POLICY users_select ON public.users FOR SELECT TO authenticated
  USING (
    id = (SELECT auth.uid())
    OR EXISTS (
      SELECT 1 FROM public.workspace_members me
      JOIN public.workspace_members them ON them.workspace_id = me.workspace_id
      WHERE me.user_id = (SELECT auth.uid()) AND me.status = 'active'
        AND them.user_id = users.id AND them.status = 'active'));
CREATE POLICY users_update_self ON public.users FOR UPDATE TO authenticated
  USING (id = (SELECT auth.uid()))
  WITH CHECK (id = (SELECT auth.uid()));

-- workspaces: members see; admins edit name/slug; only owners delete.
CREATE POLICY workspaces_select ON public.workspaces FOR SELECT TO authenticated
  USING (private.has_role(id, 'member'));
CREATE POLICY workspaces_update ON public.workspaces FOR UPDATE TO authenticated
  USING (private.has_role(id, 'admin'))
  WITH CHECK (private.has_role(id, 'admin'));
CREATE POLICY workspaces_delete ON public.workspaces FOR DELETE TO authenticated
  USING (private.has_role(id, 'owner'));

-- workspace_members: the core anti-escalation rules.
--   * see: your own row, or every row of a workspace you're active in
--   * add/change/remove: admins and owners only (managers and employees can't)
--   * nobody adds, changes or removes THEMSELVES via these policies
--     (no self-promotion); leaving is the one self-action, and owners can't leave
--   * granting, changing or removing 'owner' needs an owner
CREATE POLICY members_select ON public.workspace_members FOR SELECT TO authenticated
  USING (user_id = (SELECT auth.uid()) OR private.has_role(workspace_id, 'member'));

CREATE POLICY members_insert ON public.workspace_members FOR INSERT TO authenticated
  WITH CHECK (
    private.has_role(workspace_id, 'admin')
    AND user_id <> (SELECT auth.uid())
    AND (role <> 'owner' OR private.has_role(workspace_id, 'owner')));

CREATE POLICY members_update ON public.workspace_members FOR UPDATE TO authenticated
  USING (       -- the row as it is now
    private.has_role(workspace_id, 'admin')
    AND user_id <> (SELECT auth.uid())
    AND (role <> 'owner' OR private.has_role(workspace_id, 'owner')))
  WITH CHECK (  -- the row as it would become
    private.has_role(workspace_id, 'admin')
    AND user_id <> (SELECT auth.uid())
    AND (role <> 'owner' OR private.has_role(workspace_id, 'owner')));

CREATE POLICY members_delete ON public.workspace_members FOR DELETE TO authenticated
  USING (
    (user_id = (SELECT auth.uid()) AND role <> 'owner')
    OR (private.has_role(workspace_id, 'admin')
        AND user_id <> (SELECT auth.uid())
        AND (role <> 'owner' OR private.has_role(workspace_id, 'owner'))));

-- projects: members see; managers+ create/edit; admins+ delete.
CREATE POLICY projects_select ON public.projects FOR SELECT TO authenticated
  USING (private.has_role(workspace_id, 'member'));
CREATE POLICY projects_insert ON public.projects FOR INSERT TO authenticated
  WITH CHECK (private.has_role(workspace_id, 'manager'));
CREATE POLICY projects_update ON public.projects FOR UPDATE TO authenticated
  USING (private.has_role(workspace_id, 'manager'))
  WITH CHECK (private.has_role(workspace_id, 'manager'));
CREATE POLICY projects_delete ON public.projects FOR DELETE TO authenticated
  USING (private.has_role(workspace_id, 'admin'));

-- tasks: members see and create (as reporter); employees edit tasks assigned
-- to or reported by them; managers+ edit any; admins+ delete.
CREATE POLICY tasks_select ON public.tasks FOR SELECT TO authenticated
  USING (private.has_project_role(project_id, 'member'));
CREATE POLICY tasks_insert ON public.tasks FOR INSERT TO authenticated
  WITH CHECK (
    private.has_project_role(project_id, 'member')
    AND reporter_id = (SELECT auth.uid())
    AND (assignee_id IS NULL OR assignee_id = (SELECT auth.uid())
         OR private.has_project_role(project_id, 'manager')));
CREATE POLICY tasks_update ON public.tasks FOR UPDATE TO authenticated
  USING (
    private.has_project_role(project_id, 'manager')
    OR (private.has_project_role(project_id, 'member')
        AND (assignee_id = (SELECT auth.uid()) OR reporter_id = (SELECT auth.uid()))))
  WITH CHECK (private.has_project_role(project_id, 'member'));
CREATE POLICY tasks_delete ON public.tasks FOR DELETE TO authenticated
  USING (private.has_project_role(project_id, 'admin'));

-- task_comments: members see and comment as themselves; authors edit their
-- own; authors or admins+ delete.
CREATE POLICY comments_select ON public.task_comments FOR SELECT TO authenticated
  USING (private.has_task_role(task_id, 'member'));
CREATE POLICY comments_insert ON public.task_comments FOR INSERT TO authenticated
  WITH CHECK (private.has_task_role(task_id, 'member') AND author_id = (SELECT auth.uid()));
CREATE POLICY comments_update ON public.task_comments FOR UPDATE TO authenticated
  USING (author_id = (SELECT auth.uid()) AND private.has_task_role(task_id, 'member'))
  WITH CHECK (author_id = (SELECT auth.uid()));
CREATE POLICY comments_delete ON public.task_comments FOR DELETE TO authenticated
  USING (
    (author_id = (SELECT auth.uid()) AND private.has_task_role(task_id, 'member'))
    OR private.has_task_role(task_id, 'admin'));

-- 7. Triggers for rules a policy can't express (they need OLD vs NEW).
--    They apply to every connection, including the server (postgres).

-- 7a. A workspace always keeps at least one active owner.
--     Skipped when the workspace itself (or the owner's account) is being
--     deleted, so ON DELETE CASCADE still works.
--     SECURITY DEFINER on purpose (review finding): as invoker, the EXISTS
--     checks would only see rows the caller's RLS allows, and a hidden row
--     would make the guard skip itself (fail open). As definer it always sees
--     the real rows. Safe: a trigger function can't be called directly, takes
--     no arguments beyond OLD/NEW, and only reads.
CREATE FUNCTION private.keep_an_owner()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF OLD.role = 'owner' AND OLD.status = 'active'
     AND (TG_OP = 'DELETE' OR NEW.role <> 'owner' OR NEW.status <> 'active')
     AND EXISTS (SELECT 1 FROM public.workspaces w WHERE w.id = OLD.workspace_id)
     AND EXISTS (SELECT 1 FROM public.users u WHERE u.id = OLD.user_id)
     AND NOT EXISTS (
       SELECT 1 FROM public.workspace_members m
       WHERE m.workspace_id = OLD.workspace_id AND m.user_id <> OLD.user_id
         AND m.role = 'owner' AND m.status = 'active')
  THEN
    RAISE EXCEPTION 'A workspace must keep at least one active owner'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN COALESCE(NEW, OLD);
END;
$$;
CREATE TRIGGER workspace_members_keep_owner
  BEFORE UPDATE OR DELETE ON public.workspace_members
  FOR EACH ROW EXECUTE FUNCTION private.keep_an_owner();

-- 7b. Employees may only take an unassigned task for themselves; managers+
--     reassign freely. Only applies to API callers (auth.uid() is set); the
--     server enforces the same rule with canAssignTask().
CREATE FUNCTION private.enforce_task_assignment()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  uid uuid := (SELECT auth.uid());
BEGIN
  IF uid IS NOT NULL
     AND NEW.assignee_id IS DISTINCT FROM OLD.assignee_id
     AND NOT private.has_project_role(NEW.project_id, 'manager')
     AND NOT (OLD.assignee_id IS NULL AND NEW.assignee_id = uid)
  THEN
    RAISE EXCEPTION 'Only managers and admins can reassign tasks'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER tasks_enforce_assignment
  BEFORE UPDATE OF assignee_id ON public.tasks
  FOR EACH ROW EXECUTE FUNCTION private.enforce_task_assignment();

-- 7c. The audit log is append-only: no UPDATE, DELETE or TRUNCATE, for
--     anyone, including the server. (The database owner could still drop the
--     trigger deliberately; that itself would show up in migration history.)
CREATE FUNCTION private.audit_log_is_append_only()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  RAISE EXCEPTION 'admin_audit_log is append-only'
    USING ERRCODE = 'insufficient_privilege';
END;
$$;
CREATE TRIGGER admin_audit_log_no_update_delete
  BEFORE UPDATE OR DELETE ON public.admin_audit_log
  FOR EACH ROW EXECUTE FUNCTION private.audit_log_is_append_only();
CREATE TRIGGER admin_audit_log_no_truncate
  BEFORE TRUNCATE ON public.admin_audit_log
  FOR EACH STATEMENT EXECUTE FUNCTION private.audit_log_is_append_only();

REVOKE ALL ON FUNCTION private.keep_an_owner() FROM PUBLIC, authenticated;
REVOKE ALL ON FUNCTION private.enforce_task_assignment() FROM PUBLIC, authenticated;
REVOKE ALL ON FUNCTION private.audit_log_is_append_only() FROM PUBLIC, authenticated;
