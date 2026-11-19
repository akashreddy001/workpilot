CREATE TABLE "labels" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"name" text NOT NULL,
	"color" text DEFAULT 'gray' NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "labels_id_workspace_id_unique" UNIQUE("id","workspace_id"),
	CONSTRAINT "labels_name_length" CHECK (char_length("labels"."name") BETWEEN 1 AND 40),
	CONSTRAINT "labels_color" CHECK ("labels"."color" IN ('gray', 'red', 'orange', 'amber', 'green', 'teal', 'blue', 'indigo', 'purple', 'pink'))
);
--> statement-breakpoint
ALTER TABLE "labels" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "task_checklist_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"task_id" uuid NOT NULL,
	"workspace_id" uuid NOT NULL,
	"body" text NOT NULL,
	"position" integer DEFAULT 0 NOT NULL,
	"is_done" boolean DEFAULT false NOT NULL,
	"completed_at" timestamp with time zone,
	"completed_by" uuid,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "task_checklist_items_body_length" CHECK (char_length("task_checklist_items"."body") BETWEEN 1 AND 200),
	CONSTRAINT "task_checklist_items_done_consistent" CHECK ("task_checklist_items"."is_done" = ("task_checklist_items"."completed_at" IS NOT NULL))
);
--> statement-breakpoint
ALTER TABLE "task_checklist_items" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "task_labels" (
	"task_id" uuid NOT NULL,
	"label_id" uuid NOT NULL,
	"workspace_id" uuid NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "task_labels_task_id_label_id_pk" PRIMARY KEY("task_id","label_id")
);
--> statement-breakpoint
ALTER TABLE "task_labels" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "labels" ADD CONSTRAINT "labels_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "labels" ADD CONSTRAINT "labels_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_checklist_items" ADD CONSTRAINT "task_checklist_items_task_id_tasks_id_fk" FOREIGN KEY ("task_id") REFERENCES "public"."tasks"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_checklist_items" ADD CONSTRAINT "task_checklist_items_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_checklist_items" ADD CONSTRAINT "task_checklist_items_completed_by_users_id_fk" FOREIGN KEY ("completed_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_checklist_items" ADD CONSTRAINT "task_checklist_items_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_labels" ADD CONSTRAINT "task_labels_task_id_tasks_id_fk" FOREIGN KEY ("task_id") REFERENCES "public"."tasks"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_labels" ADD CONSTRAINT "task_labels_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_labels" ADD CONSTRAINT "task_labels_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_labels" ADD CONSTRAINT "task_labels_label_workspace_fk" FOREIGN KEY ("label_id","workspace_id") REFERENCES "public"."labels"("id","workspace_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "labels_workspace_name_idx" ON "labels" USING btree ("workspace_id",lower("name"));--> statement-breakpoint
CREATE INDEX "labels_created_by_idx" ON "labels" USING btree ("created_by");--> statement-breakpoint
CREATE INDEX "task_checklist_items_task_idx" ON "task_checklist_items" USING btree ("task_id","position");--> statement-breakpoint
CREATE INDEX "task_checklist_items_workspace_idx" ON "task_checklist_items" USING btree ("workspace_id");--> statement-breakpoint
CREATE INDEX "task_checklist_items_completed_by_idx" ON "task_checklist_items" USING btree ("completed_by");--> statement-breakpoint
CREATE INDEX "task_checklist_items_created_by_idx" ON "task_checklist_items" USING btree ("created_by");--> statement-breakpoint
CREATE INDEX "task_labels_label_idx" ON "task_labels" USING btree ("label_id","workspace_id");--> statement-breakpoint
CREATE INDEX "task_labels_workspace_idx" ON "task_labels" USING btree ("workspace_id");--> statement-breakpoint
CREATE INDEX "task_labels_created_by_idx" ON "task_labels" USING btree ("created_by");--> statement-breakpoint
CREATE INDEX "notifications_workspace_idx" ON "notifications" USING btree ("workspace_id");--> statement-breakpoint
CREATE INDEX "notifications_actor_idx" ON "notifications" USING btree ("actor_id");--> statement-breakpoint
CREATE INDEX "projects_owner_idx" ON "projects" USING btree ("owner_id");--> statement-breakpoint
CREATE INDEX "task_attachments_uploaded_by_idx" ON "task_attachments" USING btree ("uploaded_by");--> statement-breakpoint
CREATE INDEX "task_comments_author_idx" ON "task_comments" USING btree ("author_id");--> statement-breakpoint
CREATE INDEX "tasks_reporter_idx" ON "tasks" USING btree ("reporter_id");--> statement-breakpoint
CREATE INDEX "workspace_invites_invited_by_idx" ON "workspace_invites" USING btree ("invited_by");--> statement-breakpoint
CREATE INDEX "workspace_invites_accepted_by_idx" ON "workspace_invites" USING btree ("accepted_by");--> statement-breakpoint
CREATE INDEX "workspace_invites_department_idx" ON "workspace_invites" USING btree ("workspace_id","department_id");--> statement-breakpoint
CREATE INDEX "workspace_members_workspace_department_idx" ON "workspace_members" USING btree ("workspace_id","department_id");--> statement-breakpoint
-- ===========================================================================
-- Hand-written below (security): not tracked in the Drizzle snapshot.
-- Proposal and risks: docs/proposals/0011-checklists-labels-proposal.sql.
-- No existing table, policy or grant is changed (the indexes above only
-- speed up existing foreign keys).
-- ===========================================================================

-- 1. Who may change a task's checklist and labels: the same people who may
--    edit the task (managers+, or its assignee or reporter), WITHOUT the
--    "take an unassigned task" exception of tasks_update. Invoker rights: a
--    caller who can't see the task gets false.
CREATE FUNCTION private.can_edit_task(t uuid)
RETURNS boolean
LANGUAGE sql STABLE
SET search_path = ''
AS $$
  SELECT coalesce((
    SELECT private.has_project_role(tk.project_id, 'manager')
        OR (private.has_project_role(tk.project_id, 'member')
            AND (tk.assignee_id = (SELECT auth.uid()) OR tk.reporter_id = (SELECT auth.uid())))
    FROM public.tasks tk WHERE tk.id = t), false)
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION private.can_edit_task(uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION private.can_edit_task(uuid) TO authenticated;
--> statement-breakpoint

-- 2. Checklist items. On insert the database sets the workspace (from the
--    task), creator, position (appended at the end), not-done state and
--    timestamps, and caps a task at 50 items. A per-task lock serializes
--    concurrent inserts so neither the cap nor positions can be raced.
CREATE FUNCTION private.prepare_checklist_item()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  uid uuid := (SELECT auth.uid());
BEGIN
  SELECT p.workspace_id INTO NEW.workspace_id
  FROM public.tasks t JOIN public.projects p ON p.id = t.project_id
  WHERE t.id = NEW.task_id;
  IF NEW.workspace_id IS NULL THEN
    RAISE EXCEPTION 'Task not found' USING ERRCODE = 'foreign_key_violation';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('workpilot:checklist:' || NEW.task_id::text, 0));
  IF (SELECT count(*) FROM public.task_checklist_items c WHERE c.task_id = NEW.task_id) >= 50 THEN
    RAISE EXCEPTION 'A task can have at most 50 checklist items' USING ERRCODE = 'check_violation';
  END IF;
  NEW.position := coalesce((SELECT max(c.position) FROM public.task_checklist_items c WHERE c.task_id = NEW.task_id), 0) + 1;
  NEW.created_by := uid;
  NEW.is_done := false;
  NEW.completed_at := NULL;
  NEW.completed_by := NULL;
  NEW.created_at := now();
  NEW.updated_at := now();
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER task_checklist_items_prepare BEFORE INSERT ON public.task_checklist_items
  FOR EACH ROW EXECUTE FUNCTION private.prepare_checklist_item();
--> statement-breakpoint
-- On update: task, workspace and creator never change; completion details
-- follow is_done (who and when come from the database, not the caller).
CREATE FUNCTION private.checklist_item_changed()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  NEW.task_id := OLD.task_id;
  NEW.workspace_id := OLD.workspace_id;
  NEW.created_by := OLD.created_by;
  NEW.created_at := OLD.created_at;
  IF NEW.is_done IS DISTINCT FROM OLD.is_done THEN
    NEW.completed_at := CASE WHEN NEW.is_done THEN now() END;
    NEW.completed_by := CASE WHEN NEW.is_done THEN (SELECT auth.uid()) END;
  ELSE
    NEW.completed_at := OLD.completed_at;
    NEW.completed_by := OLD.completed_by;
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER task_checklist_items_changed BEFORE UPDATE ON public.task_checklist_items
  FOR EACH ROW EXECUTE FUNCTION private.checklist_item_changed();
--> statement-breakpoint

-- 3. Labels (one list per workspace). Creator and timestamps set by the
--    database; at most 100 per workspace (per-workspace lock); a label
--    never moves to another workspace.
CREATE FUNCTION private.prepare_label()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    PERFORM pg_advisory_xact_lock(hashtextextended('workpilot:labels:' || NEW.workspace_id::text, 0));
    IF (SELECT count(*) FROM public.labels l WHERE l.workspace_id = NEW.workspace_id) >= 100 THEN
      RAISE EXCEPTION 'A workspace can have at most 100 labels' USING ERRCODE = 'check_violation';
    END IF;
    NEW.created_by := (SELECT auth.uid());
    NEW.created_at := now();
  ELSE
    NEW.workspace_id := OLD.workspace_id;
    NEW.created_by := OLD.created_by;
    NEW.created_at := OLD.created_at;
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER labels_prepare BEFORE INSERT OR UPDATE ON public.labels
  FOR EACH ROW EXECUTE FUNCTION private.prepare_label();
--> statement-breakpoint

-- 4. Labels on tasks. Workspace from the task (so the composite FK to
--    labels(id, workspace_id) refuses a label from any other workspace),
--    creator and time from the database, at most 10 labels per task.
CREATE FUNCTION private.prepare_task_label()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  SELECT p.workspace_id INTO NEW.workspace_id
  FROM public.tasks t JOIN public.projects p ON p.id = t.project_id
  WHERE t.id = NEW.task_id;
  IF NEW.workspace_id IS NULL THEN
    RAISE EXCEPTION 'Task not found' USING ERRCODE = 'foreign_key_violation';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('workpilot:task-labels:' || NEW.task_id::text, 0));
  IF (SELECT count(*) FROM public.task_labels x WHERE x.task_id = NEW.task_id) >= 10 THEN
    RAISE EXCEPTION 'A task can have at most 10 labels' USING ERRCODE = 'check_violation';
  END IF;
  NEW.created_by := (SELECT auth.uid());
  NEW.created_at := now();
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER task_labels_prepare BEFORE INSERT ON public.task_labels
  FOR EACH ROW EXECUTE FUNCTION private.prepare_task_label();
