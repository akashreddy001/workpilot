-- ROLLBACK for migration 0006: restore the 0003 users_select policy.
-- (Re-introduces both issues fixed by 0006; see the proposal.)
BEGIN;
DROP POLICY IF EXISTS users_select ON public.users;
CREATE POLICY users_select ON public.users FOR SELECT TO authenticated
  USING (
    id = (SELECT auth.uid())
    OR EXISTS (
      SELECT 1 FROM public.workspace_members me
      JOIN public.workspace_members them ON them.workspace_id = me.workspace_id
      WHERE me.user_id = (SELECT auth.uid()) AND me.status = 'active'
        AND them.user_id = users.id AND them.status = 'active'));
COMMIT;
