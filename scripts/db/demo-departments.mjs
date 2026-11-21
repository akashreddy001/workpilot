// Phase 3, decision D3: give the demo workspace's 6 projects their
// departments, so its managers (Meera: Client Services, Tomás: Digitisation)
// see their department's work. Development only; touches nothing else.
//
//   node scripts/db/demo-departments.mjs           preview (read-only, default)
//   node scripts/db/demo-departments.mjs --apply   make the change
//
// Changes only projects.department_id of the 6 demo projects (slug
// "demo-larkspur"). The database records each change in the project's
// history ("WorkPilot moved the project to ..."). One transaction: if
// anything else would change, nothing is written.
import { readFileSync } from "node:fs";

import postgres from "postgres";

for (const line of readFileSync(".env.local", "utf8").split(/\r?\n/)) {
  const m = line.match(/^([A-Z_]+)=(.*)$/);
  if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^"(.*)"$/, "$1");
}
const url = process.env.DATABASE_URL_DIRECT;
if (!url) throw new Error("DATABASE_URL_DIRECT is not set (.env.local)");
if (url.includes("pzninbmsvaofleikyvfz")) throw new Error("Refusing to run against production.");

const APPLY = process.argv.includes("--apply");
const SLUG = "demo-larkspur";
const MAPPING = {
  ONB: "Client Services",
  NEWS: "Client Services",
  SCAN: "Digitisation",
  RET: "Records Management",
  ISO: "Quality & Compliance",
  MOVE: "Operations",
};

const sql = postgres(url, { max: 1, onnotice: () => {} });
const snapshot = async (tx, wsId) => {
  const [c] = await tx`
    select (select count(*) from public.workspaces)::int workspaces,
           (select count(*) from public.users)::int users,
           (select count(*) from public.workspace_members)::int members,
           (select count(*) from public.projects)::int projects,
           (select count(*) from public.tasks)::int tasks,
           (select count(*) from public.task_comments)::int comments,
           (select count(*) from public.notifications)::int notifications,
           (select md5(string_agg(t.id::text || t.status || coalesce(t.assignee_id::text, '') || t.title, ',' order by t.id)) from public.tasks t) tasks_hash,
           (select md5(string_agg(p.id::text || p.name || p.status || coalesce(p.owner_id::text, ''), ',' order by p.id)) from public.projects p) projects_hash,
           (select count(*) from public.activity_log where workspace_id is distinct from ${wsId})::int other_activity`;
  return c;
};
try {
  await sql.begin(async (tx) => {
    const [ws] = await tx`select id from public.workspaces where slug = ${SLUG}`;
    if (!ws) throw new Error(`No workspace with slug ${SLUG}`);
    const rows = await tx`
      select p.id, p.key, p.name, d.name as current
      from public.projects p left join public.departments d on d.id = p.department_id
      where p.workspace_id = ${ws.id} order by p.key`;
    const depts = Object.fromEntries((await tx`select id, name from public.departments where workspace_id = ${ws.id}`).map((d) => [d.name, d.id]));
    const plan = rows.map((r) => ({ ...r, target: MAPPING[r.key] ?? null }));
    if (plan.length !== 6 || plan.some((p) => !p.target || !depts[p.target])) {
      throw new Error(`Unexpected demo projects or departments: ${JSON.stringify(plan.map((p) => [p.key, p.target]))}`);
    }
    for (const p of plan) console.log(`${p.key.padEnd(5)} ${p.name.padEnd(42)} ${p.current ?? "(none)"} -> ${p.target}`);
    if (!APPLY) { console.log("\nPreview only. Nothing changed. Run with --apply to make the change."); return; }

    const before = await snapshot(tx, ws.id);
    let changed = 0;
    for (const p of plan) {
      const r = await tx`update public.projects set department_id = ${depts[p.target]} where id = ${p.id} and workspace_id = ${ws.id} returning id`;
      changed += r.length;
    }
    const after = await snapshot(tx, ws.id);
    const same = JSON.stringify(before) === JSON.stringify(after);
    if (changed !== 6 || !same) throw new Error(`Refusing: ${changed} rows changed; other data ${same ? "unchanged" : "CHANGED"}`);
    console.log(`\nApplied: ${changed} projects given a department. Everything else unchanged.`);
  });
} finally {
  await sql.end({ timeout: 5 });
}
