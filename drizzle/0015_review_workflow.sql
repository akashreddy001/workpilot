-- Migration 0015: permission model v2, phase 2 (review workflow), part 2.
-- Hand-written. Proposal, risks and tests:
-- docs/proposals/0014-0015-review-workflow-proposal.sql. Rollback:
-- docs/proposals/0015-review-workflow-rollback.sql.
--
-- WHAT IT DOES
--   - task_reviews: one row per decision on a task (approved, rejected,
--     reopened), with the reviewer, the assignee at the time and a note
--     (required when rejecting). Append-only.
--   - A review is the ONLY way to complete a task, to send submitted work
--     back, or to reopen a completed task. Inserting the review row moves
--     the task (approved -> Done, rejected/reopened -> In progress).
--   - Only owners and admins review; never a task assigned to themselves;
--     approve/reject only from In review and only with an assignee; reopen
--     only from Done.
--   - Tasks can't be created already Done or Cancelled.
--   - History entries and notifications for every decision; reviewers are
--     notified when work is submitted.
-- Uses 0014's enum values only inside function bodies (evaluated when they
-- run), so 0014 and 0015 can also be applied together in one transaction.

-- 1. The table.
CREATE TABLE public.task_reviews (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  task_id uuid NOT NULL REFERENCES public.tasks(id) ON DELETE CASCADE,
  workspace_id uuid NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  decision text NOT NULL,
  note text,
  reviewer_id uuid REFERENCES public.users(id) ON DELETE SET NULL,
  assignee_id uuid REFERENCES public.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT task_reviews_decision CHECK (decision IN ('approved', 'rejected', 'reopened')),
  CONSTRAINT task_reviews_note_length CHECK (note IS NULL OR char_length(note) BETWEEN 1 AND 2000),
  CONSTRAINT task_reviews_rejection_feedback CHECK (decision <> 'rejected' OR char_length(btrim(coalesce(note, ''))) >= 3)
);
--> statement-breakpoint
CREATE INDEX task_reviews_task_idx ON public.task_reviews (task_id, created_at DESC);
--> statement-breakpoint
CREATE INDEX task_reviews_workspace_idx ON public.task_reviews (workspace_id);
--> statement-breakpoint
CREATE INDEX task_reviews_reviewer_idx ON public.task_reviews (reviewer_id);
--> statement-breakpoint
CREATE INDEX task_reviews_assignee_idx ON public.task_reviews (assignee_id);
--> statement-breakpoint
ALTER TABLE public.task_reviews ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint

-- 2. Access. Read: like the task. Write: only task, decision and note may be
--    sent; the database fills in everything else. No update or delete.
GRANT SELECT ON public.task_reviews TO authenticated;
--> statement-breakpoint
GRANT INSERT (task_id, decision, note) ON public.task_reviews TO authenticated;
--> statement-breakpoint
CREATE POLICY task_reviews_select ON public.task_reviews FOR SELECT TO authenticated
  USING (task_id IN (SELECT private.my_task_ids('member')));
--> statement-breakpoint
CREATE POLICY task_reviews_insert ON public.task_reviews FOR INSERT TO authenticated
  WITH CHECK ((task_id IN (SELECT private.my_task_ids('admin'))) AND reviewer_id = (SELECT auth.uid()));
--> statement-breakpoint

-- 3. Before insert: fill in who/what/when from the database, lock the task so
--    two reviewers can't decide at once, and check the rules.
CREATE FUNCTION private.prepare_task_review()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  uid uuid := (SELECT auth.uid());
  ws uuid;
  t record;
