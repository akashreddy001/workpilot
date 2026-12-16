-- Rollback for migration 0024 (managers as reviewers, submission lock).
-- Restores every function and policy exactly as before 0024 (copied from
-- 0008, 0015, 0016 and 0018), then removes what 0024 added. Deploy the
-- previous app version FIRST: the newer one uses return_to and the helpers.
-- Tasks keep their current status; past decisions by managers stay in the
-- history. Lost: only which column a sent-back task went to (return_to).
-- Run as the database owner, in one transaction, then remove 0024's row from
-- drizzle.__drizzle_migrations.
BEGIN;
ALTER POLICY task_reviews_insert ON public.task_reviews
  WITH CHECK ((task_id IN (SELECT private.my_task_ids('admin'))) AND reviewer_id = (SELECT auth.uid()));
ALTER POLICY checklist_update ON public.task_checklist_items
  USING ((private.can_edit_task(task_id) OR private.is_task_assignee(task_id)) AND NOT private.task_is_locked(task_id))
  WITH CHECK ((private.can_edit_task(task_id) OR private.is_task_assignee(task_id)) AND NOT private.task_is_locked(task_id));
ALTER POLICY attachments_insert ON public.task_attachments
  WITH CHECK ((task_id IN (SELECT private.my_visible_task_ids())) AND uploaded_by = (SELECT auth.uid())
              AND ((task_id IN (SELECT private.my_task_ids('admin'))) OR private.is_task_assignee(task_id))
              AND NOT private.task_is_locked(task_id));
ALTER POLICY attachments_delete ON public.task_attachments
  USING (NOT private.task_is_locked(task_id)
         AND ((uploaded_by = (SELECT auth.uid()) AND (task_id IN (SELECT private.my_visible_task_ids())))
              OR (workspace_id IN (SELECT private.my_workspace_ids('admin')))));
ALTER POLICY task_attachments_delete ON storage.objects
  USING (bucket_id = 'task-attachments'
         AND NOT private.task_is_locked(private.try_uuid((storage.foldername(name))[2]))
         AND ((EXISTS (SELECT 1 FROM public.task_attachments a
                       WHERE a.object_path = objects.name AND a.uploaded_by = (SELECT auth.uid())))
              OR private.has_role(private.try_uuid((storage.foldername(name))[1]), 'admin')));

CREATE OR REPLACE FUNCTION private.prepare_task_review()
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

CREATE OR REPLACE FUNCTION private.apply_task_review()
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

DROP FUNCTION private.my_reviewable_task_ids();
DROP FUNCTION private.reviews_task_department(uuid);
DROP FUNCTION private.is_department_reviewer(uuid, uuid);
DROP FUNCTION private.task_is_submitted(uuid);
ALTER TABLE public.task_reviews DROP CONSTRAINT task_reviews_return_to, DROP COLUMN return_to;
COMMIT;
