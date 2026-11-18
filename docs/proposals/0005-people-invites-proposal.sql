-- =============================================================================
-- APPROVED AND APPLIED as drizzle/0005_people_invites.sql (kept for review history).
-- Migration 0005 (Phase 2, stage 1).
-- Departments, employee profile fields, invitations, task numbering,
-- updated_at handling and assignment integrity, with grants + RLS.
--
-- AMENDMENT (found while implementing, before applying): Drizzle's insert()
-- lists EVERY column, sending DEFAULT for unset ones, and Postgres requires
-- column INSERT permission even for an explicit DEFAULT. Under the 0003
-- column-level INSERT grants, every app insert via withRls() fails
-- (42501). Fix: grant INSERT on all columns of the tables the app writes,
-- and have BEFORE INSERT triggers force the columns clients must not control
-- (timestamps, joined_at, task_seq, task number). UPDATE stays restricted to
-- column lists (Drizzle updates only send the columns you set).
--
-- After approval: schema.ts is updated and Drizzle generates part A; part B is
-- hand-written from this file. Both run in Drizzle's single migration
-- transaction, so any error leaves the database unchanged.
-- Dry-run (rolled back):
--   npm run db:test-rls -- --dry-run docs/proposals/0005-people-invites-proposal.sql
-- =============================================================================

-- ---------------------------------------------------------------------------
-- PART A: tables and columns (what Drizzle will generate from schema.ts)
-- ---------------------------------------------------------------------------

CREATE TABLE "departments" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "workspace_id" uuid NOT NULL,
  "name" text NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "departments_id_workspace_id_unique" UNIQUE ("id", "workspace_id"),
  CONSTRAINT "departments_name_length" CHECK (char_length("name") BETWEEN 1 AND 80)
);
--> statement-breakpoint
ALTER TABLE "departments" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "departments" ADD CONSTRAINT "departments_workspace_id_workspaces_id_fk"
  FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade;
--> statement-breakpoint
-- Department names are unique per workspace, ignoring case.
CREATE UNIQUE INDEX "departments_workspace_name_idx" ON "departments" ("workspace_id", lower("name"));
--> statement-breakpoint

-- Employee profile fields live on the membership: the same person can have a
-- different title/department in another workspace.
ALTER TABLE "workspace_members" ADD COLUMN "department_id" uuid;
--> statement-breakpoint
ALTER TABLE "workspace_members" ADD COLUMN "job_title" text;
--> statement-breakpoint
ALTER TABLE "workspace_members" ADD CONSTRAINT "workspace_members_job_title_length"
  CHECK ("job_title" IS NULL OR char_length("job_title") <= 120);
--> statement-breakpoint
CREATE INDEX "workspace_members_department_idx" ON "workspace_members" ("department_id");
--> statement-breakpoint

-- Invitations. Only a SHA-256 hash of the token is stored; the raw token
-- exists only in the invite link. Owner can't be granted by invite (an owner
-- promotes a member after they join).
CREATE TABLE "workspace_invites" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "workspace_id" uuid NOT NULL,
  "email" varchar(320) NOT NULL,
  "role" "member_role" DEFAULT 'member' NOT NULL,
  "department_id" uuid,
  "job_title" text,
  "token_hash" text NOT NULL,
  "invited_by" uuid,
  "expires_at" timestamp with time zone NOT NULL,
  "accepted_at" timestamp with time zone,
  "accepted_by" uuid,
  "revoked_at" timestamp with time zone,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "workspace_invites_token_hash_unique" UNIQUE ("token_hash"),
  CONSTRAINT "workspace_invites_email_lowercase" CHECK ("email" = lower("email")),
  CONSTRAINT "workspace_invites_not_owner" CHECK ("role" <> 'owner'),
  CONSTRAINT "workspace_invites_token_hash_format" CHECK ("token_hash" ~ '^[0-9a-f]{64}$')
);
--> statement-breakpoint
ALTER TABLE "workspace_invites" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "workspace_invites" ADD CONSTRAINT "workspace_invites_workspace_id_workspaces_id_fk"
  FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade;
--> statement-breakpoint
ALTER TABLE "workspace_invites" ADD CONSTRAINT "workspace_invites_invited_by_users_id_fk"
  FOREIGN KEY ("invited_by") REFERENCES "public"."users"("id") ON DELETE set null;
