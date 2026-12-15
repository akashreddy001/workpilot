-- Migration 0024: review workflow, managers as reviewers and the submission lock.
-- Hand-written. Summary and risks:
-- docs/proposals/0024-department-reviewers-proposal.md. Rollback:
-- docs/proposals/0024-department-reviewers-rollback.sql.
--
-- WHAT CHANGES
--   - Managers approve or send back submitted work in projects of THEIR OWN
--     department. Access granted to another department's project
--     (project_access) stays view-only. Never a task assigned to them, nor
--     one they submitted themselves.
--   - Submitted work is locked for everyone but owners and admins: the
--     assignee can't withdraw it, tick its checklist, or add or delete files
--     until a reviewer sends it back.
--   - Requesting changes can return the task to In progress (default) or
--     To do (task_reviews.return_to).
--   - The department's managers are told when work is submitted, as well as
--     the people told today.
-- UNCHANGED: everything owners and admins can do (including withdrawing
--   their own submission and reopening), who sees what, existing rows.

-- 1. Where the task goes back to. NULL (all existing rows) = In progress.
ALTER TABLE public.task_reviews ADD COLUMN return_to text;
--> statement-breakpoint
ALTER TABLE public.task_reviews ADD CONSTRAINT task_reviews_return_to
  CHECK (return_to IS NULL OR (decision = 'rejected' AND return_to IN ('in_progress', 'todo')));
--> statement-breakpoint
GRANT INSERT (return_to) ON public.task_reviews TO authenticated;
--> statement-breakpoint

-- 2. Who reviews. SECURITY DEFINER like 0018's helpers: reads memberships,
--    departments and the task's history, returns only yes/no.
--    Is this person an active manager of the task's project's department, and
--    not the one who submitted it? Deliberately ignores project_access.
--    Answers for ANY person: only other functions and the server use it.
CREATE FUNCTION private.is_department_reviewer(t uuid, u uuid)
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
--> statement-breakpoint
-- The same question about the caller.
CREATE FUNCTION private.reviews_task_department(t uuid)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT private.is_department_reviewer(t, (SELECT auth.uid()))
$$;
--> statement-breakpoint
-- Submitted work waiting for the caller's decision (the review queue).
CREATE FUNCTION private.my_reviewable_task_ids()
RETURNS SETOF uuid
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT t.id
  FROM public.tasks t
  JOIN public.projects p ON p.id = t.project_id
  JOIN public.workspace_members m ON m.workspace_id = p.workspace_id AND m.user_id = (SELECT auth.uid())
  WHERE t.status = 'in_review'
    AND t.assignee_id IS NOT NULL
    AND t.assignee_id <> m.user_id
    AND p.workspace_id IN (SELECT private.my_workspace_ids('manager'))
    AND (m.role IN ('owner', 'admin')
         OR (p.department_id = m.department_id AND private.is_department_reviewer(t.id, m.user_id)))
$$;
--> statement-breakpoint
-- Is this task waiting for review? (The submission lock.)
CREATE FUNCTION private.task_is_submitted(t uuid)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT coalesce((SELECT tk.status = 'in_review' FROM public.tasks tk WHERE tk.id = t), false)
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION private.is_department_reviewer(uuid, uuid), private.reviews_task_department(uuid),
  private.my_reviewable_task_ids(), private.task_is_submitted(uuid) FROM PUBLIC, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION private.reviews_task_department(uuid), private.my_reviewable_task_ids(),
  private.task_is_submitted(uuid) TO authenticated;
--> statement-breakpoint

-- 3. Saving a review: owners and admins as before; the department's managers
--    for approvals and requested changes (the trigger below refuses reopening).
ALTER POLICY task_reviews_insert ON public.task_reviews
  WITH CHECK (reviewer_id = (SELECT auth.uid())
              AND ((task_id IN (SELECT private.my_task_ids('admin')))
                   OR private.reviews_task_department(task_id)));
--> statement-breakpoint

-- 4. Before insert. Now SECURITY DEFINER: locking the row (FOR UPDATE) needs
--    the right to update it, which managers don't have and don't get. A task
--    the caller can't see is still "not found". Authority is checked after
--    the lock, so a change made while waiting counts.
CREATE OR REPLACE FUNCTION private.prepare_task_review()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  uid uuid := (SELECT auth.uid());
  ws uuid;
  t record;
  is_admin boolean;