BEGIN
  SELECT p.workspace_id INTO ws
  FROM public.tasks tk JOIN public.projects p ON p.id = tk.project_id
  WHERE tk.id = NEW.task_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Task not found' USING ERRCODE = 'foreign_key_violation';
  END IF;
  IF uid IS NULL OR NOT private.has_role(ws, 'admin') THEN
    RAISE EXCEPTION 'Only owners and admins can review tasks' USING ERRCODE = 'insufficient_privilege';
  END IF;
  -- Lock the task: a second reviewer waits, then sees the new status.
  SELECT tk.status, tk.assignee_id INTO t FROM public.tasks tk WHERE tk.id = NEW.task_id FOR UPDATE;
  NEW.workspace_id := ws;
  NEW.reviewer_id := uid;
  NEW.assignee_id := t.assignee_id;
  NEW.created_at := now();
  NEW.note := nullif(btrim(NEW.note), '');
  IF NEW.decision IN ('approved', 'rejected') THEN
    IF t.status IS DISTINCT FROM 'in_review' THEN
      RAISE EXCEPTION 'Only a task in review can be approved or sent back' USING ERRCODE = 'check_violation';
    END IF;
    IF t.assignee_id IS NULL THEN
      RAISE EXCEPTION 'Assign the task before reviewing it' USING ERRCODE = 'check_violation';
    END IF;
    IF t.assignee_id = uid THEN
      RAISE EXCEPTION 'You can''t review a task assigned to you. Another owner or admin must review it.'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
  ELSIF NEW.decision = 'reopened' THEN
    IF t.status IS DISTINCT FROM 'done' THEN
      RAISE EXCEPTION 'Only a completed task can be reopened' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION private.prepare_task_review() FROM PUBLIC, anon, authenticated;
--> statement-breakpoint
CREATE TRIGGER task_reviews_prepare BEFORE INSERT ON public.task_reviews
  FOR EACH ROW EXECUTE FUNCTION private.prepare_task_review();
--> statement-breakpoint

-- 4. After insert: move the task, as the reviewer (RLS and the task rules
--    apply; enforce_task_work_rules recognises this review).
CREATE FUNCTION private.apply_task_review()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  UPDATE public.tasks
  SET status = (CASE NEW.decision WHEN 'approved' THEN 'done' ELSE 'in_progress' END)::public.task_status,
      completed_at = CASE WHEN NEW.decision = 'approved' THEN now() END
  WHERE id = NEW.task_id;
  RETURN NULL;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION private.apply_task_review() FROM PUBLIC, anon, authenticated;
--> statement-breakpoint
CREATE TRIGGER task_reviews_apply AFTER INSERT ON public.task_reviews
  FOR EACH ROW EXECUTE FUNCTION private.apply_task_review();
--> statement-breakpoint

-- 5. Append-only (deletes only when the task itself is already gone: cascade).
CREATE FUNCTION private.task_reviews_are_append_only()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF TG_OP = 'DELETE' AND NOT EXISTS (SELECT 1 FROM public.tasks t WHERE t.id = OLD.task_id) THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'Reviews can''t be changed or deleted' USING ERRCODE = 'insufficient_privilege';
END;
$$;
--> statement-breakpoint
CREATE TRIGGER task_reviews_no_update_delete BEFORE UPDATE OR DELETE ON public.task_reviews
  FOR EACH ROW EXECUTE FUNCTION private.task_reviews_are_append_only();
--> statement-breakpoint

-- 6. Notifications can point at a review (for the feedback preview).
ALTER TABLE public.notifications ADD COLUMN review_id uuid REFERENCES public.task_reviews(id) ON DELETE CASCADE;
--> statement-breakpoint
CREATE INDEX notifications_review_idx ON public.notifications (review_id) WHERE review_id IS NOT NULL;
--> statement-breakpoint
ALTER TABLE public.notifications ADD CONSTRAINT notifications_review_types
  CHECK ((type::text IN ('task_approved', 'task_rejected', 'task_reopened')) = (review_id IS NOT NULL));
--> statement-breakpoint

