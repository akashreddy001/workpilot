# Migration 0024: managers as reviewers, submission lock

SQL: `drizzle/0024_department_reviewers.sql`. Rollback:
`0024-department-reviewers-rollback.sql`. Not applied to any shared database yet.

## What changes

1. `task_reviews.return_to` (nullable text: `in_progress` or `todo`, rejections only). Existing rows stay null, read as In progress.
2. Helpers: `is_department_reviewer` (server and triggers only), `reviews_task_department`, `my_reviewable_task_ids`, `task_is_submitted`.
3. Review insert policy: owners and admins, or a manager of the project's department. `project_access` grants don't count. Never the assignee, never the person who submitted it.
4. `prepare_task_review` and `apply_task_review` become SECURITY DEFINER, because managers can't lock or update other people's tasks. They make only the move the saved review describes, and `enforce_task_work_rules` checks it again. No general update right is granted.
5. The assignee can no longer withdraw submitted work, tick its checklist, or add, finish or delete files while it's In review.
6. Department managers are also notified of submissions.

Owners and admins: no change. No existing row is rewritten.

## Risks

- `return_to` must exist before the new app version runs: apply first, then deploy. The previous app version works with 0024, but still shows "Withdraw from review", which is refused.
- Projects without a department, and managers without one, have no manager review. Check before release.
- "Who submitted it" is read from `activity_log`.
- `prepare_task_review` runs with the owner's rights, so it checks visibility itself (`can_see_task`) before anything else.

## Tests

`npm run db:test-rls`, `node scripts/db/test-review-race.mjs`, `src/lib/tasks/review-workflow.integration.test.ts`, `e2e/main.spec.ts`.