BEGIN
  SELECT p.workspace_id INTO ws
  FROM public.tasks tk JOIN public.projects p ON p.id = tk.project_id
  WHERE tk.id = NEW.task_id;
  IF NOT FOUND OR (uid IS NOT NULL AND NOT private.can_see_task(NEW.task_id, uid)) THEN
    RAISE EXCEPTION 'Task not found' USING ERRCODE = 'foreign_key_violation';
  END IF;
  -- Lock the task: a second reviewer waits, then sees the new status.
  SELECT tk.status, tk.assignee_id INTO t FROM public.tasks tk WHERE tk.id = NEW.task_id FOR UPDATE;
  is_admin := uid IS NOT NULL AND private.has_role(ws, 'admin');
  IF NEW.decision IN ('approved', 'rejected') AND uid IS NOT NULL AND t.assignee_id = uid
     AND private.has_role(ws, 'manager') THEN
    RAISE EXCEPTION 'You can''t review a task assigned to you. Another reviewer must review it.'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NEW.decision = 'reopened' AND NOT is_admin THEN
    RAISE EXCEPTION 'Only owners and admins can reopen a completed task' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF uid IS NULL OR NOT (is_admin OR private.is_department_reviewer(NEW.task_id, uid)) THEN
    RAISE EXCEPTION 'Only owners, admins and the department''s managers can review tasks' USING ERRCODE = 'insufficient_privilege';
  END IF;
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
  ELSIF NEW.decision = 'reopened' THEN
    IF t.status IS DISTINCT FROM 'done' THEN
      RAISE EXCEPTION 'Only a completed task can be reopened' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint

-- 5. After insert: move the task. SECURITY DEFINER for the same reason; it
--    only ever makes the one move the saved review describes, and
--    enforce_task_work_rules still checks it against that review.
CREATE OR REPLACE FUNCTION private.apply_task_review()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  UPDATE public.tasks
  SET status = (CASE NEW.decision WHEN 'approved' THEN 'done'
                                  WHEN 'rejected' THEN coalesce(NEW.return_to, 'in_progress')
                                  ELSE 'in_progress' END)::public.task_status,
      completed_at = CASE WHEN NEW.decision = 'approved' THEN now() END
  WHERE id = NEW.task_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Task not found' USING ERRCODE = 'foreign_key_violation';
  END IF;
  RETURN NULL;
END;
$$;
--> statement-breakpoint

-- 6. Append-only: return_to is part of the decision too (otherwise as 0016).
CREATE OR REPLACE FUNCTION private.task_reviews_are_append_only()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    -- Cascade from deleting the task or its workspace (that row is already gone).
    IF NOT EXISTS (SELECT 1 FROM public.tasks t WHERE t.id = OLD.task_id)
       OR NOT EXISTS (SELECT 1 FROM public.workspaces w WHERE w.id = OLD.workspace_id) THEN
      RETURN OLD;
    END IF;
  ELSIF NEW.id = OLD.id AND NEW.task_id = OLD.task_id AND NEW.workspace_id = OLD.workspace_id
        AND NEW.decision = OLD.decision AND NEW.note IS NOT DISTINCT FROM OLD.note
        AND NEW.return_to IS NOT DISTINCT FROM OLD.return_to
        AND NEW.created_at = OLD.created_at
        AND (NEW.reviewer_id IS NOT DISTINCT FROM OLD.reviewer_id
             OR (NEW.reviewer_id IS NULL AND NOT EXISTS (SELECT 1 FROM public.users u WHERE u.id = OLD.reviewer_id)))
        AND (NEW.assignee_id IS NOT DISTINCT FROM OLD.assignee_id
             OR (NEW.assignee_id IS NULL AND NOT EXISTS (SELECT 1 FROM public.users u WHERE u.id = OLD.assignee_id))) THEN
    -- A deleted person's id cleared by ON DELETE SET NULL; the decision stays.
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'Reviews can''t be changed or deleted' USING ERRCODE = 'insufficient_privilege';
END;
$$;
--> statement-breakpoint