--> statement-breakpoint
ALTER TABLE "workspace_invites" ADD CONSTRAINT "workspace_invites_accepted_by_users_id_fk"
  FOREIGN KEY ("accepted_by") REFERENCES "public"."users"("id") ON DELETE set null;
--> statement-breakpoint
-- At most one pending invite per email per workspace.
CREATE UNIQUE INDEX "workspace_invites_pending_idx" ON "workspace_invites" ("workspace_id", "email")
  WHERE "accepted_at" IS NULL AND "revoked_at" IS NULL;
--> statement-breakpoint

-- Per-project task counter (WEB-1, WEB-2, ...). Numbers are never reused,
-- even after a task is deleted.
ALTER TABLE "projects" ADD COLUMN "task_seq" integer DEFAULT 0 NOT NULL;
--> statement-breakpoint

-- ---------------------------------------------------------------------------
-- PART B: integrity, triggers, grants and policies (hand-written)
-- ---------------------------------------------------------------------------

-- 1. A department must belong to the SAME workspace as the membership/invite.
--    Composite FK; on department delete only department_id is cleared
--    (PostgreSQL 15+ column-list syntax), workspace_id is untouched.
ALTER TABLE "workspace_members" ADD CONSTRAINT "workspace_members_department_same_ws_fk"
  FOREIGN KEY ("department_id", "workspace_id")
  REFERENCES "public"."departments"("id", "workspace_id") ON DELETE SET NULL ("department_id");
--> statement-breakpoint
ALTER TABLE "workspace_invites" ADD CONSTRAINT "workspace_invites_department_same_ws_fk"
  FOREIGN KEY ("department_id", "workspace_id")
  REFERENCES "public"."departments"("id", "workspace_id") ON DELETE SET NULL ("department_id");
--> statement-breakpoint

-- 2. Timestamps are owned by the database, so the app (running as
--    `authenticated` under RLS) never controls them:
--    INSERT: created_at = updated_at = now(), whatever the client sent
--    UPDATE: updated_at = now(), created_at can't change
CREATE FUNCTION private.set_timestamps()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    NEW.created_at := now();
  ELSE
    NEW.created_at := OLD.created_at;
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER users_set_timestamps BEFORE INSERT OR UPDATE ON public.users
  FOR EACH ROW EXECUTE FUNCTION private.set_timestamps();
--> statement-breakpoint
CREATE TRIGGER workspaces_set_timestamps BEFORE INSERT OR UPDATE ON public.workspaces
  FOR EACH ROW EXECUTE FUNCTION private.set_timestamps();
--> statement-breakpoint
CREATE TRIGGER projects_set_timestamps BEFORE INSERT OR UPDATE ON public.projects
  FOR EACH ROW EXECUTE FUNCTION private.set_timestamps();
--> statement-breakpoint
CREATE TRIGGER tasks_set_timestamps BEFORE INSERT OR UPDATE ON public.tasks
  FOR EACH ROW EXECUTE FUNCTION private.set_timestamps();
--> statement-breakpoint
CREATE TRIGGER task_comments_set_timestamps BEFORE INSERT OR UPDATE ON public.task_comments
  FOR EACH ROW EXECUTE FUNCTION private.set_timestamps();
--> statement-breakpoint
CREATE TRIGGER departments_set_timestamps BEFORE INSERT OR UPDATE ON public.departments
  FOR EACH ROW EXECUTE FUNCTION private.set_timestamps();
--> statement-breakpoint
-- Tables with a single creation timestamp.
CREATE FUNCTION private.set_created_at()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    NEW.created_at := now();
  ELSE
    NEW.created_at := OLD.created_at;
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER workspace_invites_set_created_at BEFORE INSERT OR UPDATE ON public.workspace_invites
  FOR EACH ROW EXECUTE FUNCTION private.set_created_at();
--> statement-breakpoint
CREATE FUNCTION private.set_joined_at()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    NEW.joined_at := now();
  ELSE
    NEW.joined_at := OLD.joined_at;
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER workspace_members_set_joined_at BEFORE INSERT OR UPDATE ON public.workspace_members
  FOR EACH ROW EXECUTE FUNCTION private.set_joined_at();
