-- Fix found by scripts/db/test-rls.mjs after 0003: employees couldn't take an
-- unassigned task for themselves (approved rule; allowed by canAssignTask()).
-- 0003's USING clause hid unassigned tasks from employees' updates entirely.
--
-- New rule for employees (managers+ unchanged):
--   USING:      the task is theirs (assignee or reporter) OR unassigned
--   WITH CHECK: afterwards the task is theirs (assignee or reporter)
-- So an employee can claim an unassigned task, but can't edit one without
-- claiming it. WITH CHECK is stricter than 0003's (which only required
-- membership). Reassignment is still guarded by the tasks_enforce_assignment
-- trigger. Policy swap is atomic inside Drizzle's migration transaction.
DROP POLICY tasks_update ON public.tasks;--> statement-breakpoint
CREATE POLICY tasks_update ON public.tasks FOR UPDATE TO authenticated
  USING (
    private.has_project_role(project_id, 'manager')
    OR (private.has_project_role(project_id, 'member')
        AND (assignee_id = (SELECT auth.uid())
             OR reporter_id = (SELECT auth.uid())
             OR assignee_id IS NULL)))
  WITH CHECK (
    private.has_project_role(project_id, 'manager')
    OR (private.has_project_role(project_id, 'member')
        AND (assignee_id = (SELECT auth.uid())
             OR reporter_id = (SELECT auth.uid()))));