--> statement-breakpoint
REVOKE ALL ON FUNCTION private.prepare_checklist_item() FROM PUBLIC, authenticated;
--> statement-breakpoint
REVOKE ALL ON FUNCTION private.checklist_item_changed() FROM PUBLIC, authenticated;
--> statement-breakpoint
REVOKE ALL ON FUNCTION private.prepare_label() FROM PUBLIC, authenticated;
--> statement-breakpoint
REVOKE ALL ON FUNCTION private.prepare_task_label() FROM PUBLIC, authenticated;
--> statement-breakpoint

-- 5. Grants: API callers may only send the columns listed; everything else
--    is set by the triggers above. anon gets nothing.
REVOKE ALL ON public.task_checklist_items, public.labels, public.task_labels FROM anon, authenticated;
--> statement-breakpoint
GRANT SELECT, DELETE ON public.task_checklist_items TO authenticated;
--> statement-breakpoint
GRANT INSERT (task_id, body) ON public.task_checklist_items TO authenticated;
--> statement-breakpoint
GRANT UPDATE (body, position, is_done) ON public.task_checklist_items TO authenticated;
--> statement-breakpoint
GRANT SELECT, DELETE ON public.labels TO authenticated;
--> statement-breakpoint
GRANT INSERT (workspace_id, name, color) ON public.labels TO authenticated;
--> statement-breakpoint
GRANT UPDATE (name, color) ON public.labels TO authenticated;
--> statement-breakpoint
GRANT SELECT, DELETE ON public.task_labels TO authenticated;
--> statement-breakpoint
GRANT INSERT (task_id, label_id) ON public.task_labels TO authenticated;
--> statement-breakpoint

