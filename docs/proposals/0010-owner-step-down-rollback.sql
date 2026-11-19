-- Rollback for migration 0010 (owner step-down). Run as `postgres` in one
-- transaction. Restores keep_an_owner exactly as migration 0003 created it
-- (without the lock) and removes the step-down function. No data changes:
-- anyone who stepped down stays an admin.
-- Afterwards, remove 0010's row from drizzle.__drizzle_migrations (the newest
-- row) so `drizzle-kit migrate` would apply it again if wanted.

BEGIN;

DROP FUNCTION IF EXISTS private.step_down_as_owner(uuid);

CREATE OR REPLACE FUNCTION private.keep_an_owner()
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

COMMIT;
