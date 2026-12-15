# WorkPilot roles and permissions

This is the single source of truth for who can do what. The app rules in
`src/lib/auth/permissions.ts`, the database policies in the `0003_authz_rls`
migration and the RLS test script (`npm run db:test-rls`) must all match it.

## Two kinds of role

| Kind | Roles | Where it lives | Who grants it |
|---|---|---|---|
| **Workspace role** | Owner, Admin, Manager, Employee | `workspace_members.role` (one per workspace) | Owners and admins of that workspace |
| **Platform role** | Super Admin | `platform_admins` table | Only the database owner, by running SQL |

A person can have both. A Super Admin who is also an employee in a workspace
is just an employee *inside* that workspace. Their platform powers only work
through the audited admin screens, never through normal workspace pages.

## Workspace roles

Ranked: **Owner > Admin > Manager > Employee**. In the database, Employee is
stored as `member`.

**Permission model v2 (migration 0013, 2026-11-21):** owners and admins
control every operational change; managers and employees carry out the work
assigned to them. Who can *see* what is unchanged until phase 3. Plan:
`docs/proposals/permission-model-v2-plan.md`.

| Action | Owner | Admin | Manager | Employee |
|---|:-:|:-:|:-:|:-:|
| See projects | all | all | their department's, and projects an owner/admin shared with them | only projects holding their tasks: name, key, status, dates (no description) |
| See tasks (and their comments, files, checklists, reviews, history) | all | all | every task of those projects, and their own | only tasks assigned to them |
| See unassigned tasks | ✓ | ✓ | in their projects | – |
| People directory and profiles | everyone | everyone | their department, and the owners/admins | – (only their own profile) |
| See names | everyone | everyone | their directory and people on tasks they see | owners/admins and people on their own tasks |
| See email addresses | ✓ | ✓ | – (only their own) | – (only their own) |
| Set a project's department; give a manager access to another department's project | ✓ | ✓ | – | – |
| Rename workspace / change its URL | ✓ | ✓ | – | – |
| Delete the workspace | ✓ | – | – | – |
| Invite managers and employees; change roles between Manager and Employee; suspend or remove them; departments and job titles | ✓ | ✓ | – | – |
| Invite, grant, change, suspend or remove **Admins** | ✓ | – | – | – |
| Grant, change or remove the Owner role | ✓ | – | – | – |
| Change **their own** membership (role, status, department, title) | – | – | – | – |
| Step down from owner to admin (0010) | only while another active owner remains | – | – | – |
| Leave the workspace | step down first | ✓ | ✓ | ✓ |
| Create, edit and delete projects | ✓ | ✓ | – | – |
| Create tasks | ✓ | ✓ | in projects of **their own department** (0025) | – |
| Edit a task's definition (title, description, priority, due date) | ✓ | ✓ | – | – |
| Assign or reassign tasks (no "take it yourself") | ✓ | ✓ | in projects of **their own department**, to its people, until the work is submitted (0025) | – |
| Delete tasks | ✓ | ✓ | – | – |
| Move a task along the work steps (To do → In progress → submit for review, or In progress back to To do) | any | any | tasks assigned to them | tasks assigned to them |
| **Approve** submitted work (In review → Done), with an optional note | any **except tasks assigned to themselves** | any **except tasks assigned to themselves** | projects of **their own department**, never a task assigned to or submitted by themselves | – |
| Change the status of **submitted** work without a review (withdraw, cancel) | cancel any; withdraw their own | cancel any; withdraw their own | – (locked) | – (locked) |
| **Request changes** (In review → In progress, or To do if chosen), feedback required | any **except tasks assigned to themselves** | any **except tasks assigned to themselves** | as for approving | – |
| **Reopen** a completed task (Done → In progress), with an optional reason | ✓ | ✓ | – | – |
| Cancel a task, or restore a cancelled one | ✓ | ✓ | – | – |
| See a task's review history and feedback | ✓ | ✓ | ✓ | ✓ |
| Bulk edit tasks (status except Done, assignee, priority, due date), up to 100 at once. **No bulk approval** | ✓ | ✓ | – | – |
| Bulk delete tasks | ✓ | ✓ | – | – |
| Calendar of tasks by due date | ✓ | ✓ | ✓ | ✓ (the same tasks they see in the list) |
| Comment / edit own comments | ✓ | ✓ | ✓ | ✓ |
| Delete other people's comments | ✓ | ✓ | – | – |
| Shape a task's checklist (add, rename, reorder, delete items) | ✓ | ✓ | – | – |
| Tick checklist items | any | any | tasks assigned to them, not while in review | tasks assigned to them, not while in review |
| Put labels on tasks / take them off | ✓ | ✓ | – | – |
| Create, rename, recolour and delete workspace labels | ✓ | ✓ | – | – |
| Attach files (evidence) to a task | any | any | tasks assigned to them, not while in review | tasks assigned to them, not while in review |
| Delete a file | any | any | own uploads, not while in review | own uploads, not while in review |
| Workspace activity feed (`/activity`) | ✓ | ✓ | their department's | – (their own tasks' history: ✓) |
| Reports (`/reports`) | whole workspace | whole workspace | their department's | – |
| Change comments, files or checklists of an approved (Done) task | – (reopen first) | – (reopen first) | – | – |
| Comment on an approved (Done) task | ✓ | ✓ | ✓ (if they see it) | ✓ (their own) |
| CSV downloads (tasks, people, workload report) | ✓ | ✓ | – | – |

