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
    const fixture: Fixture = {
      run, password, workspaceSlug, owner, employee, newcomer, unconfirmed, leaver, coowner, longmail, invitee, superadmin, admin, manager,
      projectId: project.id, taskId: task.id, taskKey: `E2E-${task.number}`,
      reviewTaskId: reviewTask.id, reviewTaskKey: `E2E-${reviewTask.number}`, adminTaskId: adminTask.id,
      otherProjectId: otherProject.id,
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
