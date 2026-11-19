-- =============================================================================
-- APPROVED AND APPLIED as drizzle/0007_notifications.sql (kept for review history).
-- Migration 0007 (Phase 3, stage 2): in-app notifications.
--
-- What it adds
--   - notification_type enum and a notifications table, one row per recipient.
--   - Two triggers that create notifications automatically:
--       * a task is assigned to someone (on create or on reassignment)
--       * a comment is added to a task (to its assignee, its reporter, and
--         anyone @mentioned in the comment)
--   - "Due tomorrow" notifications are NOT a trigger (nothing changes in the
--     database when a date arrives). The server inserts them, once per task per
--     due date, when the recipient next opens WorkPilot. A unique index makes
--     that idempotent. No cron or extension is needed.
--
-- Who can do what (RLS + grants)
--   - Recipients can SELECT their own notifications, and only while they still
--     have active access to that workspace (private.has_role(..., 'member')).
--   - Recipients can UPDATE only read_at, only on their own rows.
--   - Nobody can INSERT or DELETE through the API. Rows come only from the two
--     triggers (SECURITY DEFINER, see below) and the server's privileged
--     connection (due-tomorrow).
--   - anon gets nothing.
--
-- Notifications store ids, not copies of task titles or comment text. The app
-- shows the title by joining tasks under the recipient's own RLS, so a
-- notification never reveals more than the recipient can already see, and it
-- stops showing details if access is lost. Deleting a task or comment deletes
-- its notifications (ON DELETE CASCADE).
--
-- @mentions are written into the comment body as <@user-uuid> (the comment box
-- inserts them from a member picker; the page renders them as names). The
-- trigger only notifies mentioned users who are ACTIVE members of the task's
-- workspace, so a mention can't be used to notify an outsider or confirm that
-- some user id exists. At most 20 distinct mentions per comment are honoured.
--
-- Everything runs in Drizzle's single migration transaction: any error leaves
-- the database unchanged.
-- Dry-run (rolled back):
--   npm run db:test-rls -- --dry-run docs/proposals/0007-notifications-proposal.sql
-- Rollback: docs/proposals/0007-notifications-rollback.sql
-- =============================================================================

-- ---------------------------------------------------------------------------
-- PART A: enum, table, indexes (what Drizzle will generate from schema.ts)
-- ---------------------------------------------------------------------------

CREATE TYPE "public"."notification_type" AS ENUM ('task_assigned', 'task_comment', 'mention', 'task_due_soon');
--> statement-breakpoint
CREATE TABLE "notifications" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "workspace_id" uuid NOT NULL,
  "recipient_id" uuid NOT NULL,
  "actor_id" uuid,
  "type" "notification_type" NOT NULL,
  "task_id" uuid NOT NULL,
  "comment_id" uuid,
  -- Only for task_due_soon: the due date this reminder is about (dedupe key,
  -- so moving the due date produces a fresh reminder).
  "due_date" date,
  "read_at" timestamp with time zone,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "notifications_comment_types" CHECK (
    ("type" IN ('task_comment', 'mention')) = ("comment_id" IS NOT NULL)),
  CONSTRAINT "notifications_due_date_type" CHECK (
    ("type" = 'task_due_soon') = ("due_date" IS NOT NULL))
);
--> statement-breakpoint
ALTER TABLE "notifications" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_workspace_id_workspaces_id_fk"
  FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade;
--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_recipient_id_users_id_fk"
  FOREIGN KEY ("recipient_id") REFERENCES "public"."users"("id") ON DELETE cascade;
--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_actor_id_users_id_fk"
  FOREIGN KEY ("actor_id") REFERENCES "public"."users"("id") ON DELETE set null;
--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_task_id_tasks_id_fk"
  FOREIGN KEY ("task_id") REFERENCES "public"."tasks"("id") ON DELETE cascade;
--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_comment_id_task_comments_id_fk"
  FOREIGN KEY ("comment_id") REFERENCES "public"."task_comments"("id") ON DELETE cascade;
--> statement-breakpoint
-- Bell list: newest first for one recipient.
CREATE INDEX "notifications_recipient_created_idx" ON "notifications" ("recipient_id", "created_at" DESC);
--> statement-breakpoint
-- Unread count.
CREATE INDEX "notifications_recipient_unread_idx" ON "notifications" ("recipient_id") WHERE "read_at" IS NULL;
--> statement-breakpoint
-- Cascades from tasks and comments.
CREATE INDEX "notifications_task_idx" ON "notifications" ("task_id");
--> statement-breakpoint
CREATE INDEX "notifications_comment_idx" ON "notifications" ("comment_id") WHERE "comment_id" IS NOT NULL;
--> statement-breakpoint
-- One due-tomorrow reminder per recipient, task and due date.
CREATE UNIQUE INDEX "notifications_due_soon_once_idx" ON "notifications" ("recipient_id", "task_id", "due_date")
  WHERE "type" = 'task_due_soon';
