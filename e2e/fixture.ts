import { expect, type Locator } from "@playwright/test";
// Test data for the end-to-end run, created straight in the database and
// removed afterwards. Everything is marked "e2e-<run>" so clean-up can never
// touch real data.
import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync, writeFileSync, mkdirSync, rmSync } from "node:fs";
import path from "node:path";

import { config } from "dotenv";
import postgres from "postgres";

config({ path: path.join(__dirname, "..", ".env.local"), quiet: true });

export const STATE_FILE = path.join(__dirname, ".auth", "fixture.json");

export type Fixture = {
  run: string;
  password: string;
  workspaceSlug: string;
  owner: { id: string; email: string; name: string };
  /** Workspace admin and manager, for role checks (Stage 12). */
  admin: { id: string; email: string; name: string };
  manager: { id: string; email: string; name: string };
  employee: { id: string; email: string; name: string };
  /** Signed up but invited nowhere: must not be able to create a workspace (F1). */
  newcomer: { id: string; email: string; name: string };
  /** Not in any workspace; accepts an invitation during the run. */
  invitee: { id: string; email: string; name: string };
  /** Platform Super Admin (platform_admins), in no workspace. */
  superadmin: { id: string; email: string; name: string };
  /** An employee with a very long email address (layout overflow checks). */
  longmail: { id: string; email: string; name: string };
  /** A second owner, who steps down to admin during the run. */
  coowner: { id: string; email: string; name: string };
  /** An employee who leaves the workspace during the run. */
  leaver: { id: string; email: string; name: string };
  /** Signed up but never opened the confirmation email. */
  unconfirmed: { id: string; email: string; name: string };
  projectId: string;
  taskId: string; // assigned to the employee, reported by the owner
  taskKey: string;
  /** Review workflow (0015): assigned to the employee, reported by the owner. */
  reviewTaskId: string;
  reviewTaskKey: string;
  /** Phase 3: a second department's project, invisible to the Delivery manager until granted. */
  otherProjectId: string;
  /** Assigned to the admin and already In review: the admin can't review it. */
  adminTaskId: string;
  managerReviewTaskId: string;
  panelProjectId: string;
  panelTaskId: string;
  sharedReviewTaskId: string;
  /** The Today page's own small workspace, so its counts stay known. */
  today: { owner: { email: string }; manager: { email: string }; employee: { email: string } };
  /** A small workspace for the Inbox tests. */
  inbox: { manager: { email: string }; employee: { email: string }; chairsId: string };
  /** A small workspace for Projects, Team, quick create and search. */
  work: { owner: { email: string }; manager: { email: string }; employee: { id: string; email: string }; portalId: string; recordsId: string };
};

const sql = () => postgres(process.env.DATABASE_URL_DIRECT!, { max: 1, onnotice: () => {} });