**Review workflow (migrations 0015, 0016, 0024, 0026):** a task is completed only by an
approval, one task at a time. Setting Done directly, leaving Done directly and
sending submitted work back without feedback are refused everywhere: the task
page, the board, bulk edit and the database (`private.enforce_task_work_rules`,
`public.task_reviews` and its triggers). **Nobody approves their own work:** a
task assigned to an owner, admin or manager is reviewed by someone else.
**Managers** review submitted work in projects of their own department only
(`private.is_department_reviewer`): access granted to another department's
project lets them see its tasks, not approve or reject them, and a project
without a department is reviewed by owners and admins. **A task assigned to an
owner or admin is reviewed by owners and admins only**, never by a manager,
even in their own department. **Submitted work is
locked** for its assignee (status, checklist, files; comments stay open) until
a reviewer sends it back.
Every submission, approval, request for changes and reopening is in the task's
history and notifies the people concerned (submissions: the task's reporter if
they're an owner or admin, otherwise every owner and admin, plus the
department's managers unless the assignee is an owner or admin; decisions: the
assignee). Reviews can't be edited or deleted; they're removed only with their
task or workspace.

**Visibility (migrations 0017–0019):** the database decides who sees what for
every request, through helper functions (`private.my_visible_task_ids` and
friends). Pages, reports, exports and direct queries all see the same rows.
Emails, suspension reasons and project descriptions aren't readable as columns
at all; `private.visible_email` and `private.project_description` return
them only to those allowed. Mentions and comment notifications reach only
people who can see the task. A project without a department is visible to
owners/admins, to granted managers and (their own tasks only) to assignees.

Always true:

- A workspace always has at least one active owner (enforced by a database
  trigger, even for the server).
- Suspended members, members of suspended workspaces and suspended users
  have no access at all.
- Nobody can move a project, task or membership into another workspace.

Every rule above is enforced twice: by the app (`src/lib/auth/permissions.ts`,
clear messages) and by the database (row-level security, triggers and column
grants), so a hand-crafted request gets the same answer. `npm run db:test-rls`
(309 cases) and the integration tests check both, including workspace
isolation (`src/lib/security/isolation.integration.test.ts`).

## Super Admin (platform operator)

The people who run WorkPilot. Not a customer-facing role.

| Can | Cannot |
|---|---|
| View any workspace (read-only), for support | Edit projects, tasks or comments in customers' workspaces |
| Recover ownership: make a member the owner when the owner is gone or locked out | Grant Super Admin to anyone (only SQL as the database owner can) |
| Suspend or unsuspend a workspace | Use the Supabase API to bypass RLS (there is no bypass) |
| Suspend or unsuspend a user account | Edit or delete audit log entries |

How it's enforced:

- Super Admin powers run only on the server, behind `requireSuperAdmin()`,
  which checks `platform_admins`.
- Every Super Admin action, including viewing a workspace, writes a row to
  `admin_audit_log` in the same transaction. The log is append-only: no
  update, delete or truncate, even by the server.
- `platform_admins` and `admin_audit_log` have no API grants and no policies:
  only the database owner can read or write them.

### Granting and removing Super Admin

Run in the Supabase SQL editor (as the project owner):

```sql
-- grant (the user must have signed up first)
insert into public.platform_admins (user_id, granted_by, note)
select id, 'your name via SQL editor', 'reason'
from public.users where email = 'person@example.com';

-- remove
delete from public.platform_admins
where user_id = (select id from public.users where email = 'person@example.com');
```
