-- Migration 0016: permission model v2, phase 2 (review workflow), fix.
-- Hand-written. Proposal and risks:
-- docs/proposals/0016-review-cascades-proposal.sql. Rollback:
-- docs/proposals/0016-review-cascades-rollback.sql.
--
-- WHAT IT FIXES
--   0015 made task_reviews append-only, allowing a delete only when the
--   review's task was already gone. Two legitimate cascades were refused:
--     - deleting a workspace: its reviews are deleted through workspace_id
--       while the tasks still exist (so "Delete workspace" failed once any
--       task in it had been reviewed);
--     - deleting a person: reviewer_id / assignee_id are ON DELETE SET NULL,
--       which is an UPDATE of the review (so removing a user who reviewed,
--       or was reviewed, failed).
--   Now: a delete is allowed when the task OR the workspace is already gone
--   (a cascade); an update is allowed only when it does nothing except clear
--   reviewer_id and/or assignee_id of a person who no longer exists (the
--   SET NULL cascade). Everything else is still refused, for every caller,
--   including the server.
-- No schema, policy or grant changes; no data changes.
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
