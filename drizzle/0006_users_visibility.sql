-- Approved migration 0006 (see docs/proposals/0006-users-visibility-proposal.sql):
-- users_select uses private.has_role(); admins can see suspended members' profiles.
DROP POLICY users_select ON public.users;
--> statement-breakpoint
CREATE POLICY users_select ON public.users FOR SELECT TO authenticated
  USING (
    id = (SELECT auth.uid())
    OR EXISTS (
      SELECT 1 FROM public.workspace_members them
      WHERE them.user_id = users.id
        AND private.has_role(them.workspace_id, 'member')));