-- 7. History and notification for each decision. SECURITY DEFINER for the
--    same reasons as 0007/0009's triggers (API callers can't insert either
--    table): a trigger function only sees NEW, writes rows describing this
--    decision, runs AFTER the insert passed RLS and every check.
CREATE FUNCTION private.record_task_review()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  t record;
BEGIN
  SELECT tk.project_id, tk.number, tk.title, p.key INTO t
  FROM public.tasks tk JOIN public.projects p ON p.id = tk.project_id WHERE tk.id = NEW.task_id;
  INSERT INTO public.activity_log (workspace_id, project_id, task_id, actor_id, action, label, details)
  VALUES (NEW.workspace_id, t.project_id, NEW.task_id, NEW.reviewer_id,
          ('task_' || NEW.decision)::public.activity_action,
          t.key || '-' || t.number || ' ' || t.title,
          jsonb_build_object('review', NEW.id));
  IF NEW.assignee_id IS NOT NULL AND NEW.assignee_id IS DISTINCT FROM NEW.reviewer_id
     AND private.is_active_member(NEW.workspace_id, NEW.assignee_id) THEN
    INSERT INTO public.notifications (workspace_id, recipient_id, actor_id, type, task_id, review_id)
    VALUES (NEW.workspace_id, NEW.assignee_id, NEW.reviewer_id,
            ('task_' || NEW.decision)::public.notification_type, NEW.task_id, NEW.id);
  END IF;
  RETURN NULL;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION private.record_task_review() FROM PUBLIC, anon, authenticated;
--> statement-breakpoint
CREATE TRIGGER task_reviews_record AFTER INSERT ON public.task_reviews
  FOR EACH ROW EXECUTE FUNCTION private.record_task_review();
--> statement-breakpoint

-- 8. Work submitted for review: notify the reviewers. The task's reporter if
--    they're an active owner or admin; otherwise every active owner and admin.
--    Never the person who submitted it, never the assignee.
CREATE FUNCTION private.notify_task_submitted()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  actor uuid := (SELECT auth.uid());
  ws uuid;
BEGIN
  IF NEW.status IS DISTINCT FROM 'in_review' OR OLD.status = 'in_review' THEN
    RETURN NULL;
  END IF;
  SELECT p.workspace_id INTO ws FROM public.projects p WHERE p.id = NEW.project_id;
  INSERT INTO public.notifications (workspace_id, recipient_id, actor_id, type, task_id)
  SELECT ws, m.user_id, actor, 'task_submitted'::public.notification_type, NEW.id
  FROM public.workspace_members m
  JOIN public.users u ON u.id = m.user_id
  WHERE m.workspace_id = ws AND m.status = 'active' AND u.suspended_at IS NULL
    AND m.role IN ('owner', 'admin')
    AND m.user_id IS DISTINCT FROM actor
    AND m.user_id IS DISTINCT FROM NEW.assignee_id
    AND (
      m.user_id = NEW.reporter_id
      OR NOT EXISTS (
        SELECT 1 FROM public.workspace_members r JOIN public.users ru ON ru.id = r.user_id
        WHERE r.workspace_id = ws AND r.user_id = NEW.reporter_id AND r.status = 'active'
          AND ru.suspended_at IS NULL AND r.role IN ('owner', 'admin')
          AND r.user_id IS DISTINCT FROM actor AND r.user_id IS DISTINCT FROM NEW.assignee_id)
    );
  RETURN NULL;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION private.notify_task_submitted() FROM PUBLIC, anon, authenticated;
--> statement-breakpoint
CREATE TRIGGER tasks_notify_submitted AFTER UPDATE OF status ON public.tasks
  FOR EACH ROW EXECUTE FUNCTION private.notify_task_submitted();
--> statement-breakpoint