-- 6. Policies. Everyone active in the workspace can see; changing follows
--    the task's edit rule; labels are managed by managers, admins and owners.
CREATE POLICY checklist_select ON public.task_checklist_items FOR SELECT TO authenticated
  USING (private.has_role(workspace_id, 'member'));
--> statement-breakpoint
CREATE POLICY checklist_insert ON public.task_checklist_items FOR INSERT TO authenticated
  WITH CHECK (private.can_edit_task(task_id));
--> statement-breakpoint
CREATE POLICY checklist_update ON public.task_checklist_items FOR UPDATE TO authenticated
  USING (private.can_edit_task(task_id))
  WITH CHECK (private.can_edit_task(task_id));
--> statement-breakpoint
CREATE POLICY checklist_delete ON public.task_checklist_items FOR DELETE TO authenticated
  USING (private.can_edit_task(task_id));
--> statement-breakpoint
CREATE POLICY labels_select ON public.labels FOR SELECT TO authenticated
  USING (private.has_role(workspace_id, 'member'));
--> statement-breakpoint
CREATE POLICY labels_insert ON public.labels FOR INSERT TO authenticated
  WITH CHECK (private.has_role(workspace_id, 'manager'));
--> statement-breakpoint
CREATE POLICY labels_update ON public.labels FOR UPDATE TO authenticated
  USING (private.has_role(workspace_id, 'manager'))
  WITH CHECK (private.has_role(workspace_id, 'manager'));
--> statement-breakpoint
CREATE POLICY labels_delete ON public.labels FOR DELETE TO authenticated
  USING (private.has_role(workspace_id, 'manager'));
--> statement-breakpoint
CREATE POLICY task_labels_select ON public.task_labels FOR SELECT TO authenticated
  USING (private.has_role(workspace_id, 'member'));
--> statement-breakpoint
CREATE POLICY task_labels_insert ON public.task_labels FOR INSERT TO authenticated
  WITH CHECK (private.can_edit_task(task_id));
--> statement-breakpoint
CREATE POLICY task_labels_delete ON public.task_labels FOR DELETE TO authenticated
  USING (private.can_edit_task(task_id));
