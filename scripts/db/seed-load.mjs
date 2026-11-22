// Load-test data (Stage 12) for the DEVELOPMENT database only.
//
//   node scripts/db/seed-load.mjs            create one throwaway workspace
//   node scripts/db/seed-load.mjs --cleanup  delete every load-test workspace and user
//
// Everything is marked: workspace slug "load-<tag>", users
// "load-<tag>-NN@itest.workpilot.test". Clean-up deletes only rows with those
// markers. Refuses to run against the project in .env.prod.local.
//
// Volume (per run): 50 members (1 owner, 2 admins, 7 managers, 40 employees),
// 20 projects, 5,000 tasks, ~10,000 checklist items, 100 labels, ~15,000 task
// labels, 20,000 comments. Database triggers add the activity history and
// notifications, as they would in real use. Phase 3: each project belongs to
// one of the 5 departments (4 projects each), and one manager is granted a
// project of another department.
//
// The owner's sign-in details go to node_modules/.cache/load-test.json (never
// committed) for the timing run.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { randomBytes, randomUUID } from "node:crypto";

import { config, parse } from "dotenv";
import postgres from "postgres";

config({ path: ".env.local", quiet: true });
const url = process.env.DATABASE_URL_DIRECT;
if (!url) throw new Error("DATABASE_URL_DIRECT is not set (.env.local)");
if (existsSync(".env.prod.local") && parse(readFileSync(".env.prod.local")).DATABASE_URL_DIRECT === url) {
  throw new Error("Refusing to run against the production project.");
}
const sql = postgres(url, { max: 1, onnotice: () => {} });
const OUT = "node_modules/.cache/load-test.json";

async function cleanup() {
  const ws = await sql`delete from public.workspaces where slug ~ '^load-[0-9a-f]{8}$' returning slug`;
  const us = await sql`delete from auth.users where email ~ '^load-[0-9a-f]{8}-[0-9]{2}@itest\\.workpilot\\.test$' returning id`;
  console.log(`removed ${ws.length} load-test workspace(s) and ${us.length} user(s)`);
}