--> statement-breakpoint

-- ---------------------------------------------------------------------------
-- PART B: grants, RLS policies, triggers (hand-written)
-- ---------------------------------------------------------------------------

-- New tables get no API grants by default (0003 changed default privileges).
GRANT SELECT ON public.notifications TO authenticated;
--> statement-breakpoint
GRANT UPDATE (read_at) ON public.notifications TO authenticated;
--> statement-breakpoint
CREATE POLICY notifications_select ON public.notifications FOR SELECT TO authenticated
  USING (recipient_id = (SELECT auth.uid()) AND private.has_role(workspace_id, 'member'));
--> statement-breakpoint
CREATE POLICY notifications_update ON public.notifications FOR UPDATE TO authenticated
  USING (recipient_id = (SELECT auth.uid()) AND private.has_role(workspace_id, 'member'))
  WITH CHECK (recipient_id = (SELECT auth.uid()));
--> statement-breakpoint
-- No INSERT / DELETE policies and no INSERT / DELETE grants: denied for API callers.

-- B1. created_at is always the database's clock, whoever inserts.
CREATE TRIGGER notifications_set_created_at BEFORE INSERT ON public.notifications
  FOR EACH ROW EXECUTE FUNCTION private.set_created_at();
--> statement-breakpoint

-- B2. Task assigned. SECURITY DEFINER because API callers have no INSERT on
--     notifications; that is deliberate, so the only way to create one is to
--     really assign a task (which RLS and tasks_enforce_assignment already
--     police). Why it's safe:
--       - a trigger function can't be called directly; it only sees OLD/NEW
--       - it writes exactly one row whose recipient is NEW.assignee_id, which
--         tasks_check_people has already verified is an active member
--       - no self-notification (assigning yourself)
--       - search_path = '' and fully qualified names; no dynamic SQL
--     AFTER trigger, so it only runs once the task change has passed every
--     BEFORE check and RLS.
CREATE FUNCTION private.notify_task_assigned()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  actor uuid := (SELECT auth.uid());
  ws uuid;
BEGIN
  IF NEW.assignee_id IS NULL
     OR (TG_OP = 'UPDATE' AND NEW.assignee_id IS NOT DISTINCT FROM OLD.assignee_id)
     OR NEW.assignee_id = actor THEN
    RETURN NULL;
  END IF;
  SELECT p.workspace_id INTO ws FROM public.projects p WHERE p.id = NEW.project_id;
  IF private.is_active_member(ws, NEW.assignee_id) THEN
    INSERT INTO public.notifications (workspace_id, recipient_id, actor_id, type, task_id)
    VALUES (ws, NEW.assignee_id, actor, 'task_assigned', NEW.id);
  END IF;
  RETURN NULL;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER tasks_notify_assigned
  AFTER INSERT OR UPDATE OF assignee_id ON public.tasks
  FOR EACH ROW EXECUTE FUNCTION private.notify_task_assigned();
--> statement-breakpoint

-- B3. Comment added. Same SECURITY DEFINER reasoning as B2. Recipients:
--       - each active member mentioned as <@uuid> (type 'mention', max 20)
--       - the task's assignee and reporter (type 'task_comment'), unless
--         already notified as a mention
--     never the comment's author. Edits to a comment don't re-notify.
CREATE FUNCTION private.notify_task_comment()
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
  WHERE u IS DISTINCT FROM NEW.author_id AND private.is_active_member(ws, u);

  INSERT INTO public.notifications (workspace_id, recipient_id, actor_id, type, task_id, comment_id)
  SELECT ws, u, NEW.author_id, 'mention', NEW.task_id, NEW.id FROM unnest(mentioned) AS u;

  INSERT INTO public.notifications (workspace_id, recipient_id, actor_id, type, task_id, comment_id)
  SELECT DISTINCT ws, r, NEW.author_id, 'task_comment'::public.notification_type, NEW.task_id, NEW.id
  FROM unnest(ARRAY[t_assignee, t_reporter]) AS r
  WHERE r IS NOT NULL
    AND r IS DISTINCT FROM NEW.author_id
    AND NOT (r = ANY (mentioned))
    AND private.is_active_member(ws, r);

  RETURN NULL;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER task_comments_notify
  AFTER INSERT ON public.task_comments
  FOR EACH ROW EXECUTE FUNCTION private.notify_task_comment();
--> statement-breakpoint
REVOKE ALL ON FUNCTION private.notify_task_assigned() FROM PUBLIC, authenticated;
--> statement-breakpoint
REVOKE ALL ON FUNCTION private.notify_task_comment() FROM PUBLIC, authenticated;