-- 9. The work rules (replaces 0013's version). Owners and admins: completing,
--    sending submitted work back and reopening happen only through a review
--    recorded in the same transaction by the same person; nobody completes a
--    task assigned to themselves. Everyone else: unchanged (the assignee
--    moves along the work steps; nothing else).
CREATE OR REPLACE FUNCTION private.enforce_task_work_rules()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  uid uuid := (SELECT auth.uid());
BEGIN
  IF uid IS NULL THEN
    RETURN NEW;
  END IF;
  IF private.has_project_role(OLD.project_id, 'admin') THEN
    IF NEW.status IS DISTINCT FROM OLD.status THEN
      IF NEW.status = 'done' THEN
        IF NEW.assignee_id = uid THEN
          RAISE EXCEPTION 'You can''t approve a task assigned to you. Another owner or admin must complete it.'
            USING ERRCODE = 'insufficient_privilege';
        END IF;
        IF NOT EXISTS (SELECT 1 FROM public.task_reviews r WHERE r.task_id = NEW.id AND r.decision = 'approved'
                       AND r.reviewer_id = uid AND r.created_at = now()) THEN
          RAISE EXCEPTION 'A task is completed by approving it from review'
            USING ERRCODE = 'insufficient_privilege';
        END IF;
      ELSIF OLD.status = 'done' THEN
        IF NOT EXISTS (SELECT 1 FROM public.task_reviews r WHERE r.task_id = NEW.id AND r.decision = 'reopened'
                       AND r.reviewer_id = uid AND r.created_at = now()) THEN
          RAISE EXCEPTION 'Use Reopen to reopen a completed task'
            USING ERRCODE = 'insufficient_privilege';
        END IF;
      ELSIF OLD.status = 'in_review' AND NEW.status IN ('in_progress', 'todo')
            AND OLD.assignee_id IS DISTINCT FROM uid THEN
        IF NOT EXISTS (SELECT 1 FROM public.task_reviews r WHERE r.task_id = NEW.id AND r.decision = 'rejected'
                       AND r.reviewer_id = uid AND r.created_at = now()) THEN
          RAISE EXCEPTION 'Send submitted work back with feedback (Request changes)'
            USING ERRCODE = 'insufficient_privilege';
        END IF;
      END IF;
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.title IS DISTINCT FROM OLD.title
     OR NEW.description IS DISTINCT FROM OLD.description
     OR NEW.priority IS DISTINCT FROM OLD.priority
     OR NEW.due_date IS DISTINCT FROM OLD.due_date
     OR NEW.assignee_id IS DISTINCT FROM OLD.assignee_id
     OR NEW.reporter_id IS DISTINCT FROM OLD.reporter_id
     OR NEW.project_id IS DISTINCT FROM OLD.project_id
     OR NEW.position IS DISTINCT FROM OLD.position
     OR NEW.completed_at IS DISTINCT FROM OLD.completed_at
  THEN
    RAISE EXCEPTION 'Only owners and admins can change a task''s details'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NEW.status IS DISTINCT FROM OLD.status AND NOT (
       (OLD.status = 'todo' AND NEW.status = 'in_progress')
    OR (OLD.status = 'in_progress' AND NEW.status IN ('in_review', 'todo'))
    OR (OLD.status = 'in_review' AND NEW.status = 'in_progress'))
  THEN
    RAISE EXCEPTION 'Only owners and admins can make that status change'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint

-- 10. New tasks start open: nobody creates a task already Done or Cancelled
--     (that would skip the review).
CREATE FUNCTION private.enforce_task_insert_status()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF (SELECT auth.uid()) IS NOT NULL
     AND (NEW.status NOT IN ('todo', 'in_progress', 'in_review') OR NEW.completed_at IS NOT NULL) THEN
    RAISE EXCEPTION 'New tasks start open; they are completed by review'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION private.enforce_task_insert_status() FROM PUBLIC, anon, authenticated;
--> statement-breakpoint
CREATE TRIGGER tasks_enforce_insert_status BEFORE INSERT ON public.tasks
  FOR EACH ROW EXECUTE FUNCTION private.enforce_task_insert_status();