async function seed() {
  const tag = randomUUID().slice(0, 8);
  const password = randomBytes(18).toString("base64url");
  const t0 = Date.now();
  let wsId = "";
  let memberIds = [];
  await sql.begin(async (tx) => {
    const [ext] = await tx`select n.nspname as s from pg_proc p join pg_namespace n on n.oid = p.pronamespace where p.proname = 'crypt' limit 1`;
    // Users: the trigger on auth.users creates their profiles.
    await tx.unsafe(`
      insert into auth.users (instance_id, id, aud, role, email, encrypted_password, email_confirmed_at, raw_app_meta_data, raw_user_meta_data, created_at, updated_at, confirmation_token, recovery_token, email_change_token_new, email_change)
      select '00000000-0000-0000-0000-000000000000', gen_random_uuid(), 'authenticated', 'authenticated',
             'load-${tag}-' || lpad(g::text, 2, '0') || '@itest.workpilot.test',
             "${ext.s}".crypt($1, "${ext.s}".gen_salt('bf')), now(),
             '{"provider":"email","providers":["email"]}', jsonb_build_object('name', 'Load Person ' || g), now(), now(), '', '', '', ''
      from generate_series(1, 50) g`, [password]);
    await tx.unsafe(`
      insert into auth.identities (provider_id, user_id, identity_data, provider, created_at, updated_at)
      select u.id, u.id, jsonb_build_object('sub', u.id, 'email', u.email, 'email_verified', true), 'email', now(), now()
      from auth.users u where u.email like 'load-${tag}-%'`);
    const [ws] = await tx`insert into public.workspaces (name, slug) values (${`Load test ${tag}`}, ${`load-${tag}`}) returning id`;
    await tx`insert into public.departments (workspace_id, name) select ${ws.id}, d from unnest(array['Design','Engineering','Sales','Support','Operations']) d`;
    await tx.unsafe(`
      insert into public.workspace_members (workspace_id, user_id, role, department_id)
      select $1, u.id,
             (case when n = 1 then 'owner' when n <= 3 then 'admin' when n <= 10 then 'manager' else 'member' end)::public.member_role,
             (select id from public.departments d where d.workspace_id = $1 order by d.name offset (n % 5) limit 1)
      from (select id, row_number() over (order by email) as n from auth.users where email like 'load-${tag}-%') u`, [ws.id]);
    const members = await tx`select user_id from public.workspace_members where workspace_id = ${ws.id} order by user_id`;
    const ids = members.map((m) => m.user_id);
    await tx.unsafe(`
      insert into public.projects (workspace_id, key, name, owner_id, due_date, department_id)
      select $1, 'P' || g, 'Project ' || g, ($2::uuid[])[1 + (g % 10)], current_date + (g * 7),
             (select id from public.departments d where d.workspace_id = $1 order by d.name offset (g % 5) limit 1)
      from generate_series(1, 20) g`, [ws.id, ids]);
    // 5,000 tasks: a realistic mix of statuses, due dates and assignees.
    await tx.unsafe(`
      insert into public.tasks (project_id, title, status, priority, assignee_id, reporter_id, due_date, completed_at)
      select p.id, 'Load task ' || g,
             s.status::public.task_status,
             (array['low','medium','high','urgent'])[1 + (g % 4)]::public.task_priority,
             case when g % 9 = 0 then null else ($2::uuid[])[1 + (g % 50)] end,
             ($2::uuid[])[1 + (g % 10)],
             current_date + ((g % 60) - 20),
             case when s.status = 'done' then now() - make_interval(days => g % 180) end
      from generate_series(1, 5000) g
      cross join lateral (select (array['todo','in_progress','in_review','done','done','cancelled'])[1 + (g % 6)] as status) s
      join lateral (select id from public.projects where workspace_id = $1 order by key offset (g % 20) limit 1) p on true`, [ws.id, ids]);
    wsId = ws.id;
    memberIds = ids;
  });
  // Per-task rows go in one transaction per project: the 0011 triggers take a
  // lock per task, and thousands of them in a single transaction exceed the
  // database's lock table (found by this script; the app adds rows one at a
  // time, so it isn't affected).
  await sql`insert into public.labels (workspace_id, name, color)
    select ${wsId}, 'Label ' || lpad(g::text, 3, '0'), (array['gray','red','orange','amber','green','teal','blue','indigo','purple','pink'])[1 + (g % 10)]
    from generate_series(1, 100) g`;
  const projectIds = (await sql`select id from public.projects where workspace_id = ${wsId} order by key`).map((r) => r.id);
  for (const pid of projectIds) {
    await sql.begin(async (tx) => {
      await tx`insert into public.task_checklist_items (task_id, body)
        select t.id, 'Step ' || k from public.tasks t cross join lateral generate_series(1, (t.number % 5)) k
        where t.project_id = ${pid}`;
      await tx`update public.task_checklist_items c set is_done = true
        from public.tasks t where t.id = c.task_id and t.project_id = ${pid} and (c.position + t.number) % 3 = 0`;
      await tx`insert into public.task_labels (task_id, label_id)
        select t.id, l.id from public.tasks t
        cross join lateral (select id from public.labels where workspace_id = ${wsId} order by name offset ((t.number * 7) % 97) limit 3) l
        where t.project_id = ${pid}`;
      await tx`insert into public.task_comments (task_id, author_id, body)
        select t.id, (${memberIds}::uuid[])[1 + ((t.number + k) % 50)], 'Load comment ' || k || ' on task ' || t.number
        from public.tasks t cross join generate_series(1, 4) k where t.project_id = ${pid}`;
    });
  }
  const [counts] = await sql`
    select (select count(*)::int from public.workspace_members m join public.workspaces w on w.id = m.workspace_id where w.slug = ${`load-${tag}`}) members,
           (select count(*)::int from public.tasks t join public.projects p on p.id = t.project_id join public.workspaces w on w.id = p.workspace_id where w.slug = ${`load-${tag}`}) tasks,
           (select count(*)::int from public.task_checklist_items c join public.workspaces w on w.id = c.workspace_id where w.slug = ${`load-${tag}`}) checklist_items,
           (select count(*)::int from public.task_labels x join public.workspaces w on w.id = x.workspace_id where w.slug = ${`load-${tag}`}) task_labels,
           (select count(*)::int from public.task_comments c join public.tasks t on t.id = c.task_id join public.projects p on p.id = t.project_id join public.workspaces w on w.id = p.workspace_id where w.slug = ${`load-${tag}`}) comments,
           (select count(*)::int from public.activity_log a join public.workspaces w on w.id = a.workspace_id where w.slug = ${`load-${tag}`}) activity,
           (select count(*)::int from public.notifications n join public.workspaces w on w.id = n.workspace_id where w.slug = ${`load-${tag}`}) notifications`;
  await sql`analyze`;
  mkdirSync("node_modules/.cache", { recursive: true });
  const [owner] = await sql`select u.email, u.id from auth.users u join public.workspace_members m on m.user_id = u.id
    join public.workspaces w on w.id = m.workspace_id where w.slug = ${`load-${tag}`} and m.role = 'owner'`;
  const [employee] = await sql`select u.email, u.id from auth.users u join public.workspace_members m on m.user_id = u.id
    join public.workspaces w on w.id = m.workspace_id where w.slug = ${`load-${tag}`} and m.role = 'member' order by u.email limit 1`;
  const [task] = await sql`select t.id from public.tasks t join public.projects p on p.id = t.project_id join public.workspaces w on w.id = p.workspace_id
    where w.slug = ${`load-${tag}`} order by t.number desc limit 1`;
  // A manager with a department, plus one grant of another department's project.
  const [manager] = await sql`select u.email, u.id, m.department_id from auth.users u join public.workspace_members m on m.user_id = u.id
    join public.workspaces w on w.id = m.workspace_id where w.slug = ${`load-${tag}`} and m.role = 'manager' and m.department_id is not null order by u.email limit 1`;
  const [other] = await sql`select p.id from public.projects p where p.workspace_id = ${wsId} and p.department_id is distinct from ${manager.department_id} order by p.key limit 1`;
  await sql`insert into public.project_access (project_id, user_id) values (${other.id}, ${manager.id})`;
  writeFileSync(OUT, JSON.stringify({ tag, password, owner, employee, manager: { email: manager.email, id: manager.id }, taskId: task.id }));
  console.log(`seeded load-${tag} in ${((Date.now() - t0) / 1000).toFixed(1)}s`, JSON.stringify(counts));
}

try {
  if (process.argv.includes("--cleanup")) await cleanup();
  else await seed();
} finally {
  await sql.end();
}
