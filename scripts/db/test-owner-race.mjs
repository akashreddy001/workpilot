// Two-session race test: simultaneous owner changes must never leave a
// workspace without an active owner (migration 0010).
//
// Needs committed data and two real connections, so it can't run inside the
// rolled-back RLS suite. It creates its own users (race-<tag>-*@workpilot.test)
// and workspace (race-<tag>) in the DEVELOPMENT database and always deletes
// them. Refuses to run against the project in .env.prod.local.
//
// Usage: node scripts/db/test-owner-race.mjs
//
// Scenarios (each starts with two active owners, A and B, acting as
// themselves under RLS):
//   1. A demotes B while B demotes A (direct updates; exists before 0010)
//   2. A and B both step down at once (private.step_down_as_owner; 0010 only)
// Pass: at least one active owner remains, and the second change waited for
// the first instead of both going through.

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
const tag = randomUUID().slice(0, 8);
const A = randomUUID();
const B = randomUUID();
let ws = null;
const results = [];

async function setup() {
  for (const [id, who] of [[A, "a"], [B, "b"]]) {
    await sql`insert into auth.users (instance_id, id, aud, role, email, raw_user_meta_data, created_at, updated_at)
      values ('00000000-0000-0000-0000-000000000000', ${id}, 'authenticated', 'authenticated',
              ${`race-${tag}-${who}@workpilot.test`}, '{}'::jsonb, now(), now())`;
  }
  [{ id: ws }] = await sql`insert into public.workspaces (name, slug) values (${`Race ${tag}`}, ${`race-${tag}`}) returning id`;
  await sql`insert into public.workspace_members (workspace_id, user_id, role) values (${ws}, ${A}, 'owner'), (${ws}, ${B}, 'owner')`;
}

async function resetOwners() {
  await sql`update public.workspace_members set role = 'owner', status = 'active' where workspace_id = ${ws}`;
}

const activeOwners = async () =>
  (await sql`select count(*)::int as n from public.workspace_members where workspace_id = ${ws} and role = 'owner' and status = 'active'`)[0].n;

/** Run two changes in overlapping transactions: the first holds its transaction open while the second starts. */
async function race(name, first, second) {
  await resetOwners();
  const c1 = await sql.reserve();
  const c2 = await sql.reserve();
  let secondOutcome;
  let secondWaited = false;
  try {
    const actAs = async (c, uid) => {
      await c`begin`;
      await c`select set_config('request.jwt.claims', ${JSON.stringify({ sub: uid, role: "authenticated" })}, true)`;
      await c.unsafe("set local role authenticated");
    };
    await actAs(c1, A);
    await first(c1);
    await actAs(c2, B);
    const pending = second(c2).then(() => "ok", (e) => `error ${e.code}`);
    // Did the second change have to wait for the first?
    const early = await Promise.race([pending, new Promise((r) => setTimeout(() => r("still waiting"), 1500))]);
    secondWaited = early === "still waiting";
    await c1`commit`;
    secondOutcome = await pending;
    await (secondOutcome === "ok" ? c2`commit` : c2`rollback`);
  } finally {
    c1.release();
    c2.release();
  }
  const owners = await activeOwners();
  const pass = owners >= 1 && secondOutcome !== "ok";
  results.push({ pass, name, detail: `second change ${secondWaited ? "waited, then" : "did not wait,"} ${secondOutcome}; active owners left: ${owners}` });
}

try {
  await setup();
  await race(
    "A demotes B while B demotes A",
    (c) => c`update public.workspace_members set role = 'admin' where workspace_id = ${ws} and user_id = ${B}`,
    (c) => c`update public.workspace_members set role = 'admin' where workspace_id = ${ws} and user_id = ${A}`,
  );
  const [{ has0010 }] = await sql`select to_regprocedure('private.step_down_as_owner(uuid)') is not null as has0010`;
  if (has0010) {
    await race(
      "A and B both step down at once",
      (c) => c`select private.step_down_as_owner(${ws})`,
      (c) => c`select private.step_down_as_owner(${ws})`,
    );
  } else {
    results.push({ pass: null, name: "A and B both step down at once", detail: "skipped: 0010 not applied here" });
  }
} finally {
  if (ws) await sql`delete from public.workspaces where id = ${ws}`;
  await sql`delete from auth.users where id in (${A}, ${B})`;
  await sql.end();
}

for (const r of results) console.log(`${r.pass === null ? "SKIP" : r.pass ? "PASS" : "FAIL"}  ${r.name}: ${r.detail}`);
process.exit(results.some((r) => r.pass === false) ? 1 : 0);
