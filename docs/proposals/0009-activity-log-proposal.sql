-- =============================================================================
-- APPROVED AND APPLIED as drizzle/0009_activity_log.sql (kept for review history).
-- Migration 0009 (Phase 3, stage 4): activity history.
--
-- What it adds
--   An append-only activity_log, written ONLY by database triggers, so every
--   change is recorded no matter which code path made it (app, Supabase API,
--   server or a Super Admin action). One row per change:
--     tasks:       created, deleted, status, assignee, priority, due date,
--                  title, description (that it changed, not the text)
--     comments:    added (not the text, so deleting a comment really removes
--                  its words)
--     attachments: added (once the upload finished), deleted (file name kept)
--     projects:    created, deleted, status, owner, due date, renamed
--   Shown on task and project pages, plus a workspace feed for managers and
--   above (the feed is a page choice: every member can already see every
--   task and its history, so RLS doesn't restrict it further).
--
-- History outlives what it describes
--   Entries stay after their task or project is deleted, so the table has NO
--   foreign keys to tasks, projects or users; instead it keeps a short label
--   snapshot ("WEB-3 Finalise homepage copy", or the project name). Actor
--   names are NOT copied: they're looked up when shown, so a deleted user
--   becomes "Former member" instead of their name living on in the log.
--   The one exception: deleting a WORKSPACE deletes its whole history
--   (foreign key ON DELETE CASCADE), so a workspace can be fully removed.
--
-- Append-only
--   No UPDATE, DELETE or TRUNCATE for anyone, including the server, except
--   the cascade when the workspace itself is deleted. API callers can only
--   SELECT (no INSERT grant: rows come only from the triggers).
--
-- Who can read
--   Active members of the workspace (private.has_role(..., 'member')), the
--   same people who can see the tasks and projects themselves. Suspended
--   members, outsiders and anon see nothing.
--
-- Cascades don't spam the log
--   Deleting a project logs "project deleted" once, not one entry per task;
--   deleting a task doesn't log each of its attachments; deleting a
--   workspace logs nothing (its history is deleted with it).
--
-- Backfill
--   Existing tasks and projects get one "created" entry each, dated with
--   their real created_at (task actor = its reporter; project actor unknown).
--   Today that's only your one workspace.
--
-- Everything runs in Drizzle's single migration transaction.
-- Dry-run (rolled back):
--   npm run db:test-rls -- --dry-run docs/proposals/0009-activity-log-proposal.sql
-- Rollback: docs/proposals/0009-activity-log-rollback.sql
-- =============================================================================

-- ---------------------------------------------------------------------------
-- PART A: enum, table, indexes (what Drizzle will generate from schema.ts)
-- ---------------------------------------------------------------------------

CREATE TYPE "public"."activity_action" AS ENUM (
  'task_created', 'task_deleted', 'task_status_changed', 'task_assignee_changed',
  'task_priority_changed', 'task_due_date_changed', 'task_title_changed', 'task_description_changed',
  'comment_added', 'attachment_added', 'attachment_deleted',
  'project_created', 'project_deleted', 'project_status_changed', 'project_owner_changed',
  'project_due_date_changed', 'project_renamed');
--> statement-breakpoint
CREATE TABLE "activity_log" (
  "id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY,
  "workspace_id" uuid NOT NULL,
  -- No foreign keys below on purpose: entries outlive tasks, projects, users.
  "project_id" uuid NOT NULL,
  "task_id" uuid,
  "actor_id" uuid,
  "action" "activity_action" NOT NULL,
  -- Snapshot: "<KEY>-<number> <title>" for task events, the name for projects.
  "label" text NOT NULL,
  -- {"from": ..., "to": ...} for changes; ids/file names for comments and files.
  "details" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "activity_log_task_actions" CHECK (
    ("action"::text LIKE 'project\_%') = ("task_id" IS NULL))
);
--> statement-breakpoint
ALTER TABLE "activity_log" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "activity_log" ADD CONSTRAINT "activity_log_workspace_id_workspaces_id_fk"
  FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade;
--> statement-breakpoint
CREATE INDEX "activity_log_workspace_idx" ON "activity_log" ("workspace_id", "created_at" DESC, "id" DESC);
--> statement-breakpoint
CREATE INDEX "activity_log_project_idx" ON "activity_log" ("project_id", "created_at" DESC, "id" DESC);
--> statement-breakpoint
CREATE INDEX "activity_log_task_idx" ON "activity_log" ("task_id", "created_at" DESC, "id" DESC) WHERE "task_id" IS NOT NULL;
--> statement-breakpoint

-- ---------------------------------------------------------------------------
-- PART B: append-only guard, logging triggers, grants, RLS, backfill
-- ---------------------------------------------------------------------------

-- B1. Append-only. Deletes are allowed only as the cascade from deleting the
--     workspace (the workspace row is already gone when the cascade runs; the
--     same check 0003's keep_an_owner relies on).
CREATE FUNCTION private.activity_log_is_append_only()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF TG_OP = 'DELETE' AND NOT EXISTS (SELECT 1 FROM public.workspaces w WHERE w.id = OLD.workspace_id) THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'activity_log is append-only' USING ERRCODE = 'insufficient_privilege';
END;
$$;
--> statement-breakpoint
CREATE TRIGGER activity_log_no_update_delete
  BEFORE UPDATE OR DELETE ON public.activity_log
  FOR EACH ROW EXECUTE FUNCTION private.activity_log_is_append_only();
--> statement-breakpoint
CREATE TRIGGER activity_log_no_truncate
  BEFORE TRUNCATE ON public.activity_log
  FOR EACH STATEMENT EXECUTE FUNCTION private.activity_log_is_append_only();
--> statement-breakpoint

-- B2. The logging triggers below are SECURITY DEFINER: API callers have no
--     INSERT on activity_log (deliberately, so entries can't be forged), and a
--     trigger must also see the project row to build the label. Why safe:
--       - trigger functions can't be called directly; they only see OLD/NEW
--       - they only ever INSERT log rows describing the change that fired them
--       - actor is auth.uid() (NULL for server or Super Admin changes)
--       - AFTER triggers: they run only once the change passed RLS and every
--         BEFORE check
--       - search_path = '' and fully qualified names; no dynamic SQL
--     They skip logging when the parent is already gone (cascades).

-- Tasks.
CREATE FUNCTION private.log_task_activity()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  actor uuid := (SELECT auth.uid());
  t public.tasks%ROWTYPE := COALESCE(NEW, OLD);
  p record;
  lbl text;
BEGIN
  SELECT pr.workspace_id, pr.key INTO p FROM public.projects pr WHERE pr.id = t.project_id;
  -- Project (or workspace) being deleted: that delete is logged on its own.
  IF NOT FOUND THEN RETURN NULL; END IF;
  lbl := p.key || '-' || t.number || ' ' || t.title;

  IF TG_OP = 'INSERT' THEN
    INSERT INTO public.activity_log (workspace_id, project_id, task_id, actor_id, action, label, details)
    VALUES (p.workspace_id, t.project_id, t.id, actor, 'task_created', lbl,
            jsonb_build_object('status', t.status, 'assignee', t.assignee_id));
  ELSIF TG_OP = 'DELETE' THEN
    INSERT INTO public.activity_log (workspace_id, project_id, task_id, actor_id, action, label)
    VALUES (p.workspace_id, t.project_id, t.id, actor, 'task_deleted', lbl);
  ELSE
    INSERT INTO public.activity_log (workspace_id, project_id, task_id, actor_id, action, label, details)
    SELECT p.workspace_id, t.project_id, t.id, actor, c.action, lbl, c.details
    FROM (VALUES
      (OLD.status IS DISTINCT FROM NEW.status, 'task_status_changed'::public.activity_action,
         jsonb_build_object('from', OLD.status, 'to', NEW.status)),
      (OLD.assignee_id IS DISTINCT FROM NEW.assignee_id, 'task_assignee_changed',
         jsonb_build_object('from', OLD.assignee_id, 'to', NEW.assignee_id)),
      (OLD.priority IS DISTINCT FROM NEW.priority, 'task_priority_changed',
         jsonb_build_object('from', OLD.priority, 'to', NEW.priority)),
      (OLD.due_date IS DISTINCT FROM NEW.due_date, 'task_due_date_changed',
         jsonb_build_object('from', OLD.due_date, 'to', NEW.due_date)),
      (OLD.title IS DISTINCT FROM NEW.title, 'task_title_changed',
         jsonb_build_object('from', OLD.title, 'to', NEW.title)),
      (OLD.description IS DISTINCT FROM NEW.description, 'task_description_changed', '{}'::jsonb)
    ) AS c(changed, action, details)
    WHERE c.changed;
  END IF;
  RETURN NULL;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER tasks_log_activity
  AFTER INSERT OR UPDATE OR DELETE ON public.tasks
  FOR EACH ROW EXECUTE FUNCTION private.log_task_activity();
--> statement-breakpoint

-- Comments (added only; edits and deletes are not logged, and the text never is).
CREATE FUNCTION private.log_comment_activity()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  r record;
BEGIN
  SELECT pr.workspace_id, t.project_id, pr.key || '-' || t.number || ' ' || t.title AS lbl
    INTO r
  FROM public.tasks t JOIN public.projects pr ON pr.id = t.project_id
  WHERE t.id = NEW.task_id;
  IF FOUND THEN
    INSERT INTO public.activity_log (workspace_id, project_id, task_id, actor_id, action, label, details)
    VALUES (r.workspace_id, r.project_id, NEW.task_id, NEW.author_id, 'comment_added', r.lbl,
            jsonb_build_object('comment', NEW.id));
  END IF;
  RETURN NULL;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER task_comments_log_activity
  AFTER INSERT ON public.task_comments
  FOR EACH ROW EXECUTE FUNCTION private.log_comment_activity();
--> statement-breakpoint

-- Attachments: "added" when an upload finishes (uploaded_at set), "deleted"
-- for finished files only, and not when their task is being deleted.
CREATE FUNCTION private.log_attachment_activity()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  a public.task_attachments%ROWTYPE := COALESCE(NEW, OLD);
  r record;
BEGIN
  IF TG_OP = 'UPDATE' AND NOT (OLD.uploaded_at IS NULL AND NEW.uploaded_at IS NOT NULL) THEN RETURN NULL; END IF;
  IF TG_OP = 'DELETE' AND OLD.uploaded_at IS NULL THEN RETURN NULL; END IF;
  SELECT pr.workspace_id, t.project_id, pr.key || '-' || t.number || ' ' || t.title AS lbl
    INTO r
  FROM public.tasks t JOIN public.projects pr ON pr.id = t.project_id
  WHERE t.id = a.task_id;
  IF NOT FOUND THEN RETURN NULL; END IF;
  INSERT INTO public.activity_log (workspace_id, project_id, task_id, actor_id, action, label, details)
  VALUES (r.workspace_id, r.project_id, a.task_id,
          CASE WHEN TG_OP = 'UPDATE' THEN a.uploaded_by ELSE (SELECT auth.uid()) END,
          CASE WHEN TG_OP = 'UPDATE' THEN 'attachment_added'::public.activity_action ELSE 'attachment_deleted' END,
          r.lbl, jsonb_build_object('attachment', a.id, 'file_name', a.file_name));
  RETURN NULL;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER task_attachments_log_activity
  AFTER UPDATE OF uploaded_at OR DELETE ON public.task_attachments
  FOR EACH ROW EXECUTE FUNCTION private.log_attachment_activity();
--> statement-breakpoint

-- Projects.
CREATE FUNCTION private.log_project_activity()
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
         jsonb_build_object('from', OLD.name, 'to', NEW.name))
    ) AS c(changed, action, details)
    WHERE c.changed;
  END IF;
  RETURN NULL;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER projects_log_activity
  AFTER INSERT OR UPDATE OR DELETE ON public.projects
  FOR EACH ROW EXECUTE FUNCTION private.log_project_activity();
--> statement-breakpoint
REVOKE ALL ON FUNCTION private.activity_log_is_append_only() FROM PUBLIC, authenticated;
--> statement-breakpoint
REVOKE ALL ON FUNCTION private.log_task_activity() FROM PUBLIC, authenticated;
--> statement-breakpoint
REVOKE ALL ON FUNCTION private.log_comment_activity() FROM PUBLIC, authenticated;
--> statement-breakpoint
REVOKE ALL ON FUNCTION private.log_attachment_activity() FROM PUBLIC, authenticated;
--> statement-breakpoint
REVOKE ALL ON FUNCTION private.log_project_activity() FROM PUBLIC, authenticated;
--> statement-breakpoint

-- B3. Read-only for API callers.
GRANT SELECT ON public.activity_log TO authenticated;
--> statement-breakpoint
CREATE POLICY activity_select ON public.activity_log FOR SELECT TO authenticated
  USING (private.has_role(workspace_id, 'member'));
--> statement-breakpoint

-- B4. Backfill one "created" entry per existing project and task, with its
--     real date. (Inserted by the migration as the database owner.)
INSERT INTO public.activity_log (workspace_id, project_id, actor_id, action, label, created_at)
SELECT pr.workspace_id, pr.id, NULL, 'project_created', pr.name, pr.created_at
FROM public.projects pr;
--> statement-breakpoint
INSERT INTO public.activity_log (workspace_id, project_id, task_id, actor_id, action, label, details, created_at)
SELECT pr.workspace_id, t.project_id, t.id, t.reporter_id, 'task_created',
       pr.key || '-' || t.number || ' ' || t.title,
       jsonb_build_object('status', t.status, 'assignee', t.assignee_id, 'backfilled', true), t.created_at
FROM public.tasks t JOIN public.projects pr ON pr.id = t.project_id;