export async function createFixture(): Promise<Fixture> {
  const db = sql();
  try {
    const run = randomUUID().slice(0, 8);
    const password = randomBytes(18).toString("base64url");
    const [ext] = await db`select n.nspname as s from pg_proc p join pg_namespace n on n.oid = p.pronamespace where p.proname = 'crypt' limit 1`;
    const mkUser = async (role: string, name: string, confirmed = true) => {
      const id = randomUUID();
      const email = `e2e-${role}-${run}@itest.workpilot.test`;
      await db.unsafe(
        `insert into auth.users (instance_id, id, aud, role, email, encrypted_password, email_confirmed_at, raw_app_meta_data, raw_user_meta_data, created_at, updated_at, confirmation_token, recovery_token, email_change_token_new, email_change)
         values ('00000000-0000-0000-0000-000000000000', $1, 'authenticated', 'authenticated', $2, "${ext.s}".crypt($3, "${ext.s}".gen_salt('bf')), ${confirmed ? "now()" : "null"},
                 '{"provider":"email","providers":["email"]}', $4::jsonb, now(), now(), '', '', '', '')`,
        // Pass the object itself: the driver JSON-encodes it for the jsonb column
        // (a pre-stringified value would be stored as a JSON string and break Auth).
        [id, email, password, { name }],
      );
      await db`insert into auth.identities (provider_id, user_id, identity_data, provider, created_at, updated_at)
        values (${id}, ${id}, ${db.json({ sub: id, email, email_verified: confirmed })}, 'email', now(), now())`;
      return { id, email, name };
    };
    const owner = await mkUser("owner", "Olive Owner");
    const employee = await mkUser("employee", "Ezra Employee");
    const newcomer = await mkUser("newcomer", "Nia Newcomer");
    const unconfirmed = await mkUser("unconfirmed", "Uma Unconfirmed", false);
    const leaver = await mkUser("leaver", "Leo Leaver");
    const coowner = await mkUser("coowner", "Cora Coowner");
    const invitee = await mkUser("invitee", "Ivan Invitee");
    const superadmin = await mkUser("superadmin", "Sasha Superadmin");
    const admin = await mkUser("admin", "Ada Admin");
    const manager = await mkUser("manager", "Max Manager");
    // Removed with the user (platform_admins.user_id cascades).
    await db`insert into public.platform_admins (user_id, granted_by) values (${superadmin.id}, 'e2e fixture')`;
    // 77 characters; still matches the clean-up pattern (e2e-<letters>-<run>@itest.workpilot.test).
    const longmail = await mkUser("averyveryverylongemailaddressforlayouttesting", "Lorenzo Longaddress-Featherstonehaugh");
    const workspaceSlug = `e2e-${run}`;
    const [ws] = await db`insert into public.workspaces (name, slug) values (${`E2E ${run}`}, ${workspaceSlug}) returning id`;
    await db`insert into public.workspace_members (workspace_id, user_id, role) values (${ws.id}, ${owner.id}, 'owner'), (${ws.id}, ${employee.id}, 'member'), (${ws.id}, ${leaver.id}, 'member'), (${ws.id}, ${coowner.id}, 'owner'), (${ws.id}, ${longmail.id}, 'member'), (${ws.id}, ${admin.id}, 'admin'), (${ws.id}, ${manager.id}, 'manager')`;
    // Phase 3: the manager and the employee work in Delivery, which owns the
    // main project; Research owns a second project.
    const [delivery] = await db`insert into public.departments (workspace_id, name) values (${ws.id}, 'Delivery') returning id`;
    const [research] = await db`insert into public.departments (workspace_id, name) values (${ws.id}, 'Research') returning id`;
    await db`update public.workspace_members set department_id = ${delivery.id} where workspace_id = ${ws.id} and user_id in (${manager.id}, ${employee.id})`;
    const [project] = await db`insert into public.projects (workspace_id, key, name, description, department_id) values (${ws.id}, 'E2E', 'End to end', 'Internal launch plan', ${delivery.id}) returning id`;
    const [otherProject] = await db`insert into public.projects (workspace_id, key, name, department_id) values (${ws.id}, 'RES', 'Research study', ${research.id}) returning id`;
    await db`insert into public.tasks (project_id, title, reporter_id, assignee_id) values (${otherProject.id}, 'Interview users', ${owner.id}, ${longmail.id})`;
    const [task] = await db`insert into public.tasks (project_id, title, reporter_id, assignee_id, due_date)
      values (${project.id}, 'Prepare launch notes', ${owner.id}, ${employee.id}, current_date + 1) returning id, number`;
    const [reviewTask] = await db`insert into public.tasks (project_id, title, reporter_id, assignee_id)
      values (${project.id}, 'Collect sign-offs', ${owner.id}, ${employee.id}) returning id, number`;
    const [adminTask] = await db`insert into public.tasks (project_id, title, reporter_id, assignee_id, status)
      values (${project.id}, 'Admin quarterly summary', ${owner.id}, ${admin.id}, 'in_review') returning id`;
    // 0024: a project of its own for the manager's review, and a project of
    // another department shared with the manager (view only).
    const [audit] = await db`insert into public.projects (workspace_id, key, name, department_id) values (${ws.id}, 'AUD', 'Budget audit', ${delivery.id}) returning id`;
    const [managerReviewTask] = await db`insert into public.tasks (project_id, title, reporter_id, assignee_id) values (${audit.id}, 'Check the budget', ${owner.id}, ${employee.id}) returning id`;
    await db`insert into public.task_checklist_items (task_id, body) values (${managerReviewTask.id}, 'Compare the totals')`;
    const [shared] = await db`insert into public.projects (workspace_id, key, name, department_id) values (${ws.id}, 'SHR', 'Shared study', ${research.id}) returning id`;
    await db`insert into public.project_access (project_id, user_id, workspace_id) values (${shared.id}, ${manager.id}, ${ws.id})`;
    const [sharedReviewTask] = await db`insert into public.tasks (project_id, title, reporter_id, assignee_id, status) values (${shared.id}, 'Research findings', ${owner.id}, ${longmail.id}, 'in_review') returning id`;
    // The task panel's own project and task.
    const [panelProject] = await db`insert into public.projects (workspace_id, key, name, department_id) values (${ws.id}, 'PNL', 'Panel project', ${delivery.id}) returning id`;
    const [panelTask] = await db`insert into public.tasks (project_id, title, description, reporter_id, assignee_id) values (${panelProject.id}, 'Panel practice', 'Try every control in the panel.', ${owner.id}, ${employee.id}) returning id`;
    await db`insert into public.task_checklist_items (task_id, body) values (${panelTask.id}, 'Open the panel')`;
    const today = { owner: await mkUser("todayowner", "Tara Owner"), manager: await mkUser("todaymanager", "Milo Manager"), employee: await mkUser("todayemployee", "Emma Employee") };
    const colleague = await mkUser("todaycolleague", "Cole Colleague");
    const outsider = await mkUser("todayoutsider", "Odd Outsider");
    const [tw] = await db`insert into public.workspaces (name, slug) values ('E2E Today', ${`e2e-${randomUUID().slice(0, 8)}`}) returning id`;
    const [ops] = await db`insert into public.departments (workspace_id, name) values (${tw.id}, 'Operations') returning id`;
    await db`insert into public.workspace_members (workspace_id, user_id, role, department_id) values
      (${tw.id}, ${today.owner.id}, 'owner', null), (${tw.id}, ${today.manager.id}, 'manager', ${ops.id}), (${tw.id}, ${today.employee.id}, 'member', ${ops.id}),
      (${tw.id}, ${colleague.id}, 'member', ${ops.id}), (${tw.id}, ${outsider.id}, 'member', null)`;
    const [desk] = await db`insert into public.projects (workspace_id, key, name, department_id) values (${tw.id}, 'OPS', 'Operations desk', ${ops.id}) returning id`;
    const [secret] = await db`insert into public.projects (workspace_id, key, name) values (${tw.id}, 'SEC', 'Board matters') returning id`;
    const mkTask = async (title: string, assignee: string | null, status: string, due: number | null, priority = "medium", project = desk.id) => {
      const [t] = await db`insert into public.tasks (project_id, title, reporter_id, assignee_id, status, priority, due_date)
        values (${project}, ${title}, ${today.owner.id}, ${assignee}, ${status}, ${priority}, current_date + ${due}::int) returning id`;
      return t.id as string;
    };
    const focus = await mkTask("Fix the invoice export", today.employee.id, "in_progress", -3);
    await db`insert into public.task_checklist_items (task_id, body, is_done) values (${focus}, 'Find the wrong column', false), (${focus}, 'Send it to accounting', false)`;
    await mkTask("Call the supplier", today.employee.id, "todo", 0);
    await mkTask("Prepare the demo", today.employee.id, "todo", 2, "high");
    await mkTask("Update the handbook", today.employee.id, "todo", 5);
    await mkTask("Plan the offsite", today.employee.id, "todo", null);
    const summary = await mkTask("Write the summary", today.employee.id, "in_review", 1);
    await db`insert into public.task_comments (task_id, author_id, body) values (${summary}, ${today.employee.id}, 'Every figure is checked.')`;
    await mkTask("Send last month’s report", today.employee.id, "done", -1);
    await mkTask("Check the figures", colleague.id, "in_review", 3);
    await mkTask("Renew the licence", colleague.id, "todo", -2);
    await mkTask("Sort the archive", null, "todo", 4);
    await mkTask("Confidential budget", outsider.id, "todo", -5, "urgent", secret.id);
    // Not new any more: the Inbox tests cover the "new" mark.
    await db`update public.notifications set read_at = now() where workspace_id = ${tw.id} and type = 'task_assigned'`;

    const inbox = { manager: await mkUser("inboxmanager", "Mira Manager"), employee: await mkUser("inboxemployee", "Iris Employee") };
    const inboxOwner = await mkUser("inboxowner", "Ines Owner");
    const [iw] = await db`insert into public.workspaces (name, slug) values ('E2E Inbox', ${`e2e-${randomUUID().slice(0, 8)}`}) returning id`;
    const [front] = await db`insert into public.departments (workspace_id, name) values (${iw.id}, 'Front office') returning id`;
    await db`insert into public.workspace_members (workspace_id, user_id, role, department_id) values
      (${iw.id}, ${inboxOwner.id}, 'owner', null), (${iw.id}, ${inbox.manager.id}, 'manager', ${front.id}), (${iw.id}, ${inbox.employee.id}, 'member', ${front.id})`;
    const [reception] = await db`insert into public.projects (workspace_id, key, name, department_id) values (${iw.id}, 'FRT', 'Front desk', ${front.id}) returning id`;
    const mkNote = async (title: string, status: string, due: number | null, description: string | null) => {
      const [t] = await db`insert into public.tasks (project_id, title, description, reporter_id, assignee_id, status, due_date)
        values (${reception.id}, ${title}, ${description}, ${inbox.manager.id}, ${inbox.employee.id}, ${status}, current_date + ${due}::int) returning id`;
      return t.id as string;
    };
    await mkNote("Write the welcome guide", "in_progress", 6, null);
    const chairs = await mkNote("Order the chairs", "in_progress", 9, null);
    await db`update public.notifications set read_at = now() where workspace_id = ${iw.id}`;
    await mkNote("Label the visitor badges", "todo", 8, "Two colours: guests and contractors.");
    // More than a page, all created in the same instant.
    await db`insert into public.tasks (project_id, title, reporter_id, assignee_id) select ${reception.id}, 'Count shelf ' || n, ${inboxOwner.id}, ${inbox.manager.id} from generate_series(1, 35) n`;
    await db`update public.notifications set actor_id = case when recipient_id = ${inbox.manager.id} then ${inboxOwner.id}::uuid else ${inbox.manager.id}::uuid end,
      created_at = created_at - interval '1 day' where workspace_id = ${iw.id}`;
    await db`insert into public.task_comments (task_id, author_id, body) values (${chairs}, ${inbox.manager.id}, ${`<@${inbox.employee.id}> are the blue ones in stock?`})`;

    const work = { owner: await mkUser("workowner", "Wanda Owner"), manager: await mkUser("workmanager", "Walt Manager"), employee: await mkUser("workemployee", "Wes Employee") };
    const helper = await mkUser("workhelper", "Hana Helper");
    const scanner = await mkUser("workscanner", "Sol Scanner");
    const [ww] = await db`insert into public.workspaces (name, slug) values ('E2E Work', ${`e2e-${randomUUID().slice(0, 8)}`}) returning id`;
    const [clients] = await db`insert into public.departments (workspace_id, name) values (${ww.id}, 'Client Services') returning id`;
    const [scanning] = await db`insert into public.departments (workspace_id, name) values (${ww.id}, 'Digitisation') returning id`;
    await db`insert into public.workspace_members (workspace_id, user_id, role, department_id) values
      (${ww.id}, ${work.owner.id}, 'owner', null), (${ww.id}, ${work.manager.id}, 'manager', ${clients.id}), (${ww.id}, ${work.employee.id}, 'member', ${clients.id}),
      (${ww.id}, ${helper.id}, 'member', ${clients.id}), (${ww.id}, ${scanner.id}, 'member', ${scanning.id})`;
    const [portal] = await db`insert into public.projects (workspace_id, key, name, description, department_id, due_date) values (${ww.id}, 'ONB', 'Client onboarding portal', 'One place for new clients to send what we need.', ${clients.id}, current_date + 30) returning id`;
    const [records] = await db`insert into public.projects (workspace_id, key, name, department_id) values (${ww.id}, 'SCAN', 'Hospital records', ${scanning.id}) returning id`;
    const mkWork = async (project: string, title: string, assignee: string | null, status: string, due: number | null) => {
      const [t] = await db`insert into public.tasks (project_id, title, reporter_id, assignee_id, status, due_date)
        values (${project}, ${title}, ${work.owner.id}, ${assignee}, ${status}, current_date + ${due}::int) returning id`;
      return t.id as string;
    };
    await mkWork(portal.id, "Write the welcome email", work.employee.id, "todo", 3);
    await mkWork(portal.id, "Test the upload form", work.employee.id, "in_progress", -2);
    const copy = await mkWork(portal.id, "Review the help texts", helper.id, "in_progress", 6);
    await db`insert into public.task_checklist_items (task_id, body) values (${copy}, 'First page'), (${copy}, 'Second page')`;
    await mkWork(portal.id, "Check the sign-up steps", helper.id, "in_review", 1);
    await mkWork(portal.id, "Draft the privacy note", work.employee.id, "in_review", 2);
    await mkWork(portal.id, "Choose the colours", helper.id, "done", -6);
    await mkWork(portal.id, "Old landing page", helper.id, "cancelled", null);
    await mkWork(records.id, "Scan box 14", scanner.id, "todo", 4);
    await mkWork(records.id, "Index box 13", null, "todo", null);

    const fixture: Fixture = {
      today,
      work: { ...work, portalId: portal.id, recordsId: records.id },
      inbox: { ...inbox, chairsId: chairs },
      run, password, workspaceSlug, owner, employee, newcomer, unconfirmed, leaver, coowner, longmail, invitee, superadmin, admin, manager,
      projectId: project.id, taskId: task.id, taskKey: `E2E-${task.number}`,
      reviewTaskId: reviewTask.id, reviewTaskKey: `E2E-${reviewTask.number}`, adminTaskId: adminTask.id, managerReviewTaskId: managerReviewTask.id, sharedReviewTaskId: sharedReviewTask.id,
      otherProjectId: otherProject.id, panelProjectId: panelProject.id, panelTaskId: panelTask.id,
    };
    mkdirSync(path.dirname(STATE_FILE), { recursive: true });
    writeFileSync(STATE_FILE, JSON.stringify(fixture));
    return fixture;
  } finally {
    await db.end();
  }
}

