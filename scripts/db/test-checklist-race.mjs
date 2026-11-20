// Two-session race test for checklist items (migration 0011): simultaneous
// additions must respect the 50-item cap and never produce duplicate
// positions.
//
// Needs committed data and two real connections, so it can't run inside the
// rolled-back RLS suite. Creates its own users (race-<tag>-*@workpilot.test),
// workspace (race-<tag>) and task in the DEVELOPMENT database and always
// deletes them. Refuses to run against the project in .env.prod.local.
//
// Usage: node scripts/db/test-checklist-race.mjs

import { existsSync, readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";

import { config, parse } from "dotenv";
import postgres from "postgres";

config({ path: ".env.local", quiet: true });
const url = process.env.DATABASE_URL_DIRECT;
if (!url) throw new Error("DATABASE_URL_DIRECT is not set (.env.local)");
if (existsSync(".env.prod.local") && parse(readFileSync(".env.prod.local")).DATABASE_URL_DIRECT === url) {
  throw new Error("Refusing to run against the production project.");
}

const sql = postgres(url, { max: 4, onnotice: () => {} });
const [{ has0011 }] = await sql`select to_regclass('public.task_checklist_items') is not null as has0011`;
if (!has0011) {
  console.log("SKIP  checklist races: 0011 not applied here");
  await sql.end();
  process.exit(0);
}

const tag = randomUUID().slice(0, 8);
const A = randomUUID(); // an admin (since 0013 only owners and admins add checklist items)
const M = randomUUID(); // the owner
let ws = null;
let task = null;
const results = [];

async function setup() {
  for (const [id, who] of [[A, "a"], [M, "m"]]) {
    await sql`insert into auth.users (instance_id, id, aud, role, email, raw_user_meta_data, created_at, updated_at)
      values ('00000000-0000-0000-0000-000000000000', ${id}, 'authenticated', 'authenticated',
              ${`race-${tag}-${who}@workpilot.test`}, '{}'::jsonb, now(), now())`;
  }
  [{ id: ws }] = await sql`insert into public.workspaces (name, slug) values (${`Race ${tag}`}, ${`race-${tag}`}) returning id`;
  await sql`insert into public.workspace_members (workspace_id, user_id, role) values (${ws}, ${A}, 'admin'), (${ws}, ${M}, 'owner')`;
  const [p] = await sql`insert into public.projects (workspace_id, key, name) values (${ws}, 'R', 'Race') returning id`;
  [{ id: task }] = await sql`insert into public.tasks (project_id, title, assignee_id, reporter_id) values (${p.id}, 'Race', ${A}, ${M}) returning id`;
}

/** Fill the task to `n` items (as postgres), then let A and M each add one item in overlapping transactions. */
async function race(name, n, expectBothOk) {
  await sql`delete from public.task_checklist_items where task_id = ${task}`;
  if (n > 0) await sql`insert into public.task_checklist_items (task_id, body) select ${task}, 'Item ' || g from generate_series(1, ${n}) g`;
  const c1 = await sql.reserve();
  const c2 = await sql.reserve();
  let second;
  let waited = false;
  try {
    const actAs = async (c, uid) => {
      await c`begin`;
      await c`select set_config('request.jwt.claims', ${JSON.stringify({ sub: uid, role: "authenticated" })}, true)`;
      await c.unsafe("set local role authenticated");
    };
    await actAs(c1, A);
    await c1`insert into public.task_checklist_items (task_id, body) values (${task}, 'From A')`;
    await actAs(c2, M);
    const pending = c2`insert into public.task_checklist_items (task_id, body) values (${task}, 'From M')`.then(() => "ok", (e) => `error ${e.code}`);
    waited = (await Promise.race([pending, new Promise((r) => setTimeout(() => r("waiting"), 1500))])) === "waiting";
    await c1`commit`;
    second = await pending;
    await (second === "ok" ? c2`commit` : c2`rollback`);
  } finally {
    c1.release();
    c2.release();
  }
  const [{ count, distinct, max }] = await sql`
    select count(*)::int as count, count(distinct position)::int as distinct, max(position)::int as max
    from public.task_checklist_items where task_id = ${task}`;
  const pass = waited && count === distinct && count <= 50 && (expectBothOk ? second === "ok" && count === n + 2 : second === "error 23514" && count === 50);
  results.push({ pass, name, detail: `second ${waited ? "waited, then" : "did not wait,"} ${second}; items ${count}, distinct positions ${distinct}, last position ${max}` });
}

try {
  await setup();
  await race("two additions at once get different positions", 10, true);
  await race("two people adding the 50th item at once: only one succeeds", 49, false);
} finally {
  if (ws) await sql`delete from public.workspaces where id = ${ws}`;
  await sql`delete from auth.users where id in (${A}, ${M})`;
  await sql.end();
}

for (const r of results) console.log(`${r.pass ? "PASS" : "FAIL"}  ${r.name}: ${r.detail}`);
process.exit(results.some((r) => !r.pass) ? 1 : 0);
