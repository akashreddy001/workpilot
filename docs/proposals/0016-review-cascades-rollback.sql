-- Rollback for migration 0016 (review cascades). Restores 0015's
-- private.task_reviews_are_append_only() exactly (deleting a workspace or a
-- person that has reviews is refused again). No data changes. Run in ONE
-- transaction, then remove 0016's row from drizzle.__drizzle_migrations.

CREATE OR REPLACE FUNCTION private.task_reviews_are_append_only()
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
