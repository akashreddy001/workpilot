-- Migration 0010: owners can step down to admin; owner changes are serialized.
-- Hand-written (not tracked in the Drizzle snapshot). Proposal and risks:
-- docs/proposals/0010-owner-step-down-proposal.sql. Rollback:
-- docs/proposals/0010-owner-step-down-rollback.sql.
--
-- No RLS policy is changed: `members_update` still forbids changing your own
-- membership row. The only new path is one narrow function.

-- 1. keep_an_owner: one owner change at a time per workspace.
--    Before, two owners stepping down (or being removed or suspended) at the
--    same moment could each see the other as "still an owner" and both
--    succeed, leaving no active owner. Now any change that takes away an
--    active owner first waits for a per-workspace transaction lock, then
--    checks against the committed result of the change before it.
--    (Each statement in this function reads a fresh snapshot, so the check
--    after the lock sees the other transaction's committed change.)
--    Lock order is always: the member row (taken by the UPDATE/DELETE), then
--    this lock, so concurrent changes queue instead of deadlocking.
CREATE OR REPLACE FUNCTION private.keep_an_owner()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF OLD.role = 'owner' AND OLD.status = 'active'
     AND (TG_OP = 'DELETE' OR NEW.role <> 'owner' OR NEW.status <> 'active')
  THEN
    PERFORM pg_advisory_xact_lock(hashtext('workpilot:owners'), hashtext(OLD.workspace_id::text));
    IF EXISTS (SELECT 1 FROM public.workspaces w WHERE w.id = OLD.workspace_id)
       AND EXISTS (SELECT 1 FROM public.users u WHERE u.id = OLD.user_id)
       AND NOT EXISTS (
         SELECT 1 FROM public.workspace_members m
         WHERE m.workspace_id = OLD.workspace_id AND m.user_id <> OLD.user_id
           AND m.role = 'owner' AND m.status = 'active')
    THEN
      RAISE EXCEPTION 'A workspace must keep at least one active owner'
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN COALESCE(NEW, OLD);
END;
$$;
--> statement-breakpoint
-- 2. Step down: the signed-in owner changes THEIR OWN role from owner to admin.
--    SECURITY DEFINER because members_update forbids self-updates; this is
--    the single, narrow exception. What it can do is fixed in the code:
--      - acts only on the caller's own row (auth.uid()), never another user's
--      - only owner -> admin; it can't promote anyone or touch other columns
--      - the caller must be an active owner here (my_role: active membership,
--        account and workspace not suspended)
--      - another active owner, whose account isn't suspended, must exist
--      - the keep_an_owner trigger above still runs on the UPDATE, with the
--        per-workspace lock, so simultaneous step-downs can't leave the
--        workspace without an active owner
--      - search_path = '', fully qualified names, no dynamic SQL
--      - EXECUTE for authenticated only; lives in `private` (not exposed)
CREATE FUNCTION private.step_down_as_owner(target_workspace uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  uid uuid := (SELECT auth.uid());
BEGIN
  IF uid IS NULL OR private.my_role(target_workspace) IS DISTINCT FROM 'owner' THEN
    RAISE EXCEPTION 'Only an active owner of this workspace can step down'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NOT EXISTS (
    SELECT 1
    FROM public.workspace_members m
    JOIN public.users u ON u.id = m.user_id
    WHERE m.workspace_id = target_workspace AND m.user_id <> uid
      AND m.role = 'owner' AND m.status = 'active' AND u.suspended_at IS NULL)
  THEN
    RAISE EXCEPTION 'Make another member an owner before stepping down'
      USING ERRCODE = 'check_violation';
  END IF;
  UPDATE public.workspace_members
     SET role = 'admin'
   WHERE workspace_id = target_workspace AND user_id = uid
     AND role = 'owner' AND status = 'active';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Only an active owner of this workspace can step down'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  -- The UPDATE's trigger now holds the per-workspace lock, so this re-check
  -- sees any owner change committed in the meantime (the first check above
  -- may have read stale data). Failing here rolls the UPDATE back.
  IF NOT EXISTS (
    SELECT 1
    FROM public.workspace_members m
    JOIN public.users u ON u.id = m.user_id
    WHERE m.workspace_id = target_workspace AND m.user_id <> uid
      AND m.role = 'owner' AND m.status = 'active' AND u.suspended_at IS NULL)
  THEN
    RAISE EXCEPTION 'Make another member an owner before stepping down'
      USING ERRCODE = 'check_violation';
  END IF;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION private.step_down_as_owner(uuid) FROM PUBLIC, anon;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION private.step_down_as_owner(uuid) TO authenticated;
