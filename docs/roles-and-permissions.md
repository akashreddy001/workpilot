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

| Action | Owner | Admin | Manager | Employee |
|---|:-:|:-:|:-:|:-:|
| See the workspace, its members, projects, tasks, comments | ✓ | ✓ | ✓ | ✓ |
| Rename workspace / change its URL | ✓ | ✓ | – | – |
| Delete the workspace | ✓ | – | – | – |
| Add members, change roles up to Admin, suspend or remove members | ✓ | ✓ | – | – |
| Grant, change or remove the Owner role | ✓ | – | – | – |
| Change **their own** role (role form) | – | – | – | – |
| Step down from owner to admin (0010) | only while another active owner remains | – | – | – |
| Leave the workspace | step down first | ✓ | ✓ | ✓ |
| Create and edit projects | ✓ | ✓ | ✓ | – |
| Delete projects | ✓ | ✓ | – | – |
| Create tasks (as reporter) | ✓ | ✓ | ✓ | ✓ |
| Edit tasks | any | any | any | assigned to or reported by them |
| Assign or reassign tasks | any | any | any | take an unassigned task for themselves |
| Delete tasks | ✓ | ✓ | – | – |
| Bulk edit tasks (status, assignee, priority, due date), up to 100 at once (R3) | any | any | any | same as editing one by one: their own tasks, and taking unassigned ones; others are skipped |
| Bulk delete tasks (R3) | ✓ | ✓ | – | – |
| Calendar of tasks by due date (R3) | ✓ | ✓ | ✓ | ✓ (the same tasks they see in the list) |
| Comment / edit own comments | ✓ | ✓ | ✓ | ✓ |
| Delete other people's comments | ✓ | ✓ | – | – |
| Change a task's checklist (add, tick, rename, reorder, delete) (0011) | any | any | any | tasks assigned to or reported by them (not unassigned ones) |
| Put labels on tasks / take them off (0011) | any | any | any | same as checklists |
| Create, rename, recolour and delete workspace labels (0011) | ✓ | ✓ | ✓ | – |
| See checklists and labels | ✓ | ✓ | ✓ | ✓ |
| Workspace activity feed (`/activity`) | ✓ | ✓ | ✓ | – (each task's own history: ✓) |
| Reports (`/reports`) | ✓ | ✓ | ✓ | – |
| CSV downloads (tasks, people, workload report) | ✓ | ✓ | – | – |
| Invitations, departments, job titles | ✓ | ✓ | – | – |

Always true:

- A workspace always has at least one active owner (enforced by a database
  trigger, even for the server).
- Suspended members, members of suspended workspaces and suspended users
  have no access at all.
- Nobody can move a project, task or membership into another workspace.

Every rule above is enforced twice: by the app (`src/lib/auth/permissions.ts`,
clear messages) and by the database (row-level security, triggers and column
grants), so a hand-crafted request gets the same answer. `npm run db:test-rls`
(251 cases) and the integration tests check both, including workspace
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
