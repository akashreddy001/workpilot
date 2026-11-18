-- =============================================================================
-- APPROVED AND APPLIED as drizzle/0006_users_visibility.sql (kept for review history).
-- Migration 0006: fix users_select visibility.
--
-- Found by src/lib/people/people.integration.test.ts (Phase 2, stage 3):
--
-- 1. Admins couldn't see SUSPENDED members' names/emails (the policy required
--    the other person to be active), so they couldn't find them to reactivate
--    them. Membership rows were visible, profiles weren't.
-- 2. (Hardening, not a live hole.) The old policy checked the VIEWER's
--    membership status directly instead of private.has_role(). Suspended
--    viewers (suspended membership, workspace or account) were still blocked,
--    but only INDIRECTLY: the policy's subquery reads workspace_members, whose
--    own RLS policy hides the rows via has_role(). Verified on the live
--    database before writing this. The new policy states the rule directly
--    with has_role(), like every other policy, instead of depending on a
--    nested policy staying unchanged.
--
-- New rule: you can see your own profile, and the profile of anyone who is a
-- member (any status) of a workspace where YOU have active access
-- (has_role(...,'member'): active membership, workspace and account not
-- suspended).
--
-- Single statement pair inside Drizzle's migration transaction.
-- Dry-run: npm run db:test-rls -- --dry-run docs/proposals/0006-users-visibility-proposal.sql
-- =============================================================================

DROP POLICY users_select ON public.users;
--> statement-breakpoint
CREATE POLICY users_select ON public.users FOR SELECT TO authenticated
  USING (
    id = (SELECT auth.uid())
    OR EXISTS (
      SELECT 1 FROM public.workspace_members them
      WHERE them.user_id = users.id
        AND private.has_role(them.workspace_id, 'member')));