--> statement-breakpoint
-- A new project's task counter always starts at 0.
CREATE FUNCTION private.reset_task_seq()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  NEW.task_seq := 0;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER projects_reset_task_seq BEFORE INSERT ON public.projects
  FOR EACH ROW EXECUTE FUNCTION private.reset_task_seq();
--> statement-breakpoint

-- 3. Task numbers come from the project's counter, assigned by the database.
--    SECURITY DEFINER (3rd definer function), because employees may create
--    tasks but must not be able to UPDATE projects. Why it's safe:
--      - it only ever increments task_seq on NEW.project_id; no other column,
--        no other table, no arguments, can't be called directly (trigger)
--      - it runs BEFORE the RLS insert check: if the caller isn't allowed to
--        create the task, the whole statement fails and the increment rolls
--        back with it
--      - the row lock on the project serializes concurrent inserts, so two
--        tasks can never get the same number
CREATE FUNCTION private.assign_task_number()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  UPDATE public.projects
     SET task_seq = task_seq + 1
   WHERE id = NEW.project_id
  RETURNING task_seq INTO NEW.number;
  IF NEW.number IS NULL THEN
    RAISE EXCEPTION 'Project % not found', NEW.project_id
      USING ERRCODE = 'foreign_key_violation';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER tasks_assign_number BEFORE INSERT ON public.tasks
  FOR EACH ROW EXECUTE FUNCTION private.assign_task_number();
--> statement-breakpoint
-- Backfill counters for existing projects (none today; safe if there were).
UPDATE public.projects p
   SET task_seq = COALESCE((SELECT max(t.number) FROM public.tasks t WHERE t.project_id = p.id), 0);
--> statement-breakpoint

-- 4. People referenced on projects and tasks must be ACTIVE members of that
--    workspace (closes the "assign an outsider" gap noted in the 0003 review).
--    Invoker: the caller's RLS already lets them see their workspace's members.
CREATE FUNCTION private.is_active_member(ws uuid, uid uuid)
RETURNS boolean
LANGUAGE sql STABLE
SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.workspace_members m
    WHERE m.workspace_id = ws AND m.user_id = uid AND m.status = 'active')
$$;
--> statement-breakpoint
CREATE FUNCTION private.check_task_people()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  ws uuid;
BEGIN
  SELECT p.workspace_id INTO ws FROM public.projects p WHERE p.id = NEW.project_id;
  IF NEW.assignee_id IS NOT NULL
     AND (TG_OP = 'INSERT' OR NEW.assignee_id IS DISTINCT FROM OLD.assignee_id)
     AND NOT private.is_active_member(ws, NEW.assignee_id) THEN
    RAISE EXCEPTION 'Assignee must be an active member of this workspace'
      USING ERRCODE = 'check_violation';
  END IF;
  IF TG_OP = 'INSERT' AND NEW.reporter_id IS NOT NULL
     AND NOT private.is_active_member(ws, NEW.reporter_id) THEN
    RAISE EXCEPTION 'Reporter must be an active member of this workspace'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER tasks_check_people BEFORE INSERT OR UPDATE OF assignee_id ON public.tasks
  FOR EACH ROW EXECUTE FUNCTION private.check_task_people();
--> statement-breakpoint
CREATE FUNCTION private.check_project_owner()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF NEW.owner_id IS NOT NULL
     AND (TG_OP = 'INSERT' OR NEW.owner_id IS DISTINCT FROM OLD.owner_id)
     AND NOT private.is_active_member(NEW.workspace_id, NEW.owner_id) THEN
    RAISE EXCEPTION 'Project owner must be an active member of this workspace'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER projects_check_owner BEFORE INSERT OR UPDATE OF owner_id ON public.projects
  FOR EACH ROW EXECUTE FUNCTION private.check_project_owner();
--> statement-breakpoint

