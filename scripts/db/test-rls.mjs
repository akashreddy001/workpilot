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
  const dryRunIdx = process.argv.indexOf("--dry-run");
  const dryRunFile = dryRunIdx > -1 ? process.argv[dryRunIdx + 1] : null;

  await sql
    .begin(async (tx) => {
      if (dryRunFile) {
        const statements = readFileSync(dryRunFile, "utf8")
          .split("--> statement-breakpoint")
          .map((s) => s.trim())
          .filter(Boolean);
        for (const s of statements) await tx.unsafe(s);
        console.log(`(dry run: ${dryRunFile}, ${statements.length} statements, rolled back at the end)\n`);
      }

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

      const [projA] = await tx`insert into public.projects (workspace_id, key, name) values (${wsA.id}, 'A', 'Project A') returning id`;
      const [projB] = await tx`insert into public.projects (workspace_id, key, name) values (${wsB.id}, 'B', 'Project B') returning id`;
      const [taskMine] = await tx`insert into public.tasks (project_id, number, title, assignee_id, reporter_id) values (${projA.id}, 1, 'Mine', ${U.employee}, ${U.admin}) returning id`;
      const [taskOthers] = await tx`insert into public.tasks (project_id, number, title, assignee_id, reporter_id) values (${projA.id}, 2, 'Others', ${U.employee2}, ${U.admin}) returning id`;
      const [taskOpen] = await tx`insert into public.tasks (project_id, number, title, reporter_id) values (${projA.id}, 3, 'Unassigned', ${U.admin}) returning id`;
      const [taskB] = await tx`insert into public.tasks (project_id, number, title, reporter_id) values (${projB.id}, 1, 'B task', ${U.otherOwner}) returning id`;
      const [commentEmp2] = await tx`insert into public.task_comments (task_id, author_id, body) values (${taskOthers.id}, ${U.employee2}, 'hi') returning id`;
      const [commentB] = await tx`insert into public.task_comments (task_id, author_id, body) values (${taskB.id}, ${U.otherOwner}, 'secret') returning id`;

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
      await as(null, "anon cannot read workspaces", "deny", (t) => t`select * from public.workspaces`);
      await as(null, "anon cannot read tasks", "deny", (t) => t`select * from public.tasks`);
      await as(null, "anon cannot call my_role", "deny", (t) => t`select private.my_role(${wsA.id})`);

      // ---------- Workspace isolation ----------
      await as("employee", "employee sees only own workspace", 1, (t) => t`select * from public.workspaces`);
      await as("employee", "employee cannot see workspace B projects", "deny", (t) => t`select * from public.projects where id = ${projB.id}`);
      await as("employee", "employee cannot see workspace B tasks", "deny", (t) => t`select * from public.tasks where id = ${taskB.id}`);
      await as("employee", "employee cannot see workspace B comments", "deny", (t) => t`select * from public.task_comments where id = ${commentB.id}`);
      await as("employee", "employee cannot see workspace B members", "deny", (t) => t`select * from public.workspace_members where workspace_id = ${wsB.id}`);
      await as("employee", "employee sees colleagues' profiles", "allow", (t) => t`select * from public.users where id = ${U.admin}`);
      await as("employee", "employee cannot see outsider's profile", "deny", (t) => t`select * from public.users where id = ${U.outsider}`);
      await as("outsider", "user with no workspace sees nothing", "deny", (t) => t`select * from public.workspaces`);
      await as("otherOwner", "owner of B cannot read A's tasks", "deny", (t) => t`select * from public.tasks where project_id = ${projA.id}`);
      await as("otherOwner", "owner of B cannot add themselves to A", "deny", (t) => t`insert into public.workspace_members (workspace_id, user_id, role) values (${wsA.id}, ${U.otherOwner}, 'owner')`);
      await as("otherOwner", "owner of B cannot create a project in A", "deny", (t) => t`insert into public.projects (workspace_id, key, name) values (${wsA.id}, 'X', 'Intrusion')`);
      await as("suspended", "suspended member sees no workspace", "deny", (t) => t`select * from public.workspaces`);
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
      await as("manager", "manager can create project", 1, (t) => t`insert into public.projects (workspace_id, key, name) values (${wsA.id}, 'M', 'Mgr')`);
      await as("manager", "manager cannot delete project", "deny", (t) => t`delete from public.projects where id = ${projA.id}`);
      await as("manager", "manager cannot move project to workspace B", "deny", (t) => t`update public.projects set workspace_id = ${wsB.id} where id = ${projA.id}`);
      await as("admin", "admin can delete project", 1, (t) => t`delete from public.projects where id = ${projA.id}`);

      // ---------- Tasks ----------
      await as("employee", "employee can update own task", 1, (t) => t`update public.tasks set status = 'in_progress' where id = ${taskMine.id}`);
      await as("employee", "employee cannot update someone else's task", "deny", (t) => t`update public.tasks set status = 'done' where id = ${taskOthers.id}`);
      await as("employee", "employee can take an unassigned task", 1, (t) => t`update public.tasks set assignee_id = ${U.employee} where id = ${taskOpen.id}`);
      await as("employee", "employee cannot edit an unassigned task without taking it", "deny", (t) => t`update public.tasks set title = 'Edited' where id = ${taskOpen.id}`);
      await as("employee", "employee cannot assign an unassigned task to a colleague", "deny", (t) => t`update public.tasks set assignee_id = ${U.employee2} where id = ${taskOpen.id}`);
      await as("employee", "employee cannot reassign own task to a colleague", "deny", (t) => t`update public.tasks set assignee_id = ${U.employee2} where id = ${taskMine.id}`);
      await as("employee", "employee cannot move task to workspace B project", "deny", (t) => t`update public.tasks set project_id = ${projB.id} where id = ${taskMine.id}`);
      await as("employee", "employee can create a task as reporter", 1, (t) => t`insert into public.tasks (project_id, number, title, reporter_id) values (${projA.id}, 10, 'New', ${U.employee})`);
      await as("employee", "employee cannot create a task as someone else", "deny", (t) => t`insert into public.tasks (project_id, number, title, reporter_id) values (${projA.id}, 11, 'Forged', ${U.admin})`);
      await as("employee", "employee cannot create a task assigned to a colleague", "deny", (t) => t`insert into public.tasks (project_id, number, title, reporter_id, assignee_id) values (${projA.id}, 12, 'Push', ${U.employee}, ${U.employee2})`);
      await as("employee", "employee cannot delete a task", "deny", (t) => t`delete from public.tasks where id = ${taskMine.id}`);
      await as("manager", "manager can reassign any task", 1, (t) => t`update public.tasks set assignee_id = ${U.employee} where id = ${taskOthers.id}`);
      await as("manager", "manager cannot delete a task", "deny", (t) => t`delete from public.tasks where id = ${taskOthers.id}`);
      await as("admin", "admin can delete a task", 1, (t) => t`delete from public.tasks where id = ${taskOthers.id}`);

      // ---------- Comments ----------
      await as("employee", "employee can comment as self", 1, (t) => t`insert into public.task_comments (task_id, author_id, body) values (${taskOthers.id}, ${U.employee}, 'ok')`);
      await as("employee", "employee cannot comment as someone else", "deny", (t) => t`insert into public.task_comments (task_id, author_id, body) values (${taskOthers.id}, ${U.employee2}, 'forged')`);
      await as("employee", "employee cannot edit a colleague's comment", "deny", (t) => t`update public.task_comments set body = 'edited' where id = ${commentEmp2.id}`);
      await as("employee", "employee cannot delete a colleague's comment", "deny", (t) => t`delete from public.task_comments where id = ${commentEmp2.id}`);
      await as("employee2", "author can edit own comment", 1, (t) => t`update public.task_comments set body = 'edited' where id = ${commentEmp2.id}`);
      await as("admin", "admin can delete any comment", 1, (t) => t`delete from public.task_comments where id = ${commentEmp2.id}`);
      await as("employee", "employee cannot comment on workspace B task", "deny", (t) => t`insert into public.task_comments (task_id, author_id, body) values (${taskB.id}, ${U.employee}, 'x')`);

      // ---------- Profiles ----------
      await as("employee", "employee can edit own name", 1, (t) => t`update public.users set name = 'Me' where id = ${U.employee}`);
      await as("employee", "employee cannot edit a colleague's name", "deny", (t) => t`update public.users set name = 'Hacked' where id = ${U.employee2}`);
      await as("employee", "employee cannot change own email via API", "deny", (t) => t`update public.users set email = 'x@y.z' where id = ${U.employee}`);

      // ---------- Super Admin & suspensions (API side) ----------
      await as("superAdmin", "Super Admin has no API bypass (not a member of A)", "deny", (t) => t`select * from public.workspaces where id = ${wsA.id}`);
      await as("superAdmin", "Super Admin can't read tasks via API", "deny", (t) => t`select * from public.tasks`);
      await as("employee", "users can't read the Super Admin list", "deny", (t) => t`select * from public.platform_admins`);
      await as("owner", "users can't make themselves Super Admin", "deny", (t) => t`insert into public.platform_admins (user_id, granted_by) values (${U.owner}, 'me')`);
      await as("superAdmin", "even Super Admins can't read the audit log via API", "deny", (t) => t`select * from public.admin_audit_log`);
      await as("owner", "users can't write to the audit log", "deny", (t) => t`insert into public.admin_audit_log (actor_id, actor_email, action) values (${U.owner}, 'x', 'fake')`);
      await as("owner", "workspace owner can't un-suspend or suspend workspace", "deny", (t) => t`update public.workspaces set suspended_at = null where id = ${wsA.id}`);
      await as("frozenOwner", "owner of a suspended workspace sees nothing", "deny", (t) => t`select * from public.workspaces where id = ${wsC.id}`);
      await as("frozenOwner", "owner of a suspended workspace can't rename it", "deny", (t) => t`update public.workspaces set name = 'x' where id = ${wsC.id}`);
      await as("bannedUser", "platform-suspended user sees nothing", "deny", (t) => t`select * from public.workspaces`);
      await as("bannedUser", "platform-suspended admin can't change roles", "deny", (t) => t`update public.workspace_members set role = 'admin' where user_id = ${U.employee} and workspace_id = ${wsA.id}`);
      await as("bannedUser", "suspended user can't un-suspend themselves", "deny", (t) => t`update public.users set suspended_at = null where id = ${U.bannedUser}`);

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
      await server("ownership recovery: Super Admin promotes a member to owner", "allow", () =>
        tx`update public.workspace_members set role = 'owner' where workspace_id = ${wsA.id} and user_id = ${U.admin}`);
      await server("Super Admin can suspend a workspace", "allow", () =>
        tx`update public.workspaces set suspended_at = now(), suspended_reason = 'abuse' where id = ${wsB.id}`);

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
