// Two-session race test for reviews (migration 0024): when a department
// manager and an admin decide on the same submitted task at the same moment,
// exactly one decision is saved and the task follows it.
//
// Needs committed data and real parallel connections, so it can't run inside
// the rolled-back RLS suite. Creates its own users (race-<tag>-*@workpilot.test)
// and workspace (race-<tag>) and always deletes them. Refuses to run against
// the project in .env.prod.local.
//
// Usage: node scripts/db/test-review-race.mjs

import { randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";

import { config, parse } from "dotenv";
import postgres from "postgres";

config({ path: ".env.local", quiet: true });
const url = process.env.DATABASE_URL_DIRECT;
if (!url) throw new Error("DATABASE_URL_DIRECT is not set (.env.local)");
if (existsSync(".env.prod.local") && parse(readFileSync(".env.prod.local")).DATABASE_URL_DIRECT === url) {
  throw new Error("Refusing to run against the production project.");
}

const ROUNDS = 25;
const sql = postgres(url, { max: 4, onnotice: () => {} });
const [{ has }] = await sql`select to_regprocedure('private.my_reviewable_task_ids()') is not null as has`;
if (!has) {
  console.log("SKIP  review races: 0024 not applied here");
  await sql.end();
  process.exit(0);
}

const tag = randomUUID().slice(0, 8);
const U = { admin: randomUUID(), manager: randomUUID(), employee: randomUUID() };
let ws = null;
let failed = 0;

const as = (who, run) =>
  sql.begin(async (t) => {
    await t`select set_config('request.jwt.claims', ${JSON.stringify({ sub: U[who], role: "authenticated" })}, true)`;
    await t.unsafe("set local role authenticated");
    return run(t);
  });

try {
  for (const [who, id] of Object.entries(U)) {
    await sql`insert into auth.users (instance_id, id, aud, role, email, raw_user_meta_data, created_at, updated_at)
      values ('00000000-0000-0000-0000-000000000000', ${id}, 'authenticated', 'authenticated', ${`race-${tag}-${who}@workpilot.test`}, '{}'::jsonb, now(), now())`;
  }
  [{ id: ws }] = await sql`insert into public.workspaces (name, slug) values (${`Race ${tag}`}, ${`race-${tag}`}) returning id`;
  const [d] = await sql`insert into public.departments (workspace_id, name) values (${ws}, 'Race') returning id`;
  await sql`insert into public.workspace_members (workspace_id, user_id, role, department_id) values
    (${ws}, ${U.admin}, 'admin', null), (${ws}, ${U.manager}, 'manager', ${d.id}), (${ws}, ${U.employee}, 'member', ${d.id})`;
  const [p] = await sql`insert into public.projects (workspace_id, key, name, department_id) values (${ws}, 'R', 'Race', ${d.id}) returning id`;

  const winners = { approved: 0, rejected: 0 };
  for (let i = 0; i < ROUNDS; i++) {
    const [t] = await sql`insert into public.tasks (project_id, title, assignee_id, reporter_id, status) values (${p.id}, ${`Race ${i}`}, ${U.employee}, ${U.admin}, 'in_progress') returning id`;
    await as("employee", (x) => x`update public.tasks set status = 'in_review' where id = ${t.id}`);
    const out = await Promise.allSettled([
      as("manager", (x) => x`insert into public.task_reviews (task_id, decision) values (${t.id}, 'approved')`),
      as("admin", (x) => x`insert into public.task_reviews (task_id, decision, note, return_to) values (${t.id}, 'rejected', 'Not yet', 'todo')`),
    ]);
    const saved = await sql`select decision from public.task_reviews where task_id = ${t.id}`;
    const [{ status }] = await sql`select status from public.tasks where id = ${t.id}`;
    const losers = out.filter((o) => o.status === "rejected");
    const ok = saved.length === 1 && losers.length === 1 && losers[0].reason.code === "23514" && status === { approved: "done", rejected: "todo" }[saved[0].decision];
    if (ok) winners[saved[0].decision]++;
    else {
      failed++;
      console.log(`FAIL  round ${i + 1}: saved ${saved.map((r) => r.decision)}, task ${status}, refused ${losers.map((l) => l.reason.code)}`);
    }
  }
  console.log(`${failed ? "FAIL" : "PASS"}  ${ROUNDS - failed}/${ROUNDS} rounds saved exactly one decision (manager first ${winners.approved}, admin first ${winners.rejected})`);
} finally {
  if (ws) await sql`delete from public.workspaces where id = ${ws}`;
  await sql`delete from auth.users where id in ${sql(Object.values(U))}`;
  await sql.end();
}
process.exitCode = failed ? 1 : 0;