REVOKE ALL ON FUNCTION private.set_timestamps() FROM PUBLIC, authenticated;
--> statement-breakpoint
REVOKE ALL ON FUNCTION private.set_created_at() FROM PUBLIC, authenticated;
--> statement-breakpoint
REVOKE ALL ON FUNCTION private.set_joined_at() FROM PUBLIC, authenticated;
--> statement-breakpoint
REVOKE ALL ON FUNCTION private.reset_task_seq() FROM PUBLIC, authenticated;
--> statement-breakpoint
REVOKE ALL ON FUNCTION private.assign_task_number() FROM PUBLIC, authenticated;
--> statement-breakpoint
REVOKE ALL ON FUNCTION private.check_task_people() FROM PUBLIC, authenticated;
--> statement-breakpoint
REVOKE ALL ON FUNCTION private.check_project_owner() FROM PUBLIC, authenticated;
--> statement-breakpoint
REVOKE ALL ON FUNCTION private.is_active_member(uuid, uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION private.is_active_member(uuid, uuid) TO authenticated;
--> statement-breakpoint

-- 5. Grants.
-- INSERT: all columns on the tables the app writes (Drizzle lists every
-- column). What a client may NOT control is forced by triggers instead:
-- timestamps, joined_at, task_seq, task numbers; invite acceptance fields by
-- the invites_insert policy. A client may pick a row's id (a random UUID it
-- generates), which is harmless: ids are only primary keys.
-- UPDATE: still column lists (unchanged idea from 0003), so rows can't be
-- moved between workspaces/projects/users and keys can't be rewritten.
GRANT INSERT ON public.projects, public.tasks, public.task_comments,
                public.workspace_members, public.departments TO authenticated;
--> statement-breakpoint
GRANT UPDATE (department_id, job_title) ON public.workspace_members TO authenticated;
--> statement-breakpoint
GRANT SELECT, DELETE ON public.departments TO authenticated;
--> statement-breakpoint
GRANT UPDATE (name) ON public.departments TO authenticated;
--> statement-breakpoint
-- Invites: token_hash is deliberately NOT readable through the API (the app
-- must select explicit columns, never select * / returning *).
GRANT SELECT (id, workspace_id, email, role, department_id, job_title, invited_by,
              expires_at, accepted_at, accepted_by, revoked_at, created_at)
  ON public.workspace_invites TO authenticated;
--> statement-breakpoint
GRANT INSERT ON public.workspace_invites TO authenticated;
--> statement-breakpoint
GRANT UPDATE (revoked_at) ON public.workspace_invites TO authenticated;
--> statement-breakpoint
-- No DELETE on invites: revoked/accepted invites stay as history.

-- 6. Policies.
-- departments: members see; admins+ manage.
CREATE POLICY departments_select ON public.departments FOR SELECT TO authenticated
  USING (private.has_role(workspace_id, 'member'));
--> statement-breakpoint
CREATE POLICY departments_insert ON public.departments FOR INSERT TO authenticated
  WITH CHECK (private.has_role(workspace_id, 'admin'));
--> statement-breakpoint
CREATE POLICY departments_update ON public.departments FOR UPDATE TO authenticated
  USING (private.has_role(workspace_id, 'admin'))
  WITH CHECK (private.has_role(workspace_id, 'admin'));
--> statement-breakpoint
CREATE POLICY departments_delete ON public.departments FOR DELETE TO authenticated
  USING (private.has_role(workspace_id, 'admin'));
--> statement-breakpoint

-- workspace_invites: admins+ only. Inviting is attributed to the caller.
-- Accepting an invite is NOT done through the API: the invitee isn't a member
-- yet, so the server verifies the token, the signed-in email and expiry, then
-- creates the membership with its privileged connection.
CREATE POLICY invites_select ON public.workspace_invites FOR SELECT TO authenticated
  USING (private.has_role(workspace_id, 'admin'));
--> statement-breakpoint
CREATE POLICY invites_insert ON public.workspace_invites FOR INSERT TO authenticated
  WITH CHECK (
    private.has_role(workspace_id, 'admin')
    AND invited_by = (SELECT auth.uid())
    AND accepted_at IS NULL AND accepted_by IS NULL AND revoked_at IS NULL);
--> statement-breakpoint
CREATE POLICY invites_update ON public.workspace_invites FOR UPDATE TO authenticated
  USING (private.has_role(workspace_id, 'admin') AND accepted_at IS NULL)
  WITH CHECK (private.has_role(workspace_id, 'admin'));