-- 7. The work rules (replaces 0015's version). Owners and admins: unchanged.
--    Everyone else: the one move recorded by their own review in this same
--    transaction (a department's manager), or the assignee's work steps,
--    which no longer include taking submitted work back.
CREATE OR REPLACE FUNCTION private.enforce_task_work_rules()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  uid uuid := (SELECT auth.uid());
  reviewed boolean := false;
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
  IF OLD.status = 'in_review' AND NEW.status IN ('done', 'in_progress', 'todo') THEN
    reviewed := EXISTS (
      SELECT 1 FROM public.task_reviews r
      WHERE r.task_id = NEW.id AND r.reviewer_id = uid AND r.created_at = now()
        AND ((r.decision = 'approved' AND NEW.status = 'done')
             OR (r.decision = 'rejected' AND NEW.status::text = coalesce(r.return_to, 'in_progress'))));
  END IF;
  IF NEW.title IS DISTINCT FROM OLD.title
     OR NEW.description IS DISTINCT FROM OLD.description
     OR NEW.priority IS DISTINCT FROM OLD.priority
     OR NEW.due_date IS DISTINCT FROM OLD.due_date
     OR NEW.assignee_id IS DISTINCT FROM OLD.assignee_id
     OR NEW.reporter_id IS DISTINCT FROM OLD.reporter_id
     OR NEW.project_id IS DISTINCT FROM OLD.project_id
     OR NEW.position IS DISTINCT FROM OLD.position
     OR (NEW.completed_at IS DISTINCT FROM OLD.completed_at AND NOT reviewed)
  THEN
    RAISE EXCEPTION 'Only owners and admins can change a task''s details'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NEW.status IS DISTINCT FROM OLD.status AND NOT reviewed THEN
    IF OLD.status = 'in_review' THEN
      RAISE EXCEPTION 'Submitted work is locked until a reviewer responds'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF NOT ((OLD.status = 'todo' AND NEW.status = 'in_progress')
            OR (OLD.status = 'in_progress' AND NEW.status IN ('in_review', 'todo')))
    THEN
      RAISE EXCEPTION 'Only owners and admins can make that status change'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint

-- 8. The submission lock on checklists and files: owners and admins as
--    before; the assignee (and any uploader) not while it's In review.
ALTER POLICY checklist_update ON public.task_checklist_items
  USING ((private.can_edit_task(task_id) OR (private.is_task_assignee(task_id) AND NOT private.task_is_submitted(task_id)))
         AND NOT private.task_is_locked(task_id))
  WITH CHECK ((private.can_edit_task(task_id) OR (private.is_task_assignee(task_id) AND NOT private.task_is_submitted(task_id)))
         AND NOT private.task_is_locked(task_id));
--> statement-breakpoint
ALTER POLICY attachments_insert ON public.task_attachments
  WITH CHECK ((task_id IN (SELECT private.my_visible_task_ids())) AND uploaded_by = (SELECT auth.uid())
              AND ((task_id IN (SELECT private.my_task_ids('admin')))
                   OR (private.is_task_assignee(task_id) AND NOT private.task_is_submitted(task_id)))
              AND NOT private.task_is_locked(task_id));
--> statement-breakpoint
ALTER POLICY attachments_delete ON public.task_attachments
  USING (NOT private.task_is_locked(task_id)
         AND ((uploaded_by = (SELECT auth.uid()) AND (task_id IN (SELECT private.my_visible_task_ids()))
               AND NOT private.task_is_submitted(task_id))
              OR (workspace_id IN (SELECT private.my_workspace_ids('admin')))));
--> statement-breakpoint
ALTER POLICY task_attachments_delete ON storage.objects
  USING (bucket_id = 'task-attachments'
         AND NOT private.task_is_locked(private.try_uuid((storage.foldername(name))[2]))
         AND ((NOT private.task_is_submitted(private.try_uuid((storage.foldername(name))[2]))
               AND EXISTS (SELECT 1 FROM public.task_attachments a
                           WHERE a.object_path = objects.name AND a.uploaded_by = (SELECT auth.uid())))
              OR private.has_role(private.try_uuid((storage.foldername(name))[1]), 'admin')));
--> statement-breakpoint
-- An upload started before submitting can't be finished afterwards (the rest
-- is 0008's function unchanged). The unfinished file is never shown and is
-- removed by the usual sweep.
CREATE OR REPLACE FUNCTION private.finish_attachment(attachment uuid)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  a public.task_attachments%ROWTYPE;
  real_size bigint;
  real_type text;
BEGIN
  SELECT * INTO a FROM public.task_attachments
  WHERE id = attachment AND uploaded_by = (SELECT auth.uid()) AND uploaded_at IS NULL
  FOR UPDATE;
  IF NOT FOUND OR NOT private.has_role(a.workspace_id, 'member') THEN
    RETURN false;
  END IF;
  IF NOT private.has_role(a.workspace_id, 'admin')
     AND (private.task_is_submitted(a.task_id) OR private.task_is_locked(a.task_id)) THEN
    RETURN false;
  END IF;
  SELECT (o.metadata->>'size')::bigint, lower(split_part(o.metadata->>'mimetype', ';', 1))
    INTO real_size, real_type
  FROM storage.objects o
  WHERE o.bucket_id = 'task-attachments' AND o.name = a.object_path;
  IF real_size IS NULL OR real_size < 1 OR real_size > 10485760 OR real_type IS DISTINCT FROM a.content_type THEN
    RETURN false;
  END IF;
  UPDATE public.task_attachments SET uploaded_at = now(), size_bytes = real_size WHERE id = a.id;
  RETURN true;
END;
$$;
--> statement-breakpoint

-- 9. Work submitted: also tell the department's managers. Owners and admins
--    are told exactly as before (the reporter if they're one, otherwise all).
CREATE OR REPLACE FUNCTION private.notify_task_submitted()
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
    AND m.user_id IS DISTINCT FROM actor
    AND m.user_id IS DISTINCT FROM NEW.assignee_id
    AND (
      (m.role IN ('owner', 'admin') AND (
        m.user_id = NEW.reporter_id
        OR NOT EXISTS (
          SELECT 1 FROM public.workspace_members r JOIN public.users ru ON ru.id = r.user_id
          WHERE r.workspace_id = ws AND r.user_id = NEW.reporter_id AND r.status = 'active'
            AND ru.suspended_at IS NULL AND r.role IN ('owner', 'admin')
            AND r.user_id IS DISTINCT FROM actor AND r.user_id IS DISTINCT FROM NEW.assignee_id)))
      OR (m.role = 'manager' AND NEW.assignee_id IS NOT NULL AND private.is_department_reviewer(NEW.id, m.user_id))
    );
  RETURN NULL;
END;
$$;
