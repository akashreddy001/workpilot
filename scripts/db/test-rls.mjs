// RLS security tests for WorkPilot (steps 3 and 4).
//
// Runs everything inside ONE transaction that is always rolled back, so it
// leaves no data behind. Each case acts as a real API caller:
//   SET LOCAL ROLE authenticated + request.jwt.claims (what Supabase's API does)
// and runs in its own savepoint so one failure doesn't abort the rest.
//
// Usage: npm run db:test-rls   (reads DATABASE_URL_DIRECT from .env.local)
//
// Dry-run a migration that is NOT applied yet: it runs inside the same
// always-rolled-back transaction, so nothing persists:
//   npm run db:test-rls -- --dry-run drizzle/0004_example.sql

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { config } from "dotenv";
import postgres from "postgres";

config({ path: fileURLToPath(new URL("../../.env.local", import.meta.url)), quiet: true });

const sql = postgres(process.env.DATABASE_URL_DIRECT, { max: 1, onnotice: () => {} });

const results = [];
const ROLLBACK = Symbol("rollback");

async function main() {
  // --dry-run takes one or more files, applied in the order given (e.g. all
  // migrations on an empty project: --dry-run drizzle/0*.sql).
  const dryRunIdx = process.argv.indexOf("--dry-run");
  const dryRunFiles = dryRunIdx > -1 ? process.argv.slice(dryRunIdx + 1).filter((a) => !a.startsWith("--")) : [];

  await sql
    .begin(async (tx) => {
      for (const dryRunFile of dryRunFiles) {
        const statements = readFileSync(dryRunFile, "utf8")
          .split("--> statement-breakpoint")
          .map((s) => s.trim())
          .filter(Boolean);
        for (const s of statements) await tx.unsafe(s);
        console.log(`(dry run: ${dryRunFile}, ${statements.length} statements, rolled back at the end)`);
      }
      if (dryRunFiles.length) console.log("");

      // ---------- Fixtures (as postgres, bypassing RLS) ----------
      const mkUser = async (label) => {
        const [u] = await tx`
          insert into auth.users (instance_id, id, aud, role, email, raw_user_meta_data, created_at, updated_at)
          values ('00000000-0000-0000-0000-000000000000', gen_random_uuid(), 'authenticated', 'authenticated',
                  ${`rls-${label}@workpilot.test`}, ${tx.json({ name: label })}, now(), now())
          returning id`;
        return u.id;
      };
      const U = {};
      for (const k of ["owner", "admin", "manager", "employee", "employee2", "suspended", "outsider", "otherOwner",
                       "superAdmin", "bannedUser", "frozenOwner"]) {
        U[k] = await mkUser(k);
      }

      const [wsA] = await tx`insert into public.workspaces (name, slug) values ('RLS A', 'rls-test-a') returning id`;
      const [wsB] = await tx`insert into public.workspaces (name, slug) values ('RLS B', 'rls-test-b') returning id`;
      const member = (ws, user, role, status = "active") =>
        tx`insert into public.workspace_members (workspace_id, user_id, role, status) values (${ws}, ${user}, ${role}, ${status})`;
      await member(wsA.id, U.owner, "owner");
      await member(wsA.id, U.admin, "admin");
      await member(wsA.id, U.manager, "manager");
      await member(wsA.id, U.employee, "member");
      await member(wsA.id, U.employee2, "member");
      await member(wsA.id, U.suspended, "member", "suspended");
      await member(wsB.id, U.otherOwner, "owner");

      // Super Admin + platform suspensions
      await tx`insert into public.platform_admins (user_id, granted_by) values (${U.superAdmin}, 'rls test')`;
      await member(wsA.id, U.bannedUser, "admin");
      await tx`update public.users set suspended_at = now(), suspended_reason = 'test' where id = ${U.bannedUser}`;
      const [wsC] = await tx`insert into public.workspaces (name, slug, suspended_at) values ('RLS C', 'rls-test-c', now()) returning id`;
      await member(wsC.id, U.frozenOwner, "owner");
      await member(wsC.id, U.otherOwner, "member"); // a colleague in the suspended workspace

      const [projA] = await tx`insert into public.projects (workspace_id, key, name) values (${wsA.id}, 'A', 'Project A') returning id`;
      const [projB] = await tx`insert into public.projects (workspace_id, key, name) values (${wsB.id}, 'B', 'Project B') returning id`;
      const [taskMine] = await tx`insert into public.tasks (project_id, number, title, assignee_id, reporter_id) values (${projA.id}, 1, 'Mine', ${U.employee}, ${U.admin}) returning id`;
      const [taskOthers] = await tx`insert into public.tasks (project_id, number, title, assignee_id, reporter_id) values (${projA.id}, 2, 'Others', ${U.employee2}, ${U.admin}) returning id`;
      const [taskOpen] = await tx`insert into public.tasks (project_id, number, title, reporter_id) values (${projA.id}, 3, 'Unassigned', ${U.admin}) returning id`;
      const [taskB] = await tx`insert into public.tasks (project_id, number, title, reporter_id) values (${projB.id}, 1, 'B task', ${U.otherOwner}) returning id`;
      const [commentEmp2] = await tx`insert into public.task_comments (task_id, author_id, body) values (${taskOthers.id}, ${U.employee2}, 'hi') returning id`;
      // 0005 fixtures: departments in A and B, and one pending invite in A.
      const [deptA] = await tx`insert into public.departments (workspace_id, name) values (${wsA.id}, 'Engineering') returning id`;
      const [deptB] = await tx`insert into public.departments (workspace_id, name) values (${wsB.id}, 'B Sales') returning id`;
      const [inviteA] = await tx`insert into public.workspace_invites (workspace_id, email, role, token_hash, invited_by, expires_at)
        values (${wsA.id}, 'new.hire@workpilot.test', 'member', ${"a".repeat(64)}, ${U.admin}, now() + interval '7 days') returning id`;
      const [commentB] = await tx`insert into public.task_comments (task_id, author_id, body) values (${taskB.id}, ${U.otherOwner}, 'secret') returning id`;
      const [inviteAdm] = await tx`insert into public.workspace_invites (workspace_id, email, role, token_hash, invited_by, expires_at)
        values (${wsA.id}, 'future.admin@workpilot.test', 'admin', ${"9".repeat(64)}, ${U.owner}, now() + interval '7 days') returning id`;

      // 0013 (permission model v2, phase 1): owners and admins control task and
      // project definitions and the Admin role. Expectations that changed with it
      // depend on whether it's present: V2(before, after).
      const [{ v2 }] = await tx`select to_regprocedure('private.enforce_task_work_rules()') is not null as v2`;
      const V2 = (before, after) => (v2 ? after : before);
      // 0015 (review workflow): a task is completed, sent back or reopened only
      // through a review. V3(before, after) like V2.
      const [{ v3 }] = await tx`select to_regclass('public.task_reviews') is not null as v3`;
      const V3 = (before, after) => (v3 ? after : before);
      // 0016: reviews no longer block deleting a workspace or a person.
      const [{ v4 }] = await tx`select coalesce((select prosrc like '%public.workspaces%' from pg_proc p join pg_namespace n on n.oid = p.pronamespace
                                 where n.nspname = 'private' and p.proname = 'task_reviews_are_append_only'), false) as v4`;
      const V4 = (before, after) => (v4 ? after : before);
      // 0018: department visibility, hidden emails/descriptions, Done lock.
      const [{ v5 }] = await tx`select to_regclass('public.project_access') is not null as v5`;
      const V5 = (before, after) => (v5 ? after : before);
      // 0024: the department's managers review; submitted work is locked.
      const [{ v6 }] = await tx`select to_regprocedure('private.my_reviewable_task_ids()') is not null as v6`;
      const V6 = (before, after) => (v6 ? after : before);

      // ---------- Helpers ----------
      // Run `fn` as an API caller. expect: "allow" | "deny" | number (rows affected/returned).
      // A "deny" passes when the statement errors OR affects 0 rows (RLS hides rows silently).
      const as = async (who, name, expect, fn) => {
        await tx`savepoint t`;
        let outcome;
        try {
          if (who) {
            await tx`select set_config('request.jwt.claims', ${JSON.stringify({ sub: U[who], role: "authenticated" })}, true)`;
            await tx.unsafe("set local role authenticated");
          } else {
            await tx.unsafe("set local role anon");
          }
          const rows = await fn(tx);
          outcome = { ok: true, count: rows.count ?? rows.length };
        } catch (e) {
          outcome = { ok: false, error: `${e.code} ${e.message}` };
        }
        await tx`rollback to savepoint t`;
        let pass;
        if (expect === "allow") pass = outcome.ok && outcome.count > 0;
        else if (expect === "deny") pass = !outcome.ok || outcome.count === 0;
        else pass = outcome.ok && outcome.count === expect;
        results.push({ pass, who: who ?? "anon", name, expect, got: outcome.ok ? `ok (${outcome.count} rows)` : outcome.error });
      };

      // ---------- Anonymous ----------
      await as(null, "anon cannot read workspaces", "deny", (t) => t`select id, name from public.workspaces`);
      await as(null, "anon cannot read tasks", "deny", (t) => t`select * from public.tasks`);
      await as(null, "anon cannot call my_role", "deny", (t) => t`select private.my_role(${wsA.id})`);

      // ---------- Workspace isolation ----------
      await as("employee", "employee sees only own workspace", 1, (t) => t`select id from public.workspaces`);
      await as("employee", "employee cannot see workspace B projects", "deny", (t) => t`select id from public.projects where id = ${projB.id}`);
      await as("employee", "employee cannot see workspace B tasks", "deny", (t) => t`select * from public.tasks where id = ${taskB.id}`);
      await as("employee", "employee cannot see workspace B comments", "deny", (t) => t`select * from public.task_comments where id = ${commentB.id}`);
      await as("employee", "employee cannot see workspace B members", "deny", (t) => t`select * from public.workspace_members where workspace_id = ${wsB.id}`);
      await as("employee", V5("employee sees colleagues' profiles", "0018: employees see the owners' and admins' names"), "allow", (t) => t`select id, name from public.users where id = ${U.admin}`);
      await as("employee", "employee cannot see outsider's profile", "deny", (t) => t`select id from public.users where id = ${U.outsider}`);
      await as("outsider", "user with no workspace sees nothing", "deny", (t) => t`select id from public.workspaces`);
      await as("otherOwner", "owner of B cannot read A's tasks", "deny", (t) => t`select * from public.tasks where project_id = ${projA.id}`);
      await as("otherOwner", "owner of B cannot add themselves to A", "deny", (t) => t`insert into public.workspace_members (workspace_id, user_id, role) values (${wsA.id}, ${U.otherOwner}, 'owner')`);
      await as("otherOwner", "owner of B cannot create a project in A", "deny", (t) => t`insert into public.projects (workspace_id, key, name) values (${wsA.id}, 'X', 'Intrusion')`);
      await as("suspended", "suspended member sees no workspace", "deny", (t) => t`select id from public.workspaces`);
      await as("suspended", "suspended member sees no tasks", "deny", (t) => t`select * from public.tasks`);

      // ---------- Role escalation ----------
      await as("employee", "employee cannot promote self to owner", "deny", (t) => t`update public.workspace_members set role = 'owner' where user_id = ${U.employee} and workspace_id = ${wsA.id}`);
      await as("employee", "employee cannot promote self to admin", "deny", (t) => t`update public.workspace_members set role = 'admin' where user_id = ${U.employee} and workspace_id = ${wsA.id}`);
      await as("employee", "employee cannot promote a colleague", "deny", (t) => t`update public.workspace_members set role = 'admin' where user_id = ${U.employee2} and workspace_id = ${wsA.id}`);
      await as("manager", "manager cannot promote self", "deny", (t) => t`update public.workspace_members set role = 'admin' where user_id = ${U.manager} and workspace_id = ${wsA.id}`);
      await as("manager", "manager cannot change an employee's role", "deny", (t) => t`update public.workspace_members set role = 'manager' where user_id = ${U.employee} and workspace_id = ${wsA.id}`);
      await as("manager", "manager cannot add members", "deny", (t) => t`insert into public.workspace_members (workspace_id, user_id, role) values (${wsA.id}, ${U.outsider}, 'member')`);
      await as("admin", "admin cannot promote self to owner", "deny", (t) => t`update public.workspace_members set role = 'owner' where user_id = ${U.admin} and workspace_id = ${wsA.id}`);
      await as("admin", "admin cannot make someone else owner", "deny", (t) => t`update public.workspace_members set role = 'owner' where user_id = ${U.employee} and workspace_id = ${wsA.id}`);
      await as("admin", "admin cannot demote the owner", "deny", (t) => t`update public.workspace_members set role = 'member' where user_id = ${U.owner} and workspace_id = ${wsA.id}`);
      await as("admin", "admin cannot remove the owner", "deny", (t) => t`delete from public.workspace_members where user_id = ${U.owner} and workspace_id = ${wsA.id}`);
      await as("admin", "admin cannot move a membership to another user", "deny", (t) => t`update public.workspace_members set user_id = ${U.outsider} where user_id = ${U.employee} and workspace_id = ${wsA.id}`);
      await as("admin", "admin can promote employee to manager", 1, (t) => t`update public.workspace_members set role = 'manager' where user_id = ${U.employee} and workspace_id = ${wsA.id}`);
      await as("admin", "admin can add a member", 1, (t) => t`insert into public.workspace_members (workspace_id, user_id, role) values (${wsA.id}, ${U.outsider}, 'member')`);
      await as("admin", "admin can suspend an employee", 1, (t) => t`update public.workspace_members set status = 'suspended' where user_id = ${U.employee2} and workspace_id = ${wsA.id}`);
      // bannedUser is an admin of A (with a suspended account): "another admin" here.
      await as("admin", V2("admin can promote a manager to admin", "0013: admin can't grant the Admin role"), V2(1, "deny"), (t) => t`update public.workspace_members set role = 'admin' where user_id = ${U.manager} and workspace_id = ${wsA.id}`);
      await as("admin", V2("admin can demote another admin", "0013: admin can't demote another admin"), V2(1, "deny"), (t) => t`update public.workspace_members set role = 'member' where user_id = ${U.bannedUser} and workspace_id = ${wsA.id}`);
      await as("admin", V2("admin can suspend another admin", "0013: admin can't suspend another admin"), V2(1, "deny"), (t) => t`update public.workspace_members set status = 'suspended' where user_id = ${U.bannedUser} and workspace_id = ${wsA.id}`);
      await as("admin", V2("admin can remove another admin", "0013: admin can't remove another admin"), V2(1, "deny"), (t) => t`delete from public.workspace_members where user_id = ${U.bannedUser} and workspace_id = ${wsA.id}`);
      await as("admin", V2("admin can add someone as admin", "0013: admin can't add someone as admin"), V2(1, "deny"), (t) => t`insert into public.workspace_members (workspace_id, user_id, role) values (${wsA.id}, ${U.outsider}, 'admin')`);
      await as("admin", "admin can demote a manager to employee", 1, (t) => t`update public.workspace_members set role = 'member' where user_id = ${U.manager} and workspace_id = ${wsA.id}`);
      await as("owner", "owner can grant the Admin role", 1, (t) => t`update public.workspace_members set role = 'admin' where user_id = ${U.manager} and workspace_id = ${wsA.id}`);
      await as("owner", "owner can demote an admin", 1, (t) => t`update public.workspace_members set role = 'member' where user_id = ${U.bannedUser} and workspace_id = ${wsA.id}`);
      await as("owner", "owner can remove an admin", 1, (t) => t`delete from public.workspace_members where user_id = ${U.bannedUser} and workspace_id = ${wsA.id}`);
      await as("owner", "owner can make an admin co-owner", 1, (t) => t`update public.workspace_members set role = 'owner' where user_id = ${U.admin} and workspace_id = ${wsA.id}`);
      await as("owner", "sole owner cannot leave", "deny", (t) => t`delete from public.workspace_members where user_id = ${U.owner} and workspace_id = ${wsA.id}`);
      await as("employee", "employee can leave", 1, (t) => t`delete from public.workspace_members where user_id = ${U.employee} and workspace_id = ${wsA.id}`);

      // ---------- Workspace settings ----------
      await as("manager", "manager cannot rename workspace", "deny", (t) => t`update public.workspaces set name = 'Hijacked' where id = ${wsA.id}`);
      await as("employee", "employee cannot rename workspace", "deny", (t) => t`update public.workspaces set name = 'Hijacked' where id = ${wsA.id}`);
      await as("admin", "admin can rename workspace", 1, (t) => t`update public.workspaces set name = 'Renamed' where id = ${wsA.id}`);
      await as("admin", "admin cannot delete workspace", "deny", (t) => t`delete from public.workspaces where id = ${wsA.id}`);
      await as("employee", "nobody can create a workspace via the API", "deny", (t) => t`insert into public.workspaces (name, slug) values ('API', 'api-made')`);
      await as("owner", "owner can delete workspace (cascades)", 1, (t) => t`delete from public.workspaces where id = ${wsA.id}`);

      // ---------- Projects ----------
      await as("employee", "employee cannot create project", "deny", (t) => t`insert into public.projects (workspace_id, key, name) values (${wsA.id}, 'E', 'Emp')`);
      await as("manager", V2("manager can create project", "0013: manager can't create a project"), V2(1, "deny"), (t) => t`insert into public.projects (workspace_id, key, name) values (${wsA.id}, 'M', 'Mgr')`);
      await as("admin", "admin can create a project", 1, (t) => t`insert into public.projects (workspace_id, key, name) values (${wsA.id}, 'AD', 'Admin')`);
      await as("manager", V2("manager can edit a project", "0013: manager can't edit a project"), V2(1, "deny"), (t) => t`update public.projects set name = 'Renamed', due_date = '2030-01-01' where id = ${projA.id}`);
      await as("admin", "admin can edit a project", 1, (t) => t`update public.projects set name = 'Renamed', due_date = '2030-01-01' where id = ${projA.id}`);
      await as("manager", "manager cannot delete project", "deny", (t) => t`delete from public.projects where id = ${projA.id}`);
      await as("manager", "manager cannot move project to workspace B", "deny", (t) => t`update public.projects set workspace_id = ${wsB.id} where id = ${projA.id}`);
      await as("admin", "admin can delete project", 1, (t) => t`delete from public.projects where id = ${projA.id}`);

      // ---------- Tasks ----------
      await as("employee", "employee can start work on own task", 1, (t) => t`update public.tasks set status = 'in_progress' where id = ${taskMine.id}`);
      await as("employee", "employee cannot update someone else's task", "deny", (t) => t`update public.tasks set status = 'done' where id = ${taskOthers.id}`);
      await as("employee", V2("employee can take an unassigned task", "0013: employee can't take an unassigned task"), V2(1, "deny"), (t) => t`update public.tasks set assignee_id = ${U.employee} where id = ${taskOpen.id}`);
      await as("employee", "employee cannot edit an unassigned task without taking it", "deny", (t) => t`update public.tasks set title = 'Edited' where id = ${taskOpen.id}`);
      await as("employee", "employee cannot assign an unassigned task to a colleague", "deny", (t) => t`update public.tasks set assignee_id = ${U.employee2} where id = ${taskOpen.id}`);
      await as("employee", "employee cannot reassign own task to a colleague", "deny", (t) => t`update public.tasks set assignee_id = ${U.employee2} where id = ${taskMine.id}`);
      await as("employee", "employee cannot move task to workspace B project", "deny", (t) => t`update public.tasks set project_id = ${projB.id} where id = ${taskMine.id}`);
      await as("employee", V2("employee can create a task as reporter", "0013: employee can't create a task"), V2(1, "deny"), (t) => t`insert into public.tasks (project_id, title, reporter_id) values (${projA.id}, 'New', ${U.employee})`);
      await as("employee", "employee cannot create a task as someone else", "deny", (t) => t`insert into public.tasks (project_id, title, reporter_id) values (${projA.id}, 'Forged', ${U.admin})`);
      await as("employee", "employee cannot create a task assigned to a colleague", "deny", (t) => t`insert into public.tasks (project_id, title, reporter_id, assignee_id) values (${projA.id}, 'Push', ${U.employee}, ${U.employee2})`);
      await as("employee", "employee cannot delete a task", "deny", (t) => t`delete from public.tasks where id = ${taskMine.id}`);
      await as("manager", V2("manager can reassign any task", "0013: manager can't reassign a task"), V2(1, "deny"), (t) => t`update public.tasks set assignee_id = ${U.employee} where id = ${taskOthers.id}`);
      await as("manager", V2("manager can create a task", "0013: manager can't create a task"), V2(1, "deny"), (t) => t`insert into public.tasks (project_id, title, reporter_id) values (${projA.id}, 'By manager', ${U.manager})`);
      await as("admin", "admin can reassign a task", 1, (t) => t`update public.tasks set assignee_id = ${U.employee} where id = ${taskOthers.id}`);
      await as("admin", "admin can create and assign a task", 1, (t) => t`insert into public.tasks (project_id, title, reporter_id, assignee_id) values (${projA.id}, 'By admin', ${U.admin}, ${U.employee})`);
      await as("manager", "manager cannot delete a task", "deny", (t) => t`delete from public.tasks where id = ${taskOthers.id}`);
      await as("admin", "admin can delete a task", 1, (t) => t`delete from public.tasks where id = ${taskOthers.id}`);

      // ---------- Comments ----------
      await as("employee", V5("employee can comment as self", "0018: an employee can't comment on a colleague's task"), V5(1, "deny"), (t) => t`insert into public.task_comments (task_id, author_id, body) values (${taskOthers.id}, ${U.employee}, 'ok')`);
      await as("employee", "employee can comment as self on their own task", 1, (t) => t`insert into public.task_comments (task_id, author_id, body) values (${taskMine.id}, ${U.employee}, 'ok')`);
      await as("employee", "employee cannot comment as someone else", "deny", (t) => t`insert into public.task_comments (task_id, author_id, body) values (${taskOthers.id}, ${U.employee2}, 'forged')`);
      await as("employee", "employee cannot edit a colleague's comment", "deny", (t) => t`update public.task_comments set body = 'edited' where id = ${commentEmp2.id}`);
      await as("employee", "employee cannot delete a colleague's comment", "deny", (t) => t`delete from public.task_comments where id = ${commentEmp2.id}`);
      await as("employee2", "author can edit own comment", 1, (t) => t`update public.task_comments set body = 'edited' where id = ${commentEmp2.id}`);
      await as("admin", "admin can delete any comment", 1, (t) => t`delete from public.task_comments where id = ${commentEmp2.id}`);
      await as("employee", "employee cannot comment on workspace B task", "deny", (t) => t`insert into public.task_comments (task_id, author_id, body) values (${taskB.id}, ${U.employee}, 'x')`);

      // ---------- 0006: profile visibility follows has_role() ----------
      await as("admin", "admin can see a suspended member's profile", "allow", (t) => t`select id from public.users where id = ${U.suspended}`);
      await as("employee", V5("colleagues can see a suspended member's name", "0018: an employee doesn't see unrelated colleagues' names"), V5("allow", "deny"), (t) => t`select id from public.users where id = ${U.suspended}`);
      await as("frozenOwner", "member of a suspended workspace can't see colleagues", "deny", (t) => t`select id from public.users where id = ${U.otherOwner}`);
      await as("bannedUser", "platform-suspended user can't see colleagues", "deny", (t) => t`select id from public.users where id = ${U.admin}`);
      await as("bannedUser", "suspended users can still read their own profile", 1, (t) => t`select id from public.users where id = ${U.bannedUser}`);
      await as("suspended", "suspended member can't see colleagues", "deny", (t) => t`select id from public.users where id = ${U.admin}`);

      // ---------- Profiles ----------
      await as("employee", "employee can edit own name", 1, (t) => t`update public.users set name = 'Me' where id = ${U.employee}`);
      await as("employee", "employee cannot edit a colleague's name", "deny", (t) => t`update public.users set name = 'Hacked' where id = ${U.employee2}`);
      await as("employee", "employee cannot change own email via API", "deny", (t) => t`update public.users set email = 'x@y.z' where id = ${U.employee}`);

      // ---------- Super Admin & suspensions (API side) ----------
      await as("superAdmin", "Super Admin has no API bypass (not a member of A)", "deny", (t) => t`select id from public.workspaces where id = ${wsA.id}`);
      await as("superAdmin", "Super Admin can't read tasks via API", "deny", (t) => t`select * from public.tasks`);
      await as("employee", "users can't read the Super Admin list", "deny", (t) => t`select * from public.platform_admins`);
      await as("owner", "users can't make themselves Super Admin", "deny", (t) => t`insert into public.platform_admins (user_id, granted_by) values (${U.owner}, 'me')`);
      await as("superAdmin", "even Super Admins can't read the audit log via API", "deny", (t) => t`select * from public.admin_audit_log`);
      await as("owner", "users can't write to the audit log", "deny", (t) => t`insert into public.admin_audit_log (actor_id, actor_email, action) values (${U.owner}, 'x', 'fake')`);
      await as("owner", "workspace owner can't un-suspend or suspend workspace", "deny", (t) => t`update public.workspaces set suspended_at = null where id = ${wsA.id}`);
      await as("frozenOwner", "owner of a suspended workspace sees nothing", "deny", (t) => t`select id from public.workspaces where id = ${wsC.id}`);
      await as("frozenOwner", "owner of a suspended workspace can't rename it", "deny", (t) => t`update public.workspaces set name = 'x' where id = ${wsC.id}`);
      await as("bannedUser", "platform-suspended user sees nothing", "deny", (t) => t`select id from public.workspaces`);
      await as("bannedUser", "platform-suspended admin can't change roles", "deny", (t) => t`update public.workspace_members set role = 'admin' where user_id = ${U.employee} and workspace_id = ${wsA.id}`);
      await as("bannedUser", "suspended user can't un-suspend themselves", "deny", (t) => t`update public.users set suspended_at = null where id = ${U.bannedUser}`);

      // ---------- 0005: departments ----------
      await as("employee", "employee sees own workspace's departments", "allow", (t) => t`select * from public.departments where id = ${deptA.id}`);
      await as("employee", "employee can't see another workspace's departments", "deny", (t) => t`select * from public.departments where id = ${deptB.id}`);
      await as("employee", "employee can't create a department", "deny", (t) => t`insert into public.departments (workspace_id, name) values (${wsA.id}, 'Mine')`);
      await as("manager", "manager can't create a department", "deny", (t) => t`insert into public.departments (workspace_id, name) values (${wsA.id}, 'Mgr')`);
      await as("admin", "admin can create a department", 1, (t) => t`insert into public.departments (workspace_id, name) values (${wsA.id}, 'Design')`);
      await as("admin", "department names are unique per workspace (case-insensitive)", "deny", (t) => t`insert into public.departments (workspace_id, name) values (${wsA.id}, 'engineering')`);
      await as("otherOwner", "owner of B can't create a department in A", "deny", (t) => t`insert into public.departments (workspace_id, name) values (${wsA.id}, 'Intrusion')`);
      await as("admin", "admin can rename a department", 1, (t) => t`update public.departments set name = 'Platform' where id = ${deptA.id}`);
      await as("manager", "manager can't delete a department", "deny", (t) => t`delete from public.departments where id = ${deptA.id}`);

      // ---------- 0005: employee profile fields ----------
      await as("admin", "admin can set an employee's department and title", 1, (t) => t`update public.workspace_members set department_id = ${deptA.id}, job_title = 'Engineer' where user_id = ${U.employee} and workspace_id = ${wsA.id}`);
      await as("admin", "admin can't use another workspace's department", "deny", (t) => t`update public.workspace_members set department_id = ${deptB.id} where user_id = ${U.employee} and workspace_id = ${wsA.id}`);
      await as("employee", "employee can't change their own title", "deny", (t) => t`update public.workspace_members set job_title = 'CEO' where user_id = ${U.employee} and workspace_id = ${wsA.id}`);
      await as("manager", "manager can't change an employee's department", "deny", (t) => t`update public.workspace_members set department_id = ${deptA.id} where user_id = ${U.employee} and workspace_id = ${wsA.id}`);

      // ---------- 0005: invitations ----------
      await as("admin", "admin can invite an employee", 1, (t) => t`insert into public.workspace_invites (workspace_id, email, role, token_hash, invited_by, expires_at) values (${wsA.id}, 'second@workpilot.test', 'member', ${"b".repeat(64)}, ${U.admin}, now() + interval '7 days')`);
      await as("admin", V2("admin can invite an admin", "0013: admin can't invite an admin"), V2(1, "deny"), (t) => t`insert into public.workspace_invites (workspace_id, email, role, token_hash, invited_by, expires_at) values (${wsA.id}, 'lead@workpilot.test', 'admin', ${"c".repeat(64)}, ${U.admin}, now() + interval '7 days')`);
      await as("admin", "admin can invite a manager", 1, (t) => t`insert into public.workspace_invites (workspace_id, email, role, token_hash, invited_by, expires_at) values (${wsA.id}, 'team.lead@workpilot.test', 'manager', ${"5".repeat(64)}, ${U.admin}, now() + interval '7 days')`);
      await as("owner", "owner can invite an admin", 1, (t) => t`insert into public.workspace_invites (workspace_id, email, role, token_hash, invited_by, expires_at) values (${wsA.id}, 'ops.admin@workpilot.test', 'admin', ${"6".repeat(64)}, ${U.owner}, now() + interval '7 days')`);
      await as("admin", V2("admin can revoke an admin invite", "0013: admin can't revoke an admin invite"), V2(1, "deny"), (t) => t`update public.workspace_invites set revoked_at = now() where id = ${inviteAdm.id}`);
      await as("owner", "owner can revoke an admin invite", 1, (t) => t`update public.workspace_invites set revoked_at = now() where id = ${inviteAdm.id}`);
      await as("owner", "nobody can invite an owner", "deny", (t) => t`insert into public.workspace_invites (workspace_id, email, role, token_hash, invited_by, expires_at) values (${wsA.id}, 'boss@workpilot.test', 'owner', ${"d".repeat(64)}, ${U.owner}, now() + interval '7 days')`);
      await as("admin", "admin can't attribute an invite to someone else", "deny", (t) => t`insert into public.workspace_invites (workspace_id, email, role, token_hash, invited_by, expires_at) values (${wsA.id}, 'x@workpilot.test', 'member', ${"e".repeat(64)}, ${U.owner}, now() + interval '7 days')`);
      await as("admin", "only one pending invite per email", "deny", (t) => t`insert into public.workspace_invites (workspace_id, email, role, token_hash, invited_by, expires_at) values (${wsA.id}, 'new.hire@workpilot.test', 'member', ${"f".repeat(64)}, ${U.admin}, now() + interval '7 days')`);
      await as("admin", "invite emails must be lowercase", "deny", (t) => t`insert into public.workspace_invites (workspace_id, email, role, token_hash, invited_by, expires_at) values (${wsA.id}, 'Mixed@Workpilot.test', 'member', ${"1".repeat(64)}, ${U.admin}, now() + interval '7 days')`);
      await as("manager", "manager can't invite", "deny", (t) => t`insert into public.workspace_invites (workspace_id, email, role, token_hash, invited_by, expires_at) values (${wsA.id}, 'm@workpilot.test', 'member', ${"2".repeat(64)}, ${U.manager}, now() + interval '7 days')`);
      await as("employee", "employee can't see invites", "deny", (t) => t`select id from public.workspace_invites`);
      await as("admin", "admin sees the workspace's invites", "allow", (t) => t`select id, email from public.workspace_invites where id = ${inviteA.id}`);
      await as("admin", "nobody can read invite token hashes via the API", "deny", (t) => t`select token_hash from public.workspace_invites`);
      await as("otherOwner", "owner of B can't see A's invites", "deny", (t) => t`select id from public.workspace_invites where workspace_id = ${wsA.id}`);
      await as("admin", "admin can revoke an invite", 1, (t) => t`update public.workspace_invites set revoked_at = now() where id = ${inviteA.id}`);
      await as("admin", "admin can't mark an invite accepted via the API", "deny", (t) => t`update public.workspace_invites set accepted_at = now() where id = ${inviteA.id}`);
      await as("owner", "invites can't be deleted (history is kept)", "deny", (t) => t`delete from public.workspace_invites where id = ${inviteA.id}`);

      // ---------- 0007: notifications ----------
      // The fixture tasks above already fired the assignment trigger (employee: taskMine, employee2: taskOthers).
      await tx`insert into public.notifications (workspace_id, recipient_id, type, task_id) values
        (${wsA.id}, ${U.suspended}, 'task_assigned', ${taskMine.id}),
        (${wsA.id}, ${U.bannedUser}, 'task_assigned', ${taskMine.id})`;
      await as("employee", "employee sees own notifications", "allow", (t) => t`select id from public.notifications where recipient_id = ${U.employee}`);
      await as("employee", "employee can't see a colleague's notifications", "deny", (t) => t`select id from public.notifications where recipient_id = ${U.employee2}`);
      await as("owner", "even the owner can't see others' notifications", "deny", (t) => t`select id from public.notifications where recipient_id <> ${U.owner}`);
      await as("otherOwner", "owner of B can't see A's notifications", "deny", (t) => t`select id from public.notifications where workspace_id = ${wsA.id}`);
      await as(null, "anon can't read notifications", "deny", (t) => t`select id from public.notifications`);
      await as("suspended", "suspended member can't read own notifications", "deny", (t) => t`select id from public.notifications`);
      await as("bannedUser", "suspended account can't read own notifications", "deny", (t) => t`select id from public.notifications`);
      await as("employee", "employee marks own notifications read", "allow", (t) => t`update public.notifications set read_at = now() where recipient_id = ${U.employee}`);
      await as("employee", "employee can't mark a colleague's read", "deny", (t) => t`update public.notifications set read_at = now() where recipient_id = ${U.employee2}`);
      await as("employee", "can't redirect a notification to someone else", "deny", (t) => t`update public.notifications set recipient_id = ${U.employee2} where recipient_id = ${U.employee}`);
      await as("employee", "can't change what a notification points to", "deny", (t) => t`update public.notifications set task_id = ${taskOthers.id} where recipient_id = ${U.employee}`);
      await as("employee", "can't create notifications via the API", "deny", (t) => t`insert into public.notifications (workspace_id, recipient_id, type, task_id) values (${wsA.id}, ${U.employee2}, 'task_assigned', ${taskMine.id})`);
      await as("admin", "admins can't create notifications either", "deny", (t) => t`insert into public.notifications (workspace_id, recipient_id, type, task_id) values (${wsA.id}, ${U.employee}, 'task_assigned', ${taskMine.id})`);
      await as("employee", "can't delete notifications via the API", "deny", (t) => t`delete from public.notifications where recipient_id = ${U.employee}`);
      await as("employee", "notification triggers can't be called directly", "deny", (t) => t`select private.notify_task_comment()`);
      const assigner = V2("manager", "admin");
      await as(assigner, `assigning a task as ${assigner} notifies the assignee (trigger)`, 1, async (t) => {
        await t`update public.tasks set assignee_id = ${U.employee} where id = ${taskOpen.id}`;
        await t.unsafe("reset role");
        return t`select id from public.notifications where task_id = ${taskOpen.id} and recipient_id = ${U.employee} and actor_id = ${U[assigner]} and type = 'task_assigned'`;
      });
      await as("employee", "mentioning an outsider notifies nobody (trigger)", 0, async (t) => {
        await t`insert into public.task_comments (task_id, author_id, body) values (${taskMine.id}, ${U.employee}, ${`hi <@${U.outsider}> <@${U.suspended}>`})`;
        await t.unsafe("reset role");
        return t`select id from public.notifications where recipient_id in (${U.outsider}, ${U.suspended}) and type = 'mention'`;
      });

      // ---------- 0008: task attachments ----------
      const [attEmp] = await tx`insert into public.task_attachments (task_id, file_name, content_type, size_bytes, uploaded_by) values (${taskMine.id}, 'mine.pdf', 'application/pdf', 100, ${U.employee}) returning id, object_path`;
      await tx`update public.task_attachments set uploaded_at = now() where id = ${attEmp.id}`;
      const [attB] = await tx`insert into public.task_attachments (task_id, file_name, content_type, size_bytes, uploaded_by) values (${taskB.id}, 'b.pdf', 'application/pdf', 100, ${U.otherOwner}) returning id, object_path`;
      await tx`update public.task_attachments set uploaded_at = now() where id = ${attB.id}`;
      await tx`insert into storage.objects (bucket_id, name, owner, metadata) values
        ('task-attachments', ${attEmp.object_path}, ${U.employee}, '{"size":100,"mimetype":"application/pdf"}'),
        ('task-attachments', ${attB.object_path}, ${U.otherOwner}, '{"size":100,"mimetype":"application/pdf"}')`;
      await as("employee2", V5("members see a task's attachments", "0018: colleagues don't see another person's task files"), V5("allow", "deny"), (t) => t`select id from public.task_attachments where id = ${attEmp.id}`);
      await as("employee2", V5("members can read an uploaded file (storage)", "0018: colleagues can't download another person's task file (storage)"), V5("allow", "deny"), (t) => t`select id from storage.objects where name = ${attEmp.object_path}`);
      await as("employee", "can't see another workspace's attachments", "deny", (t) => t`select id from public.task_attachments where id = ${attB.id}`);
      await as("employee", "can't read another workspace's files (storage)", "deny", (t) => t`select id from storage.objects where name = ${attB.object_path}`);
      await as("suspended", "suspended member can't see attachments", "deny", (t) => t`select id from public.task_attachments`);
      await as("bannedUser", "suspended account can't read files (storage)", "deny", (t) => t`select id from storage.objects where bucket_id = 'task-attachments'`);
      await as(null, "anon can't read attachments or files", "deny", (t) => t`select id from storage.objects where bucket_id = 'task-attachments'`);
      await as("employee", "member can start an upload (database sets path/uploader)", 1, (t) => t`with ins as (insert into public.task_attachments (task_id, file_name, content_type, size_bytes, uploaded_by, object_path) values (${taskMine.id}, 'new.png', 'image/png', 10, ${U.employee2}, 'evil/path') returning uploaded_by, object_path) select * from ins where uploaded_by = ${U.employee} and object_path like ${wsA.id + "/%"}`);
      await as("employee2", V2("any member can attach to a colleague's task", "0013: someone not on the task can't attach files"), V2(1, "deny"), (t) => t`insert into public.task_attachments (task_id, file_name, content_type, size_bytes) values (${taskMine.id}, 'x.pdf', 'application/pdf', 10)`);
      await as("manager", V2("a manager can attach to anyone's task", "0013: a manager can't attach to someone else's task"), V2(1, "deny"), (t) => t`insert into public.task_attachments (task_id, file_name, content_type, size_bytes) values (${taskMine.id}, 'm.pdf', 'application/pdf', 10)`);
      await as("admin", "an admin can attach files to any task", 1, (t) => t`insert into public.task_attachments (task_id, file_name, content_type, size_bytes) values (${taskMine.id}, 'a.pdf', 'application/pdf', 10)`);
      await as("employee", "SVG uploads are rejected", "deny", (t) => t`insert into public.task_attachments (task_id, file_name, content_type, size_bytes) values (${taskMine.id}, 'x.svg', 'image/svg+xml', 10)`);
      await as("outsider", "outsider can't attach to a task", "deny", (t) => t`insert into public.task_attachments (task_id, file_name, content_type, size_bytes) values (${taskMine.id}, 'x.pdf', 'application/pdf', 10)`);
      await as("employee", "attachments can't be renamed or re-pointed", "deny", (t) => t`update public.task_attachments set file_name = 'r.pdf' where id = ${attEmp.id}`);
      await as("employee2", "a member can't delete a colleague's attachment", "deny", (t) => t`delete from public.task_attachments where id = ${attEmp.id}`);
      await as("employee", "uploader can delete own attachment", 1, (t) => t`delete from public.task_attachments where id = ${attEmp.id} returning id`);
      await as("admin", "admin can delete any attachment", 1, (t) => t`delete from public.task_attachments where id = ${attEmp.id} returning id`);
      await as("employee2", "can't upload a file to someone else's path (storage)", "deny", (t) => t`insert into storage.objects (bucket_id, name, owner) values ('task-attachments', ${`${wsA.id}/${taskMine.id}/00000000-0000-4000-8000-000000000000`}, ${U.employee2})`);
      await as("employee", "files can't be overwritten (storage)", "deny", (t) => t`update storage.objects set metadata = '{}' where name = ${attEmp.object_path}`);
      await as("employee", "employee can't finish someone else's upload", 1, (t) => t`select 1 from (select private.finish_attachment(${attB.id}) ok) x where ok = false`);

      // ---------- 0005: task numbers ----------
      const creator = V2("employee", "admin");
      const forgedReporter = V2(U.admin, U.owner);
      await as(creator, "new task gets the next number from the database", 1, (t) => t`with ins as (insert into public.tasks (project_id, title, reporter_id) values (${projA.id}, 'Numbered', ${U[creator]}) returning number) select * from ins where number = 4`);
      await as(creator, "a client-chosen task number is replaced by the database", 1, (t) => t`with ins as (insert into public.tasks (project_id, number, title, reporter_id) values (${projA.id}, 99, 'Chosen', ${U[creator]}) returning number) select * from ins where number = 4`);
      await as(creator, "a rejected insert doesn't consume a number", 1, async (t) => {
        await t`savepoint inner_sp`;
        await t`insert into public.tasks (project_id, title, reporter_id) values (${projA.id}, 'Forged', ${forgedReporter})`.catch(() => {});
        await t`rollback to savepoint inner_sp`;
        return t`with ins as (insert into public.tasks (project_id, title, reporter_id) values (${projA.id}, 'Next', ${U[creator]}) returning number) select * from ins where number = 4`;
      });

      // ---------- 0005 amendment: Drizzle-style inserts (every column listed) ----------
      await as("employee", "Drizzle-style comment insert (all columns, DEFAULTs) works", 1, (t) => t`insert into public.task_comments (id, task_id, author_id, body, created_at, updated_at) values (default, ${taskMine.id}, ${U.employee}, 'drizzle', default, default)`);
      await as(V2("manager", "admin"), "Drizzle-style project insert works", 1, (t) => t`insert into public.projects (id, workspace_id, key, name, description, status, owner_id, start_date, due_date, task_seq, created_at, updated_at) values (default, ${wsA.id}, 'DZ', 'Drizzle', default, default, default, default, default, default, default, default)`);
      await as(creator, "Drizzle-style task insert works", 1, (t) => t`insert into public.tasks (id, project_id, number, title, description, status, priority, assignee_id, reporter_id, due_date, position, completed_at, created_at, updated_at) values (default, ${projA.id}, default, 'Drizzle task', default, default, default, default, ${U[creator]}, default, default, default, default, default)`);
      await as("admin", "Drizzle-style department insert works", 1, (t) => t`insert into public.departments (id, workspace_id, name, created_at, updated_at) values (default, ${wsA.id}, 'Ops', default, default)`);
      await as("employee", "client-supplied created_at is overridden", 1, (t) => t`with ins as (insert into public.task_comments (task_id, author_id, body, created_at, updated_at) values (${taskMine.id}, ${U.employee}, 'old', '2000-01-01', '2000-01-01') returning created_at, updated_at) select * from ins where created_at > '2001-01-01' and updated_at > '2001-01-01'`);
      await as(V2("manager", "admin"), "a new project's task counter always starts at 0", 1, async (t) => {
        const [p] = await t`insert into public.projects (workspace_id, key, name, task_seq) values (${wsA.id}, 'SQ', 'Seq', 500) returning id`;
        return t`with ins as (insert into public.tasks (project_id, title, reporter_id) values (${p.id}, 'first', ${U[V2("manager", "admin")]}) returning number) select * from ins where number = 1`;
      });
      await as("admin", "admin can add a member (joined_at forced by the database)", 1, (t) => t`with ins as (insert into public.workspace_members (workspace_id, user_id, role, joined_at) values (${wsA.id}, ${U.outsider}, 'member', '2000-01-01') returning joined_at) select * from ins where joined_at > '2001-01-01'`);
      await as("admin", "admin can't create an invite that's already accepted", "deny", (t) => t`insert into public.workspace_invites (workspace_id, email, role, token_hash, invited_by, expires_at, accepted_by) values (${wsA.id}, 'pre@workpilot.test', 'member', ${"3".repeat(64)}, ${U.admin}, now() + interval '7 days', ${U.admin})`);
      await as("admin", "Drizzle-style invite insert works (without returning the hash)", 1, (t) => t`insert into public.workspace_invites (id, workspace_id, email, role, department_id, job_title, token_hash, invited_by, expires_at, accepted_at, accepted_by, revoked_at, created_at) values (default, ${wsA.id}, 'dz@workpilot.test', 'member', default, default, ${"4".repeat(64)}, ${U.admin}, now() + interval '7 days', default, default, default, default)`);
      await as("employee2", "author can't rewrite their comment's created_at", "deny", (t) => t`update public.task_comments set created_at = '2000-01-01' where id = ${commentEmp2.id}`);

      // ---------- 0005: assignment integrity ----------
      await as(assigner, "can't assign a task to a non-member", "deny", (t) => t`update public.tasks set assignee_id = ${U.outsider} where id = ${taskOthers.id}`);
      await as(assigner, "can't assign a task to a suspended member", "deny", (t) => t`update public.tasks set assignee_id = ${U.suspended} where id = ${taskOthers.id}`);
      await as(assigner, "can't make a non-member project owner", "deny", (t) => t`update public.projects set owner_id = ${U.outsider} where id = ${projA.id}`);
      await as(assigner, "can make an active member project owner", 1, (t) => t`update public.projects set owner_id = ${U.employee} where id = ${projA.id}`);

      // ---------- 0005: updated_at ----------
      await as("employee", "updates work without updated_at permission", 1, (t) => t`update public.tasks set status = 'in_progress' where id = ${taskMine.id}`);
      await as("employee", "clients can't set updated_at directly", "deny", (t) => t`update public.tasks set updated_at = now() where id = ${taskMine.id}`);

      // ---------- 0013: owners and admins control definitions; the assignee works ----------
      if (v2) {
        const [taskAdmin] = await tx`insert into public.tasks (project_id, title, assignee_id, reporter_id, status) values (${projA.id}, 'Admin own', ${U.admin}, ${U.owner}, 'in_review') returning id`;
        const [taskOwner] = await tx`insert into public.tasks (project_id, title, assignee_id, reporter_id, status) values (${projA.id}, 'Owner own', ${U.owner}, ${U.admin}, 'in_review') returning id`;
        const [taskMgr] = await tx`insert into public.tasks (project_id, title, assignee_id, reporter_id) values (${projA.id}, 'Manager own', ${U.manager}, ${U.admin}) returning id`;
        const [taskRep] = await tx`insert into public.tasks (project_id, title, assignee_id, reporter_id) values (${projA.id}, 'Reported by employee', ${U.employee2}, ${U.employee}) returning id`;
        const set = (t, id, status) => t`update public.tasks set status = ${status} where id = ${id} returning id`;
        await as("employee", "0013: the assignee submits for review (To do > In progress > In review)", 1, async (t) => { await set(t, taskMine.id, "in_progress"); return set(t, taskMine.id, "in_review"); });
        await as("employee", V6("0013: the assignee can withdraw a submission (In review > In progress)", "0024: the assignee can't withdraw a submission"), V6(1, "deny"), async (t) => { await set(t, taskMine.id, "in_progress"); await set(t, taskMine.id, "in_review"); return set(t, taskMine.id, "in_progress"); });
        await as("employee", "0013: the assignee can go back from In progress to To do", 1, async (t) => { await set(t, taskMine.id, "in_progress"); return set(t, taskMine.id, "todo"); });
        await as("employee", "0013: the assignee can't complete their own task", "deny", (t) => set(t, taskMine.id, "done"));
        await as("employee", "0013: the assignee can't complete it from In review either", "deny", async (t) => { await set(t, taskMine.id, "in_progress"); await set(t, taskMine.id, "in_review"); return set(t, taskMine.id, "done"); });
        await as("employee", "0013: the assignee can't skip review (To do > In review)", "deny", (t) => set(t, taskMine.id, "in_review"));
        await as("employee", "0013: the assignee can't cancel", "deny", (t) => set(t, taskMine.id, "cancelled"));
        await as("employee", "0013: the assignee can't change the title", "deny", (t) => t`update public.tasks set title = 'Mine, edited' where id = ${taskMine.id}`);
        await as("employee", "0013: the assignee can't change the description", "deny", (t) => t`update public.tasks set description = 'edited' where id = ${taskMine.id}`);
        await as("employee", "0013: the assignee can't change the priority", "deny", (t) => t`update public.tasks set priority = 'urgent' where id = ${taskMine.id}`);
        await as("employee", "0013: the assignee can't change the deadline", "deny", (t) => t`update public.tasks set due_date = '2030-01-01' where id = ${taskMine.id}`);
        await as("employee", "0013: the assignee can't hand the task to someone else", "deny", (t) => t`update public.tasks set assignee_id = ${U.employee2} where id = ${taskMine.id}`);
        await as("employee", "0013: the assignee can't unassign themselves", "deny", (t) => t`update public.tasks set assignee_id = null where id = ${taskMine.id}`);
        await as("employee", "0013: a status change can't smuggle in a title change", "deny", (t) => t`update public.tasks set status = 'in_progress', title = 'Sneaky' where id = ${taskMine.id}`);
        await as("employee", "0013: the assignee can't set a completion time", "deny", (t) => t`update public.tasks set completed_at = now() where id = ${taskMine.id}`);
        await as("employee", "0013: the reporter (not the assignee) can't change the task", "deny", (t) => set(t, taskRep.id, "in_progress"));
        await as("manager", "0013: a manager can't move a colleague's task", "deny", (t) => set(t, taskOthers.id, "in_progress"));
        await as("manager", "0013: a manager can't edit a task's details", "deny", (t) => t`update public.tasks set title = 'Managed' where id = ${taskOthers.id}`);
        await as("manager", "0013: a manager can work on and submit their own task", 1, async (t) => { await set(t, taskMgr.id, "in_progress"); return set(t, taskMgr.id, "in_review"); });
        await as("admin", "0013: an admin edits any task's details", 1, (t) => t`update public.tasks set title = 'Edited', priority = 'urgent', due_date = '2030-01-01', description = 'New' where id = ${taskOthers.id} returning id`);
        const review = (t, id, decision, note = null) => t`insert into public.task_reviews (task_id, decision, note) values (${id}, ${decision}, ${note}) returning id`;
        const submit = async (t, id) => { await t.unsafe("reset role"); await t`update public.tasks set status = 'in_review' where id = ${id}`; };
        await as("admin", V3("0013: an admin completes someone else's task", "0015: an admin approves someone else's submitted task"), 1, async (t) => {
          if (!v3) return set(t, taskMine.id, "done");
          await submit(t, taskMine.id);
          await t`select set_config('request.jwt.claims', ${JSON.stringify({ sub: U.admin, role: "authenticated" })}, true)`;
          await t.unsafe("set local role authenticated");
          await review(t, taskMine.id, "approved");
          return t`select id from public.tasks where id = ${taskMine.id} and status = 'done' and completed_at is not null`;
        });
        await as("admin", "0013: an admin can't complete a task assigned to themselves", "deny", (t) => set(t, taskAdmin.id, "done"));
        await as("owner", "0013: the owner can't complete a task assigned to themselves", "deny", (t) => set(t, taskOwner.id, "done"));
        await as("owner", V3("0013: the owner completes an admin's task", "0015: the owner approves an admin's task"), 1, (t) => (v3 ? review(t, taskAdmin.id, "approved") : set(t, taskAdmin.id, "done")));
        await as("admin", V3("0013: an admin completes the owner's task", "0015: an admin approves the owner's task"), 1, (t) => (v3 ? review(t, taskOwner.id, "approved") : set(t, taskOwner.id, "done")));
        if (v3) {
          const asWho = async (t, who) => { await t`select set_config('request.jwt.claims', ${JSON.stringify({ sub: U[who], role: "authenticated" })}, true)`; await t.unsafe("set local role authenticated"); };
          const err = async (who, name, code, fn) => {
            await tx`savepoint t`;
            let got;
            try { await asWho(tx, who); await fn(tx); got = "ok"; } catch (e) { got = e.code; }
            await tx`rollback to savepoint t`;
            results.push({ pass: got === code, who, name, expect: code, got });
          };
          // taskAdmin (assigned to admin) and taskOwner (assigned to owner) are In review.
          await err("admin", "0015: an admin can't set Done directly, even on someone else's task", "42501", async (t) => { await t.unsafe("reset role"); await t`update public.tasks set status = 'in_review' where id = ${taskMine.id}`; await asWho(t, "admin"); await set(t, taskMine.id, "done"); });
          await err("owner", "0015: the owner can't set Done directly either", "42501", (t) => set(t, taskAdmin.id, "done"));
          await err("admin", "0015: an admin can't review a task assigned to themselves", "42501", (t) => review(t, taskAdmin.id, "approved"));
          await err("owner", "0015: the owner can't review a task assigned to themselves", "42501", (t) => review(t, taskOwner.id, "rejected", "Not mine to judge"));
          await err("employee", "0015: an employee can't approve (even their own submitted task)", "42501", async (t) => { await t.unsafe("reset role"); await t`update public.tasks set status = 'in_review' where id = ${taskMine.id}`; await asWho(t, "employee"); await review(t, taskMine.id, "approved"); });
          await err("manager", "0015: a manager can't approve", V5("42501", "23503"), (t) => review(t, taskAdmin.id, "approved"));
          await err("owner", "0015: rejecting needs feedback", "23514", (t) => review(t, taskAdmin.id, "rejected"));
          await err("owner", "0015: blank feedback doesn't count", "23514", (t) => review(t, taskAdmin.id, "rejected", "   "));
          await as("owner", "0015: the owner sends work back with feedback; it returns to In progress", 1, async (t) => {
            await review(t, taskAdmin.id, "rejected", "Please attach the signed access list");
            return t`select id from public.tasks where id = ${taskAdmin.id} and status = 'in_progress' and completed_at is null`;
          });
          await err("owner", "0015: only a task in review can be approved", "23514", (t) => review(t, taskRep.id, "approved"));
          await err("admin", "0015: an unassigned task can't be approved", "23514", async (t) => { await t.unsafe("reset role"); await t`update public.tasks set status = 'in_review' where id = ${taskOpen.id}`; await asWho(t, "admin"); await review(t, taskOpen.id, "approved"); });
          await err("admin", "0015: sending submitted work back without a review is refused", "42501", (t) => set(t, taskOwner.id, "in_progress"));
          await as("admin", "0015: an admin can still cancel a submitted task", 1, (t) => set(t, taskOwner.id, "cancelled"));
          await as("admin", "0015: an admin can move someone's task into review (D1)", 1, (t) => set(t, taskOthers.id, "in_review"));
          await as("admin", "0015: the assignee (an admin) can still withdraw their own submission", 1, (t) => set(t, taskAdmin.id, "in_progress"));
          await as("employee", V6("0015: the assignee can still withdraw their own submission", "0024: nor withdraw it to resubmit"), V6(1, "deny"), async (t) => { await set(t, taskMine.id, "in_progress"); await set(t, taskMine.id, "in_review"); return set(t, taskMine.id, "in_progress"); });
          await as("admin", "0015: reopening a completed task goes through a review", 1, async (t) => {
            await review(t, taskOwner.id, "approved");
            await review(t, taskOwner.id, "reopened", "Client asked for one more change");
            return t`select id from public.tasks where id = ${taskOwner.id} and status = 'in_progress' and completed_at is null`;
          });
          await err("admin", "0015: a completed task can't be reopened by changing its status", "42501", async (t) => { await review(t, taskOwner.id, "approved"); await set(t, taskOwner.id, "todo"); });
          await err("admin", "0015: only a completed task can be reopened", "23514", (t) => review(t, taskOwner.id, "reopened"));
          await err("admin", "0015: tasks can't be created already Done", "42501", (t) => t`insert into public.tasks (project_id, title, reporter_id, status) values (${projA.id}, 'Born done', ${U.admin}, 'done')`);
          await err("admin", "0015: tasks can't be created Cancelled", "42501", (t) => t`insert into public.tasks (project_id, title, reporter_id, status) values (${projA.id}, 'Born cancelled', ${U.admin}, 'cancelled')`);
          await as("admin", "0015: the database records reviewer, assignee and workspace (forged values are ignored)", 1, async (t) => {
            const [r] = await review(t, taskOwner.id, "approved");
            return t`select id from public.task_reviews where id = ${r.id} and reviewer_id = ${U.admin} and assignee_id = ${U.owner} and workspace_id = ${wsA.id}`;
          });
          await err("admin", "0015: the reviewer can't be sent (column not granted)", "42501", (t) => t`insert into public.task_reviews (task_id, decision, reviewer_id) values (${taskOwner.id}, 'approved', ${U.owner})`);
          await err("owner", "0015: reviews can't be edited", "42501", async (t) => { await review(t, taskAdmin.id, "approved"); await t`update public.task_reviews set note = 'edited' where task_id = ${taskAdmin.id}`; });
          await err("owner", "0015: reviews can't be deleted, even by the server", "42501", async (t) => {
            await review(t, taskAdmin.id, "approved");
            await t.unsafe("reset role");
            await t`delete from public.task_reviews where task_id = ${taskAdmin.id}`;
          });
          await as("employee", V5("0015: members see a task's reviews", "0018: employees don't see reviews of others' tasks"), V5(1, "deny"), async (t) => {
            await asWho(t, "owner");
            await review(t, taskAdmin.id, "approved");
            await asWho(t, "employee");
            return t`select id from public.task_reviews where task_id = ${taskAdmin.id}`;
          });
          await as("otherOwner", "0015: another workspace can't see reviews", "deny", async (t) => {
            await asWho(t, "owner");
            await review(t, taskAdmin.id, "approved");
            await asWho(t, "otherOwner");
            return t`select id from public.task_reviews`;
          });
          await as("admin", "0015: approving notifies the assignee and records history", 2, async (t) => {
            await review(t, taskOwner.id, "approved", "Great work");
            await t.unsafe("reset role");
            return t`select 1 from public.notifications where task_id = ${taskOwner.id} and recipient_id = ${U.owner} and type = 'task_approved' and review_id is not null
                     union all select 1 from public.activity_log where task_id = ${taskOwner.id} and action = 'task_approved' and actor_id = ${U.admin}`;
          });
          await as("employee", "0015: submitting notifies the reporter (an admin), not the submitter", 1, async (t) => {
            await set(t, taskMine.id, "in_progress");
            await set(t, taskMine.id, "in_review");
            await t.unsafe("reset role");
            return t`select recipient_id from public.notifications where task_id = ${taskMine.id} and type = 'task_submitted' and recipient_id = ${U.admin} and actor_id = ${U.employee}`;
          });
          await as("employee", "0015: employees can't read others' review notifications", "deny", async (t) => {
            await asWho(t, "admin");
            await review(t, taskOwner.id, "approved");
            await asWho(t, "employee");
            return t`select id from public.notifications where task_id = ${taskOwner.id} and type = 'task_approved'`;
          });
          const one = async (t, q) => { const r = await q; if (r.length !== 1) throw Object.assign(new Error("rows"), { code: `rows:${r.length}` }); };
          // Server-side deletes run without a signed-in user (as the auth admin does).
          const asServer = async (t) => { await t.unsafe("reset role"); await t`select set_config('request.jwt.claims', '', true)`; };
          await err("owner", "0016: the owner deletes a workspace with reviewed tasks (as in Settings)", V4("42501", "ok"), async (t) => {
            await review(t, taskAdmin.id, "approved"); // assigned to the admin: the owner may review it
            await one(t, t`delete from public.workspaces where id = ${wsA.id} returning id`);
            await asServer(t);
            await one(t, t`select 1 where not exists (select 1 from public.task_reviews where workspace_id = ${wsA.id})`);
          });
          await err("owner", "0016: deleting a reviewer keeps the decision, without the reviewer", V4("42501", "ok"), async (t) => {
            await asWho(t, "admin");
            await review(t, taskOwner.id, "approved", "Kept after I leave");
            await asServer(t);
            await t`delete from auth.users where id = ${U.admin}`;
            await one(t, t`select id from public.task_reviews where task_id = ${taskOwner.id} and reviewer_id is null and note = 'Kept after I leave'`);
          });
          await err("owner", "0016: deleting an assignee keeps the decision, without the assignee", V4("42501", "ok"), async (t) => {
            await review(t, taskAdmin.id, "rejected", "Needs another pass");
            await asServer(t);
            await t`delete from auth.users where id = ${U.admin}`;
            await one(t, t`select id from public.task_reviews where task_id = ${taskAdmin.id} and assignee_id is null and decision = 'rejected'`);
          });
          await err("owner", "0016: even the server can't edit a review's feedback", "42501", async (t) => {
            await review(t, taskAdmin.id, "rejected", "Original feedback");
            await t.unsafe("reset role");
            await t`update public.task_reviews set note = 'Softer feedback' where task_id = ${taskAdmin.id}`;
          });
          await err("owner", "0016: even the server can't remove a reviewer who still exists", "42501", async (t) => {
            await review(t, taskAdmin.id, "approved");
            await t.unsafe("reset role");
            await t`update public.task_reviews set reviewer_id = null where task_id = ${taskAdmin.id}`;
          });
        }
        await as("admin", "0013: an admin can still move their own task through review", 1, (t) => set(t, taskAdmin.id, "in_progress"));
        await as("admin", "0013: an admin cancels and reopens a task", 1, async (t) => { await set(t, taskOthers.id, "cancelled"); return set(t, taskOthers.id, "todo"); });
        await as("admin", "0013: an admin deletes a task", 1, (t) => t`delete from public.tasks where id = ${taskRep.id} returning id`);
      }

      // ---------- 0009: activity history ----------
      // The fixture projects/tasks/comments above were logged by the triggers.
      await as("employee", "members read their workspace's activity", "allow", (t) => t`select id from public.activity_log where workspace_id = ${wsA.id}`);
      await as("employee", V5("members see who did what on a task", "0018: employees don't see the history of others' tasks"), V5("allow", "deny"), (t) => t`select id from public.activity_log where task_id = ${taskOthers.id} and action = 'comment_added' and actor_id = ${U.employee2}`);
      await as("employee", "can't read another workspace's activity", "deny", (t) => t`select id from public.activity_log where workspace_id = ${wsB.id}`);
      await as("otherOwner", "owner of B can't read A's activity", "deny", (t) => t`select id from public.activity_log where workspace_id = ${wsA.id}`);
      await as("otherOwner", "owner of B can't find A's task history by task id", "deny", (t) => t`select id from public.activity_log where task_id = ${taskMine.id}`);
      await as("suspended", "suspended member can't read activity", "deny", (t) => t`select id from public.activity_log`);
      await as("bannedUser", "suspended account can't read activity", "deny", (t) => t`select id from public.activity_log`);
      await as(null, "anon can't read activity", "deny", (t) => t`select id from public.activity_log`);
      await as("owner", "even owners can't forge activity", "deny", (t) => t`insert into public.activity_log (workspace_id, project_id, action, label) values (${wsA.id}, ${projA.id}, 'project_created', 'forged')`);
      await as("owner", "even owners can't edit activity", "deny", (t) => t`update public.activity_log set label = 'edited' where workspace_id = ${wsA.id}`);
      await as("owner", "even owners can't delete activity", "deny", (t) => t`delete from public.activity_log where workspace_id = ${wsA.id}`);
      await as("employee", "a status change is logged with the employee as actor", 1, async (t) => {
        await t`update public.tasks set status = 'in_progress' where id = ${taskMine.id}`;
        return t`select id from public.activity_log where task_id = ${taskMine.id} and action = 'task_status_changed' and actor_id = ${U.employee}`;
      });
      await as("employee", "comment text is never copied into activity", 0, async (t) => {
        await t`insert into public.task_comments (task_id, author_id, body) values (${taskMine.id}, ${U.employee}, 'password=hunter2')`;
        return t`select id from public.activity_log where details::text like '%hunter2%' or label like '%hunter2%'`;
      });

      // ---------- Server-side Super Admin actions (postgres role) ----------
      const server = async (name, expect, fn) => {
        await tx`savepoint t`;
        let got;
        try { await fn(); got = "ok"; } catch (e) { got = e.code ?? e.message; }
        await tx`rollback to savepoint t`;
        const pass = expect === "allow" ? got === "ok" : got !== "ok";
        results.push({ pass, who: "server", name, expect, got });
      };
      await server("Super Admin action writes an audit entry", "allow", () =>
        tx`insert into public.admin_audit_log (actor_id, actor_email, action, workspace_id) values (${U.superAdmin}, 'sa@workpilot.test', 'workspace.suspend', ${wsB.id})`);
      await server("audit entries can't be edited (even by the server)", "deny", async () => {
        await tx`insert into public.admin_audit_log (actor_id, actor_email, action) values (${U.superAdmin}, 'sa', 'workspace.view')`;
        await tx`update public.admin_audit_log set action = 'nothing'`;
      });
      await server("audit entries can't be deleted (even by the server)", "deny", async () => {
        await tx`insert into public.admin_audit_log (actor_id, actor_email, action) values (${U.superAdmin}, 'sa', 'workspace.view')`;
        await tx`delete from public.admin_audit_log`;
      });
      await server("audit log can't be truncated (even by the server)", "deny", () => tx`truncate public.admin_audit_log`);
      await server("activity can't be edited (even by the server)", "deny", () => tx`update public.activity_log set label = 'x' where workspace_id = ${wsA.id}`);
      await server("activity can't be deleted (even by the server)", "deny", () => tx`delete from public.activity_log where workspace_id = ${wsA.id}`);
      await server("activity can't be truncated (even by the server)", "deny", () => tx`truncate public.activity_log`);
      await server("ownership recovery: Super Admin promotes a member to owner", "allow", () =>
        tx`update public.workspace_members set role = 'owner' where workspace_id = ${wsA.id} and user_id = ${U.admin}`);
      await server("Super Admin can suspend a workspace", "allow", () =>
        tx`update public.workspaces set suspended_at = now(), suspended_reason = 'abuse' where id = ${wsB.id}`);

      // 0005 rules apply to the server connection too.
      await server("database overrides updated_at (even for the server)", "allow", async () => {
        const [r] = await tx`update public.tasks set updated_at = '2000-01-01' where id = ${taskMine.id} returning updated_at`;
        if (new Date(r.updated_at).getUTCFullYear() === 2000) throw new Error("updated_at was not overridden");
      });
      await server("task numbers are never reused after a delete", "allow", async () => {
        const [a] = await tx`insert into public.tasks (project_id, title) values (${projB.id}, 'temp') returning id, number`;
        await tx`delete from public.tasks where id = ${a.id}`;
        const [b] = await tx`insert into public.tasks (project_id, title) values (${projB.id}, 'after') returning number`;
        if (b.number !== a.number + 1) throw new Error(`expected ${a.number + 1}, got ${b.number}`);
      });
      await server("server can't assign a task to a non-member either", "deny", () =>
        tx`insert into public.tasks (project_id, title, assignee_id) values (${projA.id}, 'x', ${U.outsider})`);
      await server("deleting a department clears it from members, keeps the membership", "allow", async () => {
        await tx`update public.workspace_members set department_id = ${deptA.id} where user_id = ${U.employee2} and workspace_id = ${wsA.id}`;
        await tx`delete from public.departments where id = ${deptA.id}`;
        const [m] = await tx`select workspace_id, department_id from public.workspace_members where user_id = ${U.employee2} and workspace_id = ${wsA.id}`;
        if (!m || m.department_id !== null || m.workspace_id !== wsA.id) throw new Error("membership changed unexpectedly");
      });

      // ---------- Server path still works (postgres role, like onboarding) ----------
      await tx`savepoint t`;
      try {
        const [w] = await tx`insert into public.workspaces (name, slug) values ('Onboard', 'rls-onboard') returning id`;
        await tx`insert into public.workspace_members (workspace_id, user_id, role) values (${w.id}, ${U.outsider}, 'owner')`;
        results.push({ pass: true, who: "server", name: "onboarding (workspace + owner) still works", expect: "allow", got: "ok" });
      } catch (e) {
        results.push({ pass: false, who: "server", name: "onboarding (workspace + owner) still works", expect: "allow", got: `${e.code} ${e.message}` });
      }
      await tx`rollback to savepoint t`;

      // Last-owner guard applies to the server too.
      await tx`savepoint t`;
      try {
        await tx`delete from public.workspace_members where workspace_id = ${wsB.id} and user_id = ${U.otherOwner}`;
        results.push({ pass: false, who: "server", name: "last owner can't be removed (trigger)", expect: "deny", got: "ok" });
      } catch (e) {
        results.push({ pass: e.code === "23514", who: "server", name: "last owner can't be removed (trigger)", expect: "deny", got: `${e.code}` });
      }
      await tx`rollback to savepoint t`;

      // ---------- 0010: owner step-down (only when the function exists) ----------
      const [{ has0010 }] = await tx`select to_regprocedure('private.step_down_as_owner(uuid)') is not null as has0010`;
      if (has0010) {
        // Workspace D: two owners and an admin. Workspace E: an owner whose
        // only fellow owner has a suspended account.
        const D1 = await mkUser("d-owner-1");
        const D2 = await mkUser("d-owner-2");
        const Dadmin = await mkUser("d-admin");
        const Dsusp = await mkUser("d-suspended-owner");
        const E1 = await mkUser("e-owner");
        const Ebanned = await mkUser("e-banned-owner");
        Object.assign(U, { D1, D2, Dadmin, Dsusp, E1, Ebanned });
        const [wsD] = await tx`insert into public.workspaces (name, slug) values ('RLS D', 'rls-test-d') returning id`;
        const [wsE] = await tx`insert into public.workspaces (name, slug) values ('RLS E', 'rls-test-e') returning id`;
        await member(wsD.id, D1, "owner");
        await member(wsD.id, D2, "owner");
        await member(wsD.id, Dadmin, "admin");
        await member(wsD.id, Dsusp, "owner", "suspended");
        await member(wsE.id, E1, "owner");
        await member(wsE.id, Ebanned, "owner");
        await tx`update public.users set suspended_at = now(), suspended_reason = 'test' where id = ${Ebanned}`;

        const stepDown = (t, ws) => t`select private.step_down_as_owner(${ws})`;
        const claims = (t, who) => t`select set_config('request.jwt.claims', ${JSON.stringify({ sub: U[who], role: "authenticated" })}, true)`;
        // Like `as`, but the case passes only on this exact error code.
        const asCode = async (who, name, code, fn) => {
          await tx`savepoint t`;
          let got;
          try {
            if (who) {
              await claims(tx, who);
              await tx.unsafe("set local role authenticated");
            } else {
              await tx.unsafe("set local role anon");
            }
            await fn(tx);
            got = "ok";
          } catch (e) {
            got = e.code;
          }
          await tx`rollback to savepoint t`;
          results.push({ pass: got === code, who: who ?? "anon", name, expect: code, got });
        };

        // Allowed: exactly one thing.
        await as("D1", "0010: an owner with a fellow owner can step down to admin", 1, async (t) => {
          await stepDown(t, wsD.id);
          return t`select 1 from public.workspace_members where workspace_id = ${wsD.id} and user_id = ${U.D1} and role = 'admin' and status = 'active'`;
        });
        await as("D1", "0010: stepping down changes only the caller's row (D2 still owner, admin unchanged)", 2, async (t) => {
          await stepDown(t, wsD.id);
          return t`select 1 from public.workspace_members where workspace_id = ${wsD.id}
                   and ((user_id = ${U.D2} and role = 'owner') or (user_id = ${U.Dadmin} and role = 'admin'))`;
        });
        await as("D1", "0010: the per-workspace owner lock is taken", "allow", async (t) => {
          await stepDown(t, wsD.id);
          return t`select 1 from pg_locks where locktype = 'advisory' and pid = pg_backend_pid() and granted`;
        });

        // Refused: the sole owner, and the last owner after a step-down.
        await asCode("owner", "0010: the only owner can't step down", "23514", (t) => stepDown(t, wsA.id));
        await asCode("D1", "0010: two owners can't both step down (the second is refused)", "23514", async (t) => {
          await stepDown(t, wsD.id);
          await claims(t, "D2");
          await stepDown(t, wsD.id);
        });
        await asCode("E1", "0010: a fellow owner with a suspended account doesn't count", "23514", (t) => stepDown(t, wsE.id));

        // Refused: anyone who isn't an active owner of that workspace.
        await asCode("Dadmin", "0010: an admin can't use step-down", "42501", (t) => stepDown(t, wsD.id));
        await asCode("employee", "0010: an employee can't use step-down", "42501", (t) => stepDown(t, wsA.id));
        await asCode("Dsusp", "0010: a suspended owner can't step down", "42501", (t) => stepDown(t, wsD.id));
        await asCode("otherOwner", "0010: an owner of another workspace can't step down here", "42501", (t) => stepDown(t, wsD.id));
        await asCode("outsider", "0010: a user with no workspace can't step down", "42501", (t) => stepDown(t, wsD.id));
        await asCode(null, "0010: anon can't call step-down", "42501", (t) => stepDown(t, wsD.id));

        // Unchanged protections: no self-promotion, no self-edit through RLS.
        await as("D1", "0010: after stepping down, you can't make yourself owner again", 0, async (t) => {
          await stepDown(t, wsD.id);
          return t`update public.workspace_members set role = 'owner' where workspace_id = ${wsD.id} and user_id = ${U.D1} returning user_id`;
        });
        await as("D1", "0010: an owner still can't change their own row directly", 0, (t) =>
          t`update public.workspace_members set role = 'admin' where workspace_id = ${wsD.id} and user_id = ${U.D1} returning user_id`);
        await as("Dadmin", "0010: an admin still can't promote themselves", 0, (t) =>
          t`update public.workspace_members set role = 'owner' where workspace_id = ${wsD.id} and user_id = ${U.Dadmin} returning user_id`);
        await as("Dadmin", "0010: an admin still can't demote an owner", 0, (t) =>
          t`update public.workspace_members set role = 'admin' where workspace_id = ${wsD.id} and user_id = ${U.D1} returning user_id`);
        await as("D2", "0010: an owner can still demote another owner (unchanged)", 1, (t) =>
          t`update public.workspace_members set role = 'admin' where workspace_id = ${wsD.id} and user_id = ${U.D1} returning user_id`);
        await asCode("D2", "0010: ...but not the last one (trigger)", "23514", async (t) => {
          await t`update public.workspace_members set role = 'admin' where workspace_id = ${wsD.id} and user_id = ${U.D1}`;
          await claims(t, "D1");
          await t.unsafe("reset role");
          await t`update public.workspace_members set role = 'admin' where workspace_id = ${wsD.id} and user_id = ${U.D2}`;
        });
      } else {
        console.log("(0010 owner step-down not present: its cases are skipped)\n");
      }

      // ---------- 0011: checklists and labels (only when the tables exist) ----------
      const [{ has0011 }] = await tx`select to_regclass('public.task_checklist_items') is not null as has0011`;
      if (has0011) {
        const asUser = async (t, who) => {
          await t`select set_config('request.jwt.claims', ${JSON.stringify({ sub: U[who], role: "authenticated" })}, true)`;
          await t.unsafe("set local role authenticated");
        };
        // Passes only when the statement fails with this exact error code.
        const asErr = async (who, name, code, fn) => {
          await tx`savepoint t`;
          let got;
          try {
            if (who) await asUser(tx, who);
            else await tx.unsafe("set local role anon");
            await fn(tx);
            got = "ok";
          } catch (e) {
            got = e.code;
          }
          await tx`rollback to savepoint t`;
          results.push({ pass: got === code, who: who ?? "anon", name, expect: code, got });
        };
        // Passes when fn (run as `who`) returns true.
        const asCheck = async (who, name, fn) => {
          await tx`savepoint t`;
          let got;
          try {
            await asUser(tx, who);
            got = (await fn(tx)) === true ? "true" : "false";
          } catch (e) {
            got = `${e.code} ${e.message}`;
          }
          await tx`rollback to savepoint t`;
          results.push({ pass: got === "true", who, name, expect: "true", got });
        };

        // Fixtures (as postgres): one item on taskMine (assigned to employee),
        // a label in each workspace.
        const [item] = await tx`insert into public.task_checklist_items (task_id, body) values (${taskMine.id}, 'Draft') returning id`;
        const [labelA] = await tx`insert into public.labels (workspace_id, name, color) values (${wsA.id}, 'Urgent', 'red') returning id`;
        const [labelB] = await tx`insert into public.labels (workspace_id, name) values (${wsB.id}, 'B only') returning id`;

        // Seeing
        await as("employee2", V5("0011: members see checklist items of any task in their workspace", "0018: colleagues don't see another person's checklist"), V5(1, "deny"), (t) => t`select id from public.task_checklist_items where id = ${item.id}`);
        await as("otherOwner", "0011: other workspaces can't see checklist items", "deny", (t) => t`select id from public.task_checklist_items where id = ${item.id}`);
        await as("suspended", "0011: a suspended member can't see checklist items", "deny", (t) => t`select id from public.task_checklist_items where id = ${item.id}`);
        await as(null, "0011: anon can't see checklist items", "deny", (t) => t`select id from public.task_checklist_items`);
        await as("employee", "0011: members see the workspace's labels", 1, (t) => t`select id from public.labels where id = ${labelA.id}`);
        await as("otherOwner", "0011: other workspaces can't see labels", "deny", (t) => t`select id from public.labels where id = ${labelA.id}`);

        // Adding checklist items: the task's edit rule
        await as("employee", V2("0011: the assignee adds a checklist item", "0013: the assignee can't add checklist items"), V2(1, "deny"), (t) => t`insert into public.task_checklist_items (task_id, body) values (${taskMine.id}, 'Mine') returning id`);
        await as("admin", "0011: an admin (the reporter) adds a checklist item", 1, (t) => t`insert into public.task_checklist_items (task_id, body) values (${taskMine.id}, 'As reporter') returning id`);
        await as("manager", V2("0011: a manager adds to anyone's task", "0013: a manager can't add checklist items"), V2(1, "deny"), (t) => t`insert into public.task_checklist_items (task_id, body) values (${taskOthers.id}, 'Manager') returning id`);
        await asErr("employee", "0011: an employee can't add to a colleague's task", V5("42501", "23503"), (t) => t`insert into public.task_checklist_items (task_id, body) values (${taskOthers.id}, 'Nope')`);
        await asErr("employee", "0011: an employee can't add to an unassigned task (take it first)", V5("42501", "23503"), (t) => t`insert into public.task_checklist_items (task_id, body) values (${taskOpen.id}, 'Nope')`);
        await asErr("otherOwner", "0011: another workspace can't add here (its task is invisible: 'Task not found')", "23503", (t) => t`insert into public.task_checklist_items (task_id, body) values (${taskMine.id}, 'Nope')`);
        await asErr(null, "0011: anon can't add checklist items", "42501", (t) => t`insert into public.task_checklist_items (task_id, body) values (${taskMine.id}, 'Nope')`);

        // The database decides workspace, creator, position and completion
        const shaper = V2("employee", "admin");
        await asCheck(shaper, "0011: workspace, creator and position are set by the database", async (t) => {
          const [r] = await t`insert into public.task_checklist_items (task_id, body) values (${taskMine.id}, 'Next') returning workspace_id, created_by, position, is_done`;
          return r.workspace_id === wsA.id && r.created_by === U[shaper] && r.position === 2 && r.is_done === false;
        });
        await asErr("employee", "0011: a forged workspace can't be sent (column not granted)", "42501", (t) => t`insert into public.task_checklist_items (task_id, body, workspace_id) values (${taskMine.id}, 'x', ${wsB.id})`);
        await asErr("employee", "0011: 'completed by' can't be sent (column not granted)", "42501", (t) => t`update public.task_checklist_items set completed_by = ${U.employee} where id = ${item.id}`);
        await asErr("employee", "0011: an item can't be moved to another task (column not granted)", "42501", (t) => t`update public.task_checklist_items set task_id = ${taskOthers.id} where id = ${item.id}`);
        await asCheck("employee", "0011: ticking records who and when; unticking clears them", async (t) => {
          const [on] = await t`update public.task_checklist_items set is_done = true where id = ${item.id} returning completed_by, completed_at`;
          const [off] = await t`update public.task_checklist_items set is_done = false where id = ${item.id} returning completed_by, completed_at`;
          return on.completed_by === U.employee && on.completed_at !== null && off.completed_by === null && off.completed_at === null;
        });
        await as("employee2", "0011: an employee can't tick a colleague's checklist", 0, (t) => t`update public.task_checklist_items set is_done = true where id = ${item.id} returning id`);
        await as("employee2", "0011: an employee can't delete from a colleague's checklist", 0, (t) => t`delete from public.task_checklist_items where id = ${item.id} returning id`);
        if (v2) {
          await asErr("employee", "0013: the assignee can't rename a checklist item", "42501", (t) => t`update public.task_checklist_items set body = 'Renamed' where id = ${item.id}`);
          await asErr("employee", "0013: the assignee can't reorder checklist items", "42501", (t) => t`update public.task_checklist_items set position = 9 where id = ${item.id}`);
          await asErr("employee", "0013: ticking can't smuggle in a rename", "42501", (t) => t`update public.task_checklist_items set is_done = true, body = 'Sneaky' where id = ${item.id}`);
          await as("admin", "0013: an admin renames a checklist item", 1, (t) => t`update public.task_checklist_items set body = 'Renamed' where id = ${item.id} returning id`);
          await as("manager", "0013: a manager can't tick someone else's checklist", 0, (t) => t`update public.task_checklist_items set is_done = true where id = ${item.id} returning id`);
        }
        await as("employee", V2("0011: the assignee deletes an item", "0013: the assignee can't delete checklist items"), V2(1, 0), (t) => t`delete from public.task_checklist_items where id = ${item.id} returning id`);
        await asErr(shaper, "0011: at most 50 items per task", "23514", async (t) => {
          await t.unsafe("reset role");
          await t`insert into public.task_checklist_items (task_id, body) select ${taskMine.id}, 'Item ' || g from generate_series(1, 49) g`;
          await asUser(t, shaper);
          await t`insert into public.task_checklist_items (task_id, body) values (${taskMine.id}, 'One too many')`;
        });

        // Labels: managed by managers+
        const labeler = V2("manager", "admin");
        await as("manager", V2("0011: a manager creates a label", "0013: a manager can't create labels"), V2(1, "deny"), (t) => t`insert into public.labels (workspace_id, name, color) values (${wsA.id}, 'Mgr', 'blue') returning id`);
        await as("admin", "an admin creates a label",  1, (t) => t`insert into public.labels (workspace_id, name, color) values (${wsA.id}, 'Design', 'blue') returning id`);
        await asErr("employee", "0011: an employee can't create labels", "42501", (t) => t`insert into public.labels (workspace_id, name) values (${wsA.id}, 'Mine')`);
        await asErr("manager", "0011: a manager can't create labels in another workspace", "42501", (t) => t`insert into public.labels (workspace_id, name) values (${wsB.id}, 'Sneaky')`);
        await asErr(labeler, "0011: label names are unique per workspace, ignoring capitals", "23505", (t) => t`insert into public.labels (workspace_id, name) values (${wsA.id}, 'URGENT')`);
        await asErr(labeler, "0011: only the 10 palette colours are accepted", "23514", (t) => t`insert into public.labels (workspace_id, name, color) values (${wsA.id}, 'Odd', 'javascript:alert(1)')`);
        await as("manager", V2("0011: a manager renames a label", "0013: a manager can't rename a label"), V2(1, 0), (t) => t`update public.labels set name = 'Mgr hot' where id = ${labelA.id} returning id`);
        await as("admin", "an admin renames a label", 1, (t) => t`update public.labels set name = 'Hot' where id = ${labelA.id} returning id`);
        await as("employee", "0011: an employee can't rename a label", 0, (t) => t`update public.labels set name = 'Mine' where id = ${labelA.id} returning id`);
        await asErr("manager", "0011: a label can't be moved to another workspace (column not granted)", "42501", (t) => t`update public.labels set workspace_id = ${wsB.id} where id = ${labelA.id}`);

        // Labels on tasks: the task's edit rule, same workspace only
        await as("employee", V2("0011: the assignee labels their task", "0013: the assignee can't label their task"), V2(1, "deny"), (t) => t`insert into public.task_labels (task_id, label_id) values (${taskMine.id}, ${labelA.id}) returning task_id`);
        await as("admin", "an admin labels a task", 1, (t) => t`insert into public.task_labels (task_id, label_id) values (${taskMine.id}, ${labelA.id}) returning task_id`);
        await asErr("employee", "0011: an employee can't label a colleague's task", V5("42501", "23503"), (t) => t`insert into public.task_labels (task_id, label_id) values (${taskOthers.id}, ${labelA.id})`);
        await asErr(V2("employee", "admin"), "0011: a label from another workspace is refused", "23503", (t) => t`insert into public.task_labels (task_id, label_id) values (${taskMine.id}, ${labelB.id})`);
        await asErr("otherOwner", "0011: another workspace can't put this workspace's label on its task", "23503", (t) => t`insert into public.task_labels (task_id, label_id) values (${taskB.id}, ${labelA.id})`);
        await asCheck(V2("employee", "admin"), "0011: a task label's workspace and creator are set by the database", async (t) => {
          const [r] = await t`insert into public.task_labels (task_id, label_id) values (${taskMine.id}, ${labelA.id}) returning workspace_id, created_by`;
          return r.workspace_id === wsA.id && r.created_by === U[V2("employee", "admin")];
        });
        await asErr(labeler, "0011: at most 10 labels per task", "23514", async (t) => {
          await t.unsafe("reset role");
          const ids = await t`insert into public.labels (workspace_id, name) select ${wsA.id}, 'L' || g from generate_series(1, 11) g returning id`;
          for (const l of ids.slice(0, 10)) await t`insert into public.task_labels (task_id, label_id) values (${taskOthers.id}, ${l.id})`;
          await asUser(t, labeler);
          await t`insert into public.task_labels (task_id, label_id) values (${taskOthers.id}, ${ids[10].id})`;
        });
        await asCheck(labeler, "0011: deleting a label removes it from tasks", async (t) => {
          await t.unsafe("reset role");
          await t`insert into public.task_labels (task_id, label_id) values (${taskMine.id}, ${labelA.id})`;
          await asUser(t, labeler);
          await t`delete from public.labels where id = ${labelA.id}`;
          const [{ n }] = await t`select count(*)::int as n from public.task_labels where label_id = ${labelA.id}`;
          return n === 0;
        });
        await as("employee", "0011: an employee can't delete a label", 0, (t) => t`delete from public.labels where id = ${labelA.id} returning id`);

        // Server path: deleting a task removes its checklist and labels
        await tx`savepoint t`;
        await tx`insert into public.task_labels (task_id, label_id) values (${taskOpen.id}, ${labelA.id})`;
        await tx`insert into public.task_checklist_items (task_id, body) values (${taskOpen.id}, 'Goes with the task')`;
        await tx`delete from public.tasks where id = ${taskOpen.id}`;
        const [{ left }] = await tx`select (select count(*) from public.task_checklist_items where task_id = ${taskOpen.id}) + (select count(*) from public.task_labels where task_id = ${taskOpen.id}) as left`;
        results.push({ pass: Number(left) === 0, who: "server", name: "0011: deleting a task deletes its checklist and labels", expect: 0, got: Number(left) });
        await tx`rollback to savepoint t`;
      } else {
        console.log("(0011 checklists and labels not present: their cases are skipped)\n");
      }

      // ---------- 0018: department visibility, privacy, Done lock ----------
      if (v5) {
        const sw = async (t, who) => {
          if (who === "server") { await t.unsafe("reset role"); await t`select set_config('request.jwt.claims', '', true)`; return; }
          await t`select set_config('request.jwt.claims', ${JSON.stringify({ sub: U[who], role: "authenticated" })}, true)`;
          await t.unsafe("set local role authenticated");
        };
        const code = async (who, name, expect, fn) => {
          await tx`savepoint t`;
          let got;
          try { await sw(tx, who); await fn(tx); got = "ok"; } catch (e) { got = e.code; }
          await tx`rollback to savepoint t`;
          results.push({ pass: got === expect, who, name, expect, got });
        };
        // Before departments are set: a manager with no department sees only their own task.
        await as("manager", "0018: a manager without a department sees only their own assigned task", 1, (t) => t`select id from public.tasks`);
        await as("manager", "0018: ...and only the project holding it", 1, (t) => t`select id from public.projects`);

        // Fixtures: Engineering (manager, employee) and Design (manager2, employee2).
        U.manager2 = await mkUser("manager2");
        await member(wsA.id, U.manager2, "manager");
        const [deptDes] = await tx`insert into public.departments (workspace_id, name) values (${wsA.id}, 'Design') returning id`;
        await tx`update public.workspace_members set department_id = ${deptA.id} where workspace_id = ${wsA.id} and user_id in (${U.manager}, ${U.employee})`;
        await tx`update public.workspace_members set department_id = ${deptDes.id} where workspace_id = ${wsA.id} and user_id in (${U.manager2}, ${U.employee2})`;
        const [projEng] = await tx`insert into public.projects (workspace_id, key, name, description, department_id) values (${wsA.id}, 'ENG', 'Engineering project', 'Engineering secret plan', ${deptA.id}) returning id`;
        const [projDes] = await tx`insert into public.projects (workspace_id, key, name, department_id) values (${wsA.id}, 'DES', 'Design project', ${deptDes.id}) returning id`;
        const task = async (p, title, assignee) => (await tx`insert into public.tasks (project_id, title, assignee_id, reporter_id) values (${p}, ${title}, ${assignee}, ${U.admin}) returning id`)[0];
        const tEng1 = await task(projEng.id, "Eng: employee", U.employee);
        const tEng2 = await task(projEng.id, "Eng: employee2", U.employee2);
        const tEngOpen = await task(projEng.id, "Eng: unassigned", null);
        const tDes1 = await task(projDes.id, "Des: employee2", U.employee2);
        const tDesMine = await task(projDes.id, "Des: employee", U.employee);
        const [cEng] = await tx`insert into public.task_comments (task_id, author_id, body) values (${tEng1.id}, ${U.employee}, 'My progress note') returning id`;
        await tx`insert into public.task_comments (task_id, author_id, body) values (${tDes1.id}, ${U.employee2}, 'Design note')`;
        const [ciEng] = await tx`insert into public.task_checklist_items (task_id, body) values (${tEng1.id}, 'Step one') returning id`;
        const [aEng] = await tx`insert into public.task_attachments (task_id, file_name, content_type, size_bytes, uploaded_by) values (${tEng1.id}, 'evidence.pdf', 'application/pdf', 100, ${U.employee}) returning id, object_path`;
        await tx`update public.task_attachments set uploaded_at = now() where id = ${aEng.id}`;
        await tx`insert into storage.objects (bucket_id, name, owner, metadata) values ('task-attachments', ${aEng.object_path}, ${U.employee}, '{"size":100,"mimetype":"application/pdf"}')`;

        // Manager (Engineering)
        await as("manager", "0018: a manager sees every task of their department's project", 3, (t) => t`select id from public.tasks where project_id = ${projEng.id}`);
        await as("manager", "0018: a manager sees no other department's tasks (beyond their own)", "deny", (t) => t`select id from public.tasks where project_id <> ${projEng.id} and assignee_id is distinct from ${U.manager}`);
        await as("manager", "0018: a manager doesn't see another department's project", "deny", (t) => t`select id from public.projects where id = ${projDes.id}`);
        await as("manager", "0018: a manager doesn't see another department's comments", "deny", (t) => t`select id from public.task_comments where task_id = ${tDes1.id}`);
        await as("manager", "0018: a manager sees their department's files (storage)", 1, (t) => t`select id from storage.objects where name = ${aEng.object_path}`);
        await as("manager", "0018: a manager comments on a department task", 1, (t) => t`insert into public.task_comments (task_id, author_id, body) values (${tEng1.id}, ${U.manager}, 'Looks good')`);
        await as("manager", "0018: a manager can't comment on another department's task", "deny", (t) => t`insert into public.task_comments (task_id, author_id, body) values (${tDes1.id}, ${U.manager}, 'Hi')`);
        await as("manager", "0018: a manager can't edit a department task's details", "deny", (t) => t`update public.tasks set title = 'Managed' where id = ${tEng1.id}`);
        await code("manager", V6("0018: a manager can't approve a department task", "0024: a manager approves their department's submitted task"), V6("42501", "ok"), async (t) => { await sw(t, "server"); await t`update public.tasks set status = 'in_review' where id = ${tEng1.id}`; await sw(t, "manager"); await t`insert into public.task_reviews (task_id, decision) values (${tEng1.id}, 'approved')`; });
        await as("manager", "0018: a manager sees their department's members", 1, (t) => t`select user_id from public.workspace_members where workspace_id = ${wsA.id} and user_id = ${U.employee}`);
        await as("manager", "0018: a manager doesn't see another department's members", "deny", (t) => t`select user_id from public.workspace_members where user_id in (${U.employee2}, ${U.manager2})`);
        await as("manager", "0018: a manager sees the department's task history", "allow", (t) => t`select id from public.activity_log where task_id = ${tEng1.id}`);
        await as("manager", "0018: a manager doesn't see another department's history", "deny", (t) => t`select id from public.activity_log where task_id = ${tDes1.id} or project_id = ${projDes.id}`);
        await as("manager", "0018: a manager sees the department project's description", 1, (t) => t`select 1 where private.project_description(${projEng.id}) is not null`);

        // Employee (Engineering; one task in Engineering, one in Design)
        await as("employee", "0018: an employee sees only tasks assigned to them", "deny", (t) => t`select id from public.tasks where assignee_id is distinct from ${U.employee}`);
        await as("employee", "0018: an employee sees their tasks in any department", 2, (t) => t`select id from public.tasks where id in (${tEng1.id}, ${tDesMine.id})`);
        await as("employee", "0018: an employee doesn't see unassigned tasks", "deny", (t) => t`select id from public.tasks where id = ${tEngOpen.id}`);
        await as("employee", "0018: an employee sees the projects holding their tasks", 2, (t) => t`select id from public.projects where id in (${projEng.id}, ${projDes.id})`);
        await code("employee", "0018: project descriptions can't be read directly (column hidden)", "42501", (t) => t`select description from public.projects`);
        await as("employee", "0018: an employee doesn't get a project's description", "deny", (t) => t`select 1 where private.project_description(${projEng.id}) is not null`);
        await as("employee", "0018: an employee sees only their own membership", "deny", (t) => t`select user_id from public.workspace_members where user_id <> ${U.employee}`);
        await as("employee", "0018: an employee sees names of people who can see their tasks", 1, (t) => t`select id from public.users where id = ${U.manager2}`);
        await as("employee", "0018: an employee doesn't see unrelated colleagues' names", "deny", (t) => t`select id from public.users where id = ${U.employee2}`);
        await as("employee", "0018: an employee's file stays readable to them (storage)", 1, (t) => t`select id from storage.objects where name = ${aEng.object_path}`);
        await as("employee2", "0018: a colleague can't read it (storage)", "deny", (t) => t`select id from storage.objects where name = ${aEng.object_path}`);
        await as("employee", "0018: mentionable people are those who can see the task", 4, (t) => t`select user_id from private.task_audience(${tEng1.id})`);
        await as("employee", "0018: no audience for a task you can't see", "deny", (t) => t`select user_id from private.task_audience(${tDes1.id})`);
        await code("employee", "0018: employees can't ask who can see a task", "42501", (t) => t`select private.can_see_task(${tDes1.id}, ${U.employee2})`);
        await as("server", "0018: mentioning someone who can't see the task doesn't notify them", 0, async (t) => {
          await sw(t, "employee");
          await t`insert into public.task_comments (task_id, author_id, body) values (${tEng1.id}, ${U.employee}, ${`ping <@${U.employee2}> and <@${U.manager}>`})`;
          await sw(t, "server");
          return t`select id from public.notifications where task_id = ${tEng1.id} and recipient_id = ${U.employee2}`;
        });
        await as("server", "0018: ...while someone who can see it is notified", 1, async (t) => {
          await sw(t, "employee");
          await t`insert into public.task_comments (task_id, author_id, body) values (${tEng1.id}, ${U.employee}, ${`ping <@${U.manager}>`})`;
          await sw(t, "server");
          return t`select id from public.notifications where task_id = ${tEng1.id} and recipient_id = ${U.manager} and type = 'mention'`;
        });

        // Privacy
        await code("employee", "0018: emails can't be read, not even your own row's column", "42501", (t) => t`select email from public.users where id = ${U.employee}`);
        await code("owner", "0018: suspension reasons can't be read", "42501", (t) => t`select suspended_reason from public.workspaces`);
        await code("owner", "0018: ...nor users' suspension reasons", "42501", (t) => t`select suspended_reason from public.users`);
        await as("employee", "0018: you get your own email", 1, (t) => t`select 1 where private.visible_email(${U.employee}) is not null`);
        await as("employee", "0018: an employee doesn't get an admin's email", "deny", (t) => t`select 1 where private.visible_email(${U.admin}) is not null`);
        await as("manager", "0018: a manager doesn't get their department's emails", "deny", (t) => t`select 1 where private.visible_email(${U.employee}) is not null`);
        await as("owner", "0018: the owner gets members' emails", 1, (t) => t`select 1 where private.visible_email(${U.employee2}) is not null`);
        await as("otherOwner", "0018: another workspace's owner doesn't", "deny", (t) => t`select 1 where private.visible_email(${U.employee}) is not null`);

        // Cross-department access (owner/admin only, managers only)
        const grant = (t) => t`insert into public.project_access (project_id, user_id) values (${projDes.id}, ${U.manager})`;
        await as("manager", "0018: an admin grants a Design project to the Engineering manager; they then see its tasks", 2, async (t) => {
          await sw(t, "admin"); await grant(t); await sw(t, "manager");
          return t`select id from public.tasks where project_id = ${projDes.id}`;
        });
        await as("manager", "0018: a manager sees their own grants", 1, async (t) => { await sw(t, "admin"); await grant(t); await sw(t, "manager"); return t`select project_id from public.project_access`; });
        await as("manager", "0018: a granted manager can comment but still can't edit", "deny", async (t) => {
          await sw(t, "admin"); await grant(t); await sw(t, "manager");
          await t`insert into public.task_comments (task_id, author_id, body) values (${tDes1.id}, ${U.manager}, 'Seen')`;
          return t`update public.tasks set due_date = '2030-01-01' where id = ${tDes1.id} returning id`;
        });
        await code("manager", "0018: managers can't grant access", "42501", (t) => grant(t));
        await code("employee", "0018: employees can't grant access", "42501", (t) => grant(t));
        await code("admin", "0018: access goes to managers only", "23514", (t) => t`insert into public.project_access (project_id, user_id) values (${projDes.id}, ${U.employee})`);
        await code("admin", "0018: the database records who granted it (forged values refused)", "42501", (t) => t`insert into public.project_access (project_id, user_id, granted_by) values (${projDes.id}, ${U.manager}, ${U.owner})`);
        await as("manager", "0018: revoking removes the access", "deny", async (t) => {
          await sw(t, "admin"); await grant(t); await t`delete from public.project_access where project_id = ${projDes.id} and user_id = ${U.manager}`; await sw(t, "manager");
          return t`select id from public.tasks where id = ${tDes1.id}`;
        });
        await as("admin", "0018: granting and revoking are recorded", 2, async (t) => {
          await grant(t); await t`delete from public.project_access where project_id = ${projDes.id}`;
          return t`select id from public.activity_log where project_id = ${projDes.id} and action::text in ('project_access_granted', 'project_access_revoked')`;
        });
        await as("manager", "0018: managers don't see grant records in the history", "deny", async (t) => {
          await sw(t, "admin"); await grant(t); await sw(t, "manager");
          return t`select id from public.activity_log where action::text = 'project_access_granted'`;
        });
        await as("server", "0018: removing the manager from the workspace removes their grants", 0, async (t) => {
          await sw(t, "admin"); await grant(t); await sw(t, "server");
          await t`delete from public.workspace_members where workspace_id = ${wsA.id} and user_id = ${U.manager}`;
          return t`select project_id from public.project_access where workspace_id = ${wsA.id}`;
        });

        // Departments change visibility at once
        await as("manager", "0018: moving a manager to Design shows Design's tasks", 2, async (t) => {
          await sw(t, "admin"); await t`update public.workspace_members set department_id = ${deptDes.id} where workspace_id = ${wsA.id} and user_id = ${U.manager}`; await sw(t, "manager");
          return t`select id from public.tasks where project_id = ${projDes.id}`;
        });
        await as("manager", "0018: ...and hides Engineering's", "deny", async (t) => {
          await sw(t, "admin"); await t`update public.workspace_members set department_id = ${deptDes.id} where workspace_id = ${wsA.id} and user_id = ${U.manager}`; await sw(t, "manager");
          return t`select id from public.tasks where id = ${tEng2.id}`;
        });
        await as("manager", "0018: deleting a department leaves its projects to owners/admins", "deny", async (t) => {
          await sw(t, "admin"); await t`delete from public.departments where id = ${deptA.id}`; await sw(t, "manager");
          return t`select id from public.projects where id = ${projEng.id}`;
        });
        await as("admin", "0018: changing a project's department is recorded", 1, async (t) => {
          await t`update public.projects set department_id = ${deptDes.id} where id = ${projA.id}`;
          return t`select id from public.activity_log where project_id = ${projA.id} and action::text = 'project_department_changed'`;
        });
        await code("manager", "0018: only owners/admins set a project's department", "42501", async (t) => {
          const r = await t`update public.projects set department_id = ${deptA.id} where id = ${projDes.id} returning id`;
          if (r.length === 0) throw Object.assign(new Error("no rows"), { code: "42501" });
        });
        await as("admin", "0018: an admin creates a task and gets it back (RETURNING)", 1, (t) => t`insert into public.tasks (project_id, title, reporter_id) values (${projEng.id}, 'New', ${U.admin}) returning id`);

        // Approved (Done) work is locked
        const approveEng = async (t) => {
          await sw(t, "server"); await t`update public.tasks set status = 'in_review' where id = ${tEng1.id}`;
          await sw(t, "admin"); await t`insert into public.task_reviews (task_id, decision) values (${tEng1.id}, 'approved')`;
        };
        await as("employee", "0018: on a Done task, the assignee can't edit their comment", "deny", async (t) => { await approveEng(t); await sw(t, "employee"); return t`update public.task_comments set body = 'changed' where id = ${cEng.id}`; });
        await as("employee", "0018: ...nor delete it", "deny", async (t) => { await approveEng(t); await sw(t, "employee"); return t`delete from public.task_comments where id = ${cEng.id}`; });
        await as("admin", "0018: ...nor can an admin delete it", "deny", async (t) => { await approveEng(t); return t`delete from public.task_comments where id = ${cEng.id}`; });
        await as("employee", "0018: new comments are still allowed on a Done task", 1, async (t) => { await approveEng(t); await sw(t, "employee"); return t`insert into public.task_comments (task_id, author_id, body) values (${tEng1.id}, ${U.employee}, 'Thanks')`; });
        await as("employee", "0018: checklist ticks are locked on a Done task", "deny", async (t) => { await approveEng(t); await sw(t, "employee"); return t`update public.task_checklist_items set is_done = true where id = ${ciEng.id}`; });
        await as("admin", "0018: ...and the admin can't change the checklist either", "deny", async (t) => { await approveEng(t); return t`delete from public.task_checklist_items where id = ${ciEng.id}`; });
        await code("employee", "0018: no new files on a Done task", "42501", async (t) => { await approveEng(t); await sw(t, "employee"); await t`insert into public.task_attachments (task_id, file_name, content_type, size_bytes, uploaded_by) values (${tEng1.id}, 'late.pdf', 'application/pdf', 10, ${U.employee})`; });
        await as("employee", "0018: files of a Done task can't be deleted", "deny", async (t) => { await approveEng(t); await sw(t, "employee"); return t`delete from public.task_attachments where id = ${aEng.id}`; });
        await as("admin", "0018: ...not even from storage by an admin", "deny", async (t) => { await approveEng(t); return t`delete from storage.objects where name = ${aEng.object_path}`; });
        await as("employee", "0018: reopening unlocks the work", 1, async (t) => {
          await approveEng(t); await t`insert into public.task_reviews (task_id, decision, note) values (${tEng1.id}, 'reopened', 'One more fix')`;
          await sw(t, "employee"); return t`update public.task_comments set body = 'Updated' where id = ${cEng.id}`;
        });
        await as("employee", "0018: after changes are requested, the assignee updates and resubmits", 1, async (t) => {
          await sw(t, "server"); await t`update public.tasks set status = 'in_review' where id = ${tEng1.id}`;
          await sw(t, "admin"); await t`insert into public.task_reviews (task_id, decision, note) values (${tEng1.id}, 'rejected', 'Add the test results')`;
          await sw(t, "employee");
          await t`update public.task_checklist_items set is_done = true where id = ${ciEng.id}`;
          await t`insert into public.task_comments (task_id, author_id, body) values (${tEng1.id}, ${U.employee}, 'Results attached')`;
          return t`update public.tasks set status = 'in_review' where id = ${tEng1.id} returning id`;
        });
        await as("employee", "0018: ...but still can't change the task's details", "deny", async (t) => {
          await sw(t, "server"); await t`update public.tasks set status = 'in_progress' where id = ${tEng1.id}`; await sw(t, "employee");
          return t`update public.tasks set due_date = '2030-01-01', title = 'Mine now' where id = ${tEng1.id} returning id`;
        });

        // ---------- 0024: managers review their department; submitted work is locked ----------
        if (v6) {
          // Submitted by the assignee (as the app does it), then act as `who`.
          const submitted = async (t, id, assignee, who) => {
            await sw(t, "server"); await t`update public.tasks set status = 'in_progress' where id = ${id} and status <> 'in_progress'`;
            await sw(t, assignee); await t`update public.tasks set status = 'in_review' where id = ${id}`;
            await sw(t, who);
          };
          const decide = (t, id, decision, note = null, to = null) =>
            t`insert into public.task_reviews (task_id, decision, note, return_to) values (${id}, ${decision}, ${note}, ${to}) returning id`;
          const status = (t, id) => t`select status, completed_at from public.tasks where id = ${id}`;
          const is = async (t, id, want) => { const [r] = await status(t, id); if (r?.status !== want) throw new Error(`status is ${r?.status}, wanted ${want}`); return { count: 1 }; };
          const E = tEng1.id;

          // Approve and send back
          await as("manager", "0024: approving moves the task to Done with a completion time", 1, async (t) => {
            await submitted(t, E, "employee", "manager"); await decide(t, E, "approved", "Good");
            return t`select id from public.tasks where id = ${E} and status = 'done' and completed_at is not null`;
          });
          await as("manager", "0024: requesting changes returns it to In progress by default", 1, async (t) => { await submitted(t, E, "employee", "manager"); await decide(t, E, "rejected", "Add the results"); return is(t, E, "in_progress"); });
          await as("manager", "0024: ...or to In progress when chosen", 1, async (t) => { await submitted(t, E, "employee", "manager"); await decide(t, E, "rejected", "Add the results", "in_progress"); return is(t, E, "in_progress"); });
          await as("manager", "0024: ...or to To do when chosen", 1, async (t) => { await submitted(t, E, "employee", "manager"); await decide(t, E, "rejected", "Start again", "todo"); return is(t, E, "todo"); });
          await as("admin", "0024: an admin can return it to To do as well", 1, async (t) => { await submitted(t, E, "employee", "admin"); await decide(t, E, "rejected", "Start again", "todo"); return is(t, E, "todo"); });
          await as("owner", "0024: the owner too", 1, async (t) => { await submitted(t, E, "employee", "owner"); await decide(t, E, "rejected", "Start again", "todo"); return is(t, E, "todo"); });
          await code("manager", "0024: a manager's feedback is required", "23514", async (t) => { await submitted(t, E, "employee", "manager"); await decide(t, E, "rejected"); });
          await code("manager", "0024: work can't be returned to another status", "23514", async (t) => { await submitted(t, E, "employee", "manager"); await decide(t, E, "rejected", "No good", "cancelled"); });
          await code("manager", "0024: an approval can't carry a return status", "23514", async (t) => { await submitted(t, E, "employee", "manager"); await decide(t, E, "approved", null, "todo"); });
          await code("manager", "0024: only submitted work can be approved", "23514", (t) => decide(t, E, "approved"));
          await code("manager", "0024: a second decision is refused", "23514", async (t) => { await submitted(t, E, "employee", "manager"); await decide(t, E, "approved"); await decide(t, E, "rejected", "Changed my mind"); });
          await as("employee", "0024: the assignee is told who decided, with the feedback", 1, async (t) => {
            await submitted(t, E, "employee", "manager"); await decide(t, E, "rejected", "Add the results"); await sw(t, "employee");
            return t`select n.id from public.notifications n join public.task_reviews r on r.id = n.review_id
                     where n.recipient_id = ${U.employee} and n.task_id = ${E} and n.type::text = 'task_rejected' and n.actor_id = ${U.manager} and r.note = 'Add the results'`;
          });

          // Where a manager's authority ends
          await code("manager", "0024: a manager can't review another department's task", "23503", async (t) => { await submitted(t, tDes1.id, "employee2", "manager"); await decide(t, tDes1.id, "approved"); });
          await as("manager", "0024: a manager with access to another department's project sees its submitted task", 1, async (t) => { await sw(t, "admin"); await grant(t); await submitted(t, tDes1.id, "employee2", "manager"); return t`select id from public.tasks where id = ${tDes1.id}`; });
          await code("manager", "0024: ...but can't approve it", "42501", async (t) => { await sw(t, "admin"); await grant(t); await submitted(t, tDes1.id, "employee2", "manager"); await decide(t, tDes1.id, "approved"); });
          await code("manager", "0024: ...nor send it back", "42501", async (t) => { await sw(t, "admin"); await grant(t); await submitted(t, tDes1.id, "employee2", "manager"); await decide(t, tDes1.id, "rejected", "Not mine to judge"); });
          await as("manager", "0024: ...and it isn't in their review queue", "deny", async (t) => { await sw(t, "admin"); await grant(t); await submitted(t, tDes1.id, "employee2", "manager"); return t`select id from private.my_reviewable_task_ids() as id where id = ${tDes1.id}`; });
          const own = (await tx`insert into public.tasks (project_id, title, assignee_id, reporter_id) values (${projEng.id}, 'Eng: manager', ${U.manager}, ${U.admin}) returning id`)[0];
          await code("manager", "0024: a manager can't approve their own task", "42501", async (t) => { await submitted(t, own.id, "manager", "manager"); await decide(t, own.id, "approved"); });
          await code("manager", "0024: ...nor send it back to themselves", "42501", async (t) => { await submitted(t, own.id, "manager", "manager"); await decide(t, own.id, "rejected", "Let me redo it"); });
          await as("manager", "0024: ...nor withdraw it", "deny", async (t) => { await submitted(t, own.id, "manager", "manager"); return t`update public.tasks set status = 'in_progress' where id = ${own.id} returning id`; });
          await code("manager", "0024: ...nor approve work they submitted after it's reassigned", "42501", async (t) => {
            await submitted(t, own.id, "manager", "admin"); await t`update public.tasks set assignee_id = ${U.employee} where id = ${own.id}`; await sw(t, "manager"); await decide(t, own.id, "approved");
          });
          await as("admin", "0024: an owner or admin reviews a manager's task", 1, async (t) => { await submitted(t, own.id, "manager", "admin"); await decide(t, own.id, "approved"); return is(t, own.id, "done"); });
          await code("manager", "0024: a project without a department is reviewed by owners and admins only", "42501", async (t) => {
            await sw(t, "server"); await t`update public.projects set department_id = null where id = ${projEng.id}`; await t`insert into public.project_access (project_id, user_id, workspace_id) values (${projEng.id}, ${U.manager}, ${wsA.id})`;
            await submitted(t, E, "employee", "manager"); await decide(t, E, "approved");
          });
          await code("manager", "0024: a manager without a department reviews nothing", "42501", async (t) => {
            await sw(t, "server"); await t`update public.projects set department_id = null where id = ${projEng.id}`; await t`update public.workspace_members set department_id = null where user_id = ${U.manager}`; await t`insert into public.project_access (project_id, user_id, workspace_id) values (${projEng.id}, ${U.manager}, ${wsA.id})`;
            await submitted(t, E, "employee", "manager"); await decide(t, E, "approved");
          });
          await code("manager", "0024: moving a manager to another department ends their authority", "23503", async (t) => { await submitted(t, E, "employee", "admin"); await t`update public.workspace_members set department_id = ${deptDes.id} where workspace_id = ${wsA.id} and user_id = ${U.manager}`; await sw(t, "manager"); await decide(t, E, "approved"); });
          await code("manager", "0024: a suspended manager can't review", "23503", async (t) => { await submitted(t, E, "employee", "server"); await t`update public.workspace_members set status = 'suspended' where workspace_id = ${wsA.id} and user_id = ${U.manager}`; await sw(t, "manager"); await decide(t, E, "approved"); });
          await code("manager", "0024: a manager can't reopen a completed task", "42501", async (t) => { await submitted(t, E, "employee", "manager"); await decide(t, E, "approved"); await decide(t, E, "reopened"); });
          await as("manager", "0024: a manager can't set Done directly", "deny", async (t) => { await submitted(t, E, "employee", "manager"); return t`update public.tasks set status = 'done' where id = ${E} returning id`; });
          await as("manager", "0024: ...nor move or edit a department task, even right after reviewing it", "deny", async (t) => { await submitted(t, E, "employee", "manager"); await decide(t, E, "rejected", "Add the results"); return t`update public.tasks set title = 'Mine', status = 'todo' where id = ${E} returning id`; });
          await code("manager", "0024: the reviewer can't be forged", "42501", async (t) => { await submitted(t, E, "employee", "manager"); await t`insert into public.task_reviews (task_id, decision, reviewer_id) values (${E}, 'approved', ${U.admin})`; });
          await code("employee", "0024: an employee of the department still can't review", "42501", async (t) => { await submitted(t, E, "employee", "employee"); await decide(t, E, "approved"); });
          await code("manager", "0024: nobody can ask who reviews a task", "42501", (t) => t`select private.is_department_reviewer(${E}, ${U.employee})`);
          await as("manager", "0024: the review queue holds the department's submitted work", 1, async (t) => { await submitted(t, E, "employee", "manager"); return t`select id from private.my_reviewable_task_ids() as id`; });
          await as("employee", "0024: an employee's review queue is empty", "deny", async (t) => { await submitted(t, E, "employee", "employee"); return t`select id from private.my_reviewable_task_ids() as id`; });
          await as("admin", "0024: an admin's queue spans departments", 2, async (t) => { await submitted(t, E, "employee", "admin"); await submitted(t, tDes1.id, "employee2", "admin"); return t`select id from private.my_reviewable_task_ids() as id where id in (${E}, ${tDes1.id})`; });

          // 0026: owners' and admins' work is reviewed by owners and admins only
          const [{ v26 }] = await tx`select coalesce((select prosrc like '%am.role IN%' from pg_proc where oid = to_regprocedure('private.is_department_reviewer(uuid,uuid)')), false) as v26`;
          if (v26) {
            for (const [who, other] of [["admin", "owner"], ["owner", "admin"]]) {
              const top = (await tx`insert into public.tasks (project_id, title, assignee_id, reporter_id) values (${projEng.id}, ${"Eng: " + who}, ${U[who]}, ${U[who]}) returning id`)[0];
              await as("manager", `0026: a manager still sees the ${who}'s submitted task`, 1, async (t) => { await submitted(t, top.id, who, "manager"); return t`select id from public.tasks where id = ${top.id}`; });
              await code("manager", `0026: ...but can't approve it (${who})`, "42501", async (t) => { await submitted(t, top.id, who, "manager"); await decide(t, top.id, "approved"); });
              await code("manager", `0026: ...nor send it back (${who})`, "42501", async (t) => { await submitted(t, top.id, who, "manager"); await decide(t, top.id, "rejected", "Please redo this"); });
              await as("manager", `0026: ...nor change its status directly (${who})`, "deny", async (t) => { await submitted(t, top.id, who, "manager"); return t`update public.tasks set status = 'done' where id = ${top.id} returning id`; });
              await as("manager", `0026: ...and it isn't in their review queue (${who})`, "deny", async (t) => { await submitted(t, top.id, who, "manager"); return t`select id from private.my_reviewable_task_ids() as id where id = ${top.id}`; });
              await as("server", `0026: ...nor are they told about it (${who})`, 1, async (t) => {
                await submitted(t, top.id, who, "server");
                const n = await t`select 1 from public.notifications where task_id = ${top.id} and recipient_id = ${U.manager} and type::text = 'task_submitted'`;
                if (n.length) throw new Error("the manager was told");
                return { count: 1 };
              });
              await as(other, `0026: the ${other} approves the ${who}'s task`, 1, async (t) => { await submitted(t, top.id, who, other); await decide(t, top.id, "approved"); return is(t, top.id, "done"); });
              await as(other, `0026: the ${other} sends back the ${who}'s task`, 1, async (t) => { await submitted(t, top.id, who, other); await decide(t, top.id, "rejected", "Add the source"); return is(t, top.id, "in_progress"); });
              await code(who, `0026: the ${who} still can't approve their own`, "42501", async (t) => { await submitted(t, top.id, who, who); await decide(t, top.id, "approved"); });
            }
            await code("manager", "0026: the current role counts: promoted after submitting", "42501", async (t) => { await submitted(t, E, "employee", "server"); await t`update public.workspace_members set role = 'admin' where workspace_id = ${wsA.id} and user_id = ${U.employee}`; await sw(t, "manager"); await decide(t, E, "approved"); });
            await as("manager", "0026: another manager's work in the department can still be reviewed", 1, async (t) => {
              await submitted(t, E, "employee", "server"); await t`update public.workspace_members set role = 'manager' where workspace_id = ${wsA.id} and user_id = ${U.employee}`;
              await sw(t, "manager"); await decide(t, E, "approved"); return is(t, E, "done");
            });
          }

          // Who is told
          const told = (t, id) => t`select recipient_id from public.notifications where task_id = ${id} and type::text = 'task_submitted'`;
          const toldAre = async (t, id, who) => { const got = (await told(t, id)).map((r) => Object.keys(U).find((k) => U[k] === r.recipient_id)).sort().join(); if (got !== [...who].sort().join()) throw new Error(`told: ${got}`); return { count: 1 }; };
          await as("server", "0024: submitting tells the reporter (an admin) and the department's manager, nobody else", 1, async (t) => { await submitted(t, E, "employee", "server"); return toldAre(t, E, ["admin", "manager"]); });
          await as("server", "0024: a manager with only granted access isn't told", 1, async (t) => { await sw(t, "admin"); await grant(t); await submitted(t, tDes1.id, "employee2", "server"); return toldAre(t, tDes1.id, ["admin", "manager2"]); });
          await as("server", "0024: a manager isn't told about their own submission", 1, async (t) => { await submitted(t, own.id, "manager", "server"); return toldAre(t, own.id, ["admin"]); });

          // The submission lock
          const tick = (t, done) => t`update public.task_checklist_items set is_done = ${done} where id = ${ciEng.id} returning id`;
          const addFile = (t, who) => t`insert into public.task_attachments (task_id, file_name, content_type, size_bytes, uploaded_by) values (${E}, 'more.pdf', 'application/pdf', 100, ${U[who]}) returning id, object_path`;
          for (const to of ["in_progress", "todo", "done", "cancelled"]) {
            await as("employee", `0024: the assignee can't move submitted work to ${to}`, "deny", async (t) => { await submitted(t, E, "employee", "employee"); return t`update public.tasks set status = ${to} where id = ${E} returning id`; });
          }
          await as("employee", "0024: the assignee ticks the checklist before submitting", 1, async (t) => tick(t, true));
          await as("employee", "0024: the checklist is locked while in review", "deny", async (t) => { await submitted(t, E, "employee", "employee"); return tick(t, true); });
          await code("employee", "0024: files can't be added while in review", "42501", async (t) => { await submitted(t, E, "employee", "employee"); await addFile(t, "employee"); });
          await as("employee", "0024: files can't be deleted while in review", "deny", async (t) => { await submitted(t, E, "employee", "employee"); return t`delete from public.task_attachments where id = ${aEng.id} returning id`; });
          await as("employee", "0024: ...nor from storage directly", "deny", async (t) => { await submitted(t, E, "employee", "employee"); return t`delete from storage.objects where name = ${aEng.object_path} returning id`; });
          await as("employee", "0024: ...but they can still be opened", 1, async (t) => { await submitted(t, E, "employee", "employee"); return t`select id from storage.objects where name = ${aEng.object_path}`; });
          const lateUpload = async (t, submit) => {
            await sw(t, "employee"); const [f] = await addFile(t, "employee");
            await t`insert into storage.objects (bucket_id, name, owner, metadata) values ('task-attachments', ${f.object_path}, ${U.employee}, '{"size":100,"mimetype":"application/pdf"}')`;
            if (submit) await submitted(t, E, "employee", "employee");
            return t`select 1 where private.finish_attachment(${f.id})`;
          };
          await as("employee", "0024: an upload finishes normally before submitting", 1, (t) => lateUpload(t, false));
          await as("employee", "0024: an upload started earlier can't be finished after submitting", "deny", (t) => lateUpload(t, true));
          await as("employee", "0024: the assignee can still comment while in review", 1, async (t) => { await submitted(t, E, "employee", "employee"); return t`insert into public.task_comments (task_id, author_id, body) values (${E}, ${U.employee}, 'Any news?') returning id`; });
          await as("manager", "0024: a manager's own checklist and files lock the same way", "deny", async (t) => {
            await sw(t, "server"); const [i] = await t`insert into public.task_checklist_items (task_id, body) values (${own.id}, 'Mine') returning id`;
            await submitted(t, own.id, "manager", "manager"); return t`update public.task_checklist_items set is_done = true where id = ${i.id} returning id`;
          });
          await as("manager", "0024: reviewing doesn't let a manager change the checklist", "deny", async (t) => { await submitted(t, E, "employee", "manager"); return tick(t, true); });
          for (const to of ["in_progress", "todo"]) {
            await as("employee", `0024: returning it to ${to} unlocks checklist and files, and it can be resubmitted`, 1, async (t) => {
              await submitted(t, E, "employee", "manager"); await decide(t, E, "rejected", "Add the results", to); await sw(t, "employee");
              if ((await tick(t, true)).length !== 1) throw new Error("checklist still locked");
              await addFile(t, "employee");
              if ((await t`delete from public.task_attachments where id = ${aEng.id} returning id`).length !== 1) throw new Error("files still locked");
              if (to === "todo") await t`update public.tasks set status = 'in_progress' where id = ${E}`;
              return t`update public.tasks set status = 'in_review' where id = ${E} returning id`;
            });
          }

          // Owners and admins keep what they had
          for (const who of ["owner", "admin"]) {
            await as(who, `0024: ${who}: checklist still editable while in review`, 1, async (t) => { await submitted(t, E, "employee", who); return tick(t, true); });
            await as(who, `0024: ${who}: can still add a file while in review`, 1, async (t) => { await submitted(t, E, "employee", who); return addFile(t, who); });
            await as(who, `0024: ${who}: can still delete a file while in review`, 1, async (t) => { await submitted(t, E, "employee", who); return t`delete from public.task_attachments where id = ${aEng.id} returning id`; });
            await as(who, `0024: ${who}: can still cancel submitted work`, 1, async (t) => { await submitted(t, E, "employee", who); return t`update public.tasks set status = 'cancelled' where id = ${E} returning id`; });
            await code(who, `0024: ${who}: still can't return work without feedback`, "42501", async (t) => { await submitted(t, E, "employee", who); await t`update public.tasks set status = 'todo' where id = ${E}`; });
            await as(who, `0024: ${who}: still withdraws their own submission`, 1, async (t) => {
              await sw(t, "server"); const [m] = await t`insert into public.tasks (project_id, title, assignee_id, reporter_id) values (${projEng.id}, 'Own', ${U[who]}, ${U.admin}) returning id`;
              await submitted(t, m.id, who, who); return t`update public.tasks set status = 'in_progress' where id = ${m.id} returning id`;
            });
            await as(who, `0024: ${who}: still reopens a task a manager approved`, 1, async (t) => { await submitted(t, E, "employee", "manager"); await decide(t, E, "approved"); await sw(t, who); await decide(t, E, "reopened", "One more fix"); return is(t, E, "in_progress"); });
          }
          await code("admin", "0024: saved decisions still can't be changed (return status included)", "42501", async (t) => { await submitted(t, E, "employee", "admin"); await decide(t, E, "rejected", "Add the results"); await sw(t, "server"); await t`update public.task_reviews set return_to = 'todo' where task_id = ${E}`; });
        } else {
          console.log("(0024 department reviewers not present: its cases are skipped)\n");
        }
      } else {
        console.log("(0018 department visibility not present: its cases are skipped)\n");
      }

      throw ROLLBACK; // always discard everything
    })
    .catch((e) => {
      if (e !== ROLLBACK) throw e;
    });
}

main()
  .then(() => {
    const failed = results.filter((r) => !r.pass);
    for (const r of results) {
      console.log(`${r.pass ? "PASS" : "FAIL"}  [${r.who}] ${r.name}${r.pass ? "" : `  (expected ${r.expect}, got ${r.got})`}`);
    }
    console.log(`\n${results.length - failed.length}/${results.length} passed`);
    process.exitCode = failed.length ? 1 : 0;
  })
  .catch((e) => {
    console.error("Test run failed:", e.code ?? "", e.message);
    process.exitCode = 1;
  })
  .finally(() => sql.end({ timeout: 5 }));
