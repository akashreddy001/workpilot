// Query plans for the app's main queries (Stage 12), against the load-test
// workspace from scripts/db/seed-load.mjs, run as its owner UNDER RLS (role
// authenticated + JWT claims, like the app). Read-only: every statement runs
// in a transaction that is rolled back. DEVELOPMENT only.
//
//   node scripts/db/explain-load.mjs
//   node scripts/db/explain-load.mjs --with drizzle/NNNN_x.sql   (apply an
//     unapplied migration first, inside the same rolled-back transaction)
//
// Prints execution time per query and flags sequential scans of tables with
// more than 1,000 rows.

import { existsSync, readFileSync } from "node:fs";

import { config, parse } from "dotenv";
import postgres from "postgres";

config({ path: ".env.local", quiet: true });
const url = process.env.DATABASE_URL_DIRECT;
if (existsSync(".env.prod.local") && parse(readFileSync(".env.prod.local")).DATABASE_URL_DIRECT === url) {
  throw new Error("Refusing to run against the production project.");
}
const load = JSON.parse(readFileSync("node_modules/.cache/load-test.json", "utf8"));
const sql = postgres(url, { max: 1, onnotice: () => {} });
const withIdx = process.argv.indexOf("--with");
const extra = withIdx > -1
  ? readFileSync(process.argv[withIdx + 1], "utf8").split("--> statement-breakpoint").map((x) => x.trim()).filter(Boolean)
  : [];
if (extra.length) console.log(`(with ${process.argv[withIdx + 1]}, ${extra.length} statements, rolled back)`);

const [{ ws }] = await sql`select id as ws from public.workspaces where slug = ${`load-${load.tag}`}`;
const owner = load.owner.id;
const employee = load.employee.id;
const manager = load.manager?.id;
// Phase 4.2: each query runs as each role (the visibility rules differ).
const ROLES = Object.entries({ owner, manager, employee }).filter(([, id]) => id);
const today = new Date().toISOString().slice(0, 10);
const [{ label }] = await sql`select id as label from public.labels where workspace_id = ${ws} order by name limit 1`;
const taskIds = (await sql`select t.id from public.tasks t join public.projects p on p.id = t.project_id where p.workspace_id = ${ws} order by t.due_date limit 20`).map((r) => r.id);
const big = new Set((await sql`select relname from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.reltuples > 1000`).map((r) => r.relname));