export function readFixture(): Fixture {
  return JSON.parse(readFileSync(STATE_FILE, "utf8")) as Fixture;
}

/**
 * Uploaded files first: Supabase only deletes Storage files through its API,
 * and Storage lets the workspace owner delete them (no service key needed).
 */
async function removeUploadedFiles(): Promise<void> {
  let f: Fixture;
  try {
    f = readFixture();
  } catch {
    return; // no fixture from this run
  }
  const { createClient } = await import("@supabase/supabase-js");
  const client = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { error } = await client.auth.signInWithPassword({ email: f.owner.email, password: f.password });
  if (error) return;
  const db = sql();
  try {
    const rows = await db<{ name: string }[]>`
      select o.name from storage.objects o
      join public.workspaces w on o.name like w.id::text || '/%'
      where o.bucket_id = 'task-attachments' and w.slug = ${f.workspaceSlug}`;
    if (rows.length) await client.storage.from("task-attachments").remove(rows.map((r) => r.name));
  } finally {
    await db.end();
    await client.auth.signOut({ scope: "local" });
  }
}

/** Removes this run's data, plus any e2e leftovers from runs that were interrupted. */
export async function deleteFixtures(): Promise<void> {
  await removeUploadedFiles();
  const db = sql();
  try {
    await db`delete from public.workspaces where slug like 'e2e-%' and slug ~ '^e2e-[0-9a-f]{8}$'`;
    await db`delete from auth.users where email ~ '^e2e-[a-z]+-[0-9a-f]{8}@itest\.workpilot\.test$'`;
  } finally {
    await db.end();
  }
  rmSync(path.dirname(STATE_FILE), { recursive: true, force: true });
}

/**
 * Wait until React has taken over an element. Before that the page is visible
 * but not interactive: a chosen file is ignored and focus can be lost when
 * streamed content replaces the loading screen.
 */
export async function interactive(target: Locator): Promise<void> {
  await target.waitFor({ state: "attached" });
  await expect.poll(() => target.evaluate((el) => Object.keys(el).some((k) => k.startsWith("__reactProps")))).toBe(true);
}