const OPEN = `('todo','in_progress','in_review')`;
const queries = {
  "task list: all open, page 1": `select t.id from public.tasks t join public.projects p on p.id = t.project_id
    left join public.users a on a.id = t.assignee_id
    where p.workspace_id = '${ws}' and t.status in ${OPEN}
    order by t.due_date asc nulls last, t.created_at desc limit 20`,
  "task list: count": `select count(*) from public.tasks t join public.projects p on p.id = t.project_id where p.workspace_id = '${ws}' and t.status in ${OPEN}`,
  "task list: mine": `select t.id from public.tasks t join public.projects p on p.id = t.project_id
    where p.workspace_id = '${ws}' and t.assignee_id = '${employee}' and t.status in ${OPEN} order by t.due_date limit 20`,
  "task list: label filter": `select t.id from public.tasks t join public.projects p on p.id = t.project_id
    where p.workspace_id = '${ws}' and exists (select 1 from public.task_labels tl where tl.task_id = t.id and tl.label_id = '${label}')
    order by t.due_date limit 20`,
  "board: ranked columns": `select * from (select t.id, t.status, row_number() over (partition by t.status order by t.due_date) rn
    from public.tasks t join public.projects p on p.id = t.project_id where p.workspace_id = '${ws}' and t.status in ('todo','in_progress','in_review','done')) x where rn <= 50`,
  "checklist summaries (20 tasks)": `select c.task_id, count(*) filter (where c.is_done), count(*) from public.task_checklist_items c
    where c.workspace_id = '${ws}' and c.task_id in ('${taskIds.join("','")}') group by c.task_id`,
  "labels for tasks (20 tasks)": `select tl.task_id, l.name from public.task_labels tl join public.labels l on l.id = tl.label_id
    where tl.workspace_id = '${ws}' and tl.task_id in ('${taskIds.join("','")}')`,
  "reports: workload": `select m.user_id, count(t.id) filter (where t.status in ${OPEN}) from public.workspace_members m
    left join (select t.id, t.status, t.assignee_id from public.tasks t join public.projects p on p.id = t.project_id where p.workspace_id = '${ws}') t on t.assignee_id = m.user_id
    where m.workspace_id = '${ws}' and m.status = 'active' group by m.user_id`,
  "reports: completed per week": `select date_trunc('week', t.completed_at), count(*) from public.tasks t join public.projects p on p.id = t.project_id
    where p.workspace_id = '${ws}' and t.status = 'done' and t.completed_at >= now() - interval '26 weeks' group by 1`,
  "reports: overdue list": `select t.id from public.tasks t join public.projects p on p.id = t.project_id
    where p.workspace_id = '${ws}' and t.status in ${OPEN} and t.due_date < '${today}' order by t.due_date limit 50`,
  "activity feed: first page": `select a.id from public.activity_log a where a.workspace_id = '${ws}' order by a.created_at desc, a.id desc limit 50`,
  "notifications: newest": `select n.id from public.notifications n where n.recipient_id = '${owner}' order by n.created_at desc limit 20`,
  "notifications: unread count": `select count(*) from public.notifications n where n.recipient_id = '${owner}' and n.read_at is null`,
  "people: search": `select m.user_id from public.workspace_members m join public.users u on u.id = m.user_id
    where m.workspace_id = '${ws}' and (u.name ilike '%person 4%' or private.visible_email(u.id) ilike '%person 4%') order by u.name limit 20`,
  "people: names you may see": `select u.id, u.name from public.users u order by u.name limit 200`,
  "projects: list": `select p.id, private.project_description(p.id) from public.projects p where p.workspace_id = '${ws}' order by p.key`,
  "task page: mention audience": `select * from private.task_audience('${load.taskId}')`,
  "task page: reviews": `select r.id from public.task_reviews r where r.task_id = '${load.taskId}' order by r.created_at desc`,
  "notifications: hidden count": `select count(*) from public.notifications n where n.recipient_id = '${owner}' and not exists (select 1 from public.tasks t where t.id = n.task_id)`,
  "task page: comments": `select c.id from public.task_comments c where c.task_id = '${load.taskId}' order by c.created_at`,
  "task export: all tasks with labels and checklist": `select t.id,
    (select string_agg(l.name, ', ') from public.task_labels tl join public.labels l on l.id = tl.label_id where tl.task_id = t.id),
    (select count(*) from public.task_checklist_items c where c.task_id = t.id)
    from public.tasks t join public.projects p on p.id = t.project_id where p.workspace_id = '${ws}' limit 10000`,
};

function walk(node, out) {
  if (node["Node Type"] === "Seq Scan" && big.has(node["Relation Name"])) out.add(node["Relation Name"]);
  for (const c of node.Plans ?? []) walk(c, out);
}

const rows = [];
for (const [role, who] of ROLES) for (const [name, q] of Object.entries(queries)) {
  await sql.begin(async (tx) => {
    for (const s of extra) await tx.unsafe(s);
    await tx`select set_config('request.jwt.claims', ${JSON.stringify({ sub: who, role: "authenticated" })}, true)`;
    await tx.unsafe("set local role authenticated");
    const [r] = await tx.unsafe(`explain (analyze, buffers, format json) ${q}`);
    const plan = r["QUERY PLAN"][0];
    const seq = new Set();
    walk(plan.Plan, seq);
    rows.push({ role, name, ms: plan["Execution Time"], rows: plan.Plan["Actual Rows"], seq: [...seq] });
    throw Object.assign(new Error("rollback"), { rollback: true });
  }).catch((e) => { if (!e.rollback) throw e; });
}
await sql.end();
for (const r of rows) {
  console.log(`${r.role.padEnd(9)}${r.ms.toFixed(1).padStart(8)} ms  ${String(r.rows).padStart(6)} rows  ${r.name}${r.seq.length ? `  [seq scan: ${r.seq.join(", ")}]` : ""}`);
}
