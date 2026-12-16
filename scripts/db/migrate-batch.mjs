// Apply migrations up to (and including) one tag, after read-only guards.
// Use this for production, never a bare `drizzle-kit migrate`.
//
//   node --env-file=.env.prod.local scripts/db/migrate-batch.mjs \
//     --through 0026_manager_review_limit --expect-applied 24 --expect-ref <project ref> \
//     [--with-data] [--rehearse | --apply]
//
// Without --rehearse or --apply it only checks and prints the plan (read-only).
//   --rehearse   does everything --apply does, then undoes it
//   --apply      keeps it
//   --with-data  required once the database holds workspaces, users or files.
//                Take a backup first.
// Guards (all must pass, or nothing runs):
//   - the target project's ref equals --expect-ref (from NEXT_PUBLIC_SUPABASE_URL
//     and the database user, which on Supabase's pooler is postgres.<ref>)
//   - exactly --expect-applied migrations are applied, and they are the repo's
//     first N files (line endings aside: Git may check a file out either way)
//   - --through names a repo migration after the applied ones
// The whole batch runs in ONE transaction and is checked before it is kept:
// every row of every app table must be unchanged (new columns aside). If a
// statement fails, a lock takes over 5 seconds, or a check fails, none of it
// is applied. It records migrations exactly as drizzle does.
// People can keep working, but their requests wait while the batch holds its
// locks (the time is printed), so use a quiet moment.
// Not for a migration that changes existing rows on purpose, and one that adds
// enum values must go in its own batch, before those that use them.
// Never prints connection strings.

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

import postgres from "postgres";

const arg = (name) => {
  const i = process.argv.indexOf(name);
  return i > -1 ? process.argv[i + 1] : undefined;
};
const flag = (name) => process.argv.includes(name);
const through = arg("--through");
const expectApplied = Number(arg("--expect-applied"));
const expectRef = arg("--expect-ref");
const rehearse = flag("--rehearse");
const apply = flag("--apply");
if (!through || !arg("--expect-applied") || !Number.isInteger(expectApplied) || !expectRef || (rehearse && apply)) {
  console.error(
    "usage: migrate-batch.mjs --through <tag> --expect-applied <n> --expect-ref <ref> [--with-data] [--rehearse | --apply]",
  );
  process.exit(2);
}

const url = process.env.DATABASE_URL_DIRECT;
if (!url) throw new Error("DATABASE_URL_DIRECT is not set (run with --env-file=<env file>)");
const scrub = (s) => String(s ?? "").replace(/postgres(ql)?:\/\/\S+/g, "<url>");
const fail = (msg) => {
  console.error(`REFUSED: ${scrub(msg)}`);
  process.exit(1);
};
const supabaseRef = new URL(process.env.NEXT_PUBLIC_SUPABASE_URL ?? "https://unset").hostname.split(".")[0];
const userRef = decodeURIComponent(new URL(url).username).split(".")[1];
if (supabaseRef !== expectRef) fail(`NEXT_PUBLIC_SUPABASE_URL points at a different project (…${supabaseRef.slice(-4)})`);
if (userRef !== expectRef) fail(`DATABASE_URL_DIRECT points at a different project (…${String(userRef).slice(-4)})`);

const entries = JSON.parse(readFileSync("drizzle/meta/_journal.json", "utf8")).entries;
const sha = (s) => createHash("sha256").update(s).digest("hex");
const lf = (tag) => readFileSync(`drizzle/${tag}.sql`, "utf8").replace(/\r\n/g, "\n");
const isFile = (hash, tag) => hash === sha(lf(tag)) || hash === sha(lf(tag).replace(/\n/g, "\r\n"));
const targetIdx = entries.findIndex((e) => e.tag === through);
if (targetIdx < 0) fail(`${through} is not a migration in drizzle/meta/_journal.json`);
if (targetIdx < expectApplied) fail(`${through} is among the ${expectApplied} migrations expected to be applied already`);

async function checkApplied(tx, n) {
  const rows = await tx`select hash, created_at from drizzle.__drizzle_migrations order by created_at, id`;
  if (rows.length !== n) throw new Error(`${rows.length} migrations applied, expected ${n}`);
  rows.forEach((r, i) => {
    if (!isFile(r.hash, entries[i].tag) || Number(r.created_at) !== entries[i].when)
      throw new Error(`applied migration ${i} doesn't match ${entries[i].tag}`);
  });
}
const counts = async (tx) =>
  (
    await tx`select (select count(*)::int from public.workspaces) workspaces,
      (select count(*)::int from auth.users) users, (select count(*)::int from storage.objects) files`
  )[0];
// Each app table's columns; then, for those same columns, its rows and their fingerprint.
const tableColumns = (tx) => tx`
  select c.relname as table, array_agg(quote_ident(a.attname) order by a.attnum) as columns
  from pg_class c join pg_attribute a on a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped
  where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'p') group by 1 order by 1`;
async function fingerprint(tx, tables) {
  const query = tables.map(
    (t) =>
      `select '${t.table}' as table, count(*)::int as rows, md5(coalesce(string_agg(h, '' order by h), '')) as hash
       from (select md5(row(${t.columns.join(", ")})::text) h from public."${t.table}") q`,
  );
  return new Map((await tx.unsafe(query.join(" union all "))).map((r) => [r.table, `${r.rows} ${r.hash}`]));
}

const sql = postgres(url, { max: 1, onnotice: () => {} });
const UNDO = Symbol("undo");
const batch = entries.slice(expectApplied, targetIdx + 1);
let kept = false;
try {
  let found;
  await sql
    .begin("read only", async (tx) => {
      await checkApplied(tx, expectApplied);
      found = await counts(tx);
      throw UNDO;
    })
    .catch((e) => {
      if (e !== UNDO) throw e;
    });
  const hasData = found.workspaces > 0 || found.users > 0 || found.files > 0;
  const holds = `${found.workspaces} workspaces, ${found.users} users, ${found.files} files`;
  if (hasData && !flag("--with-data")) throw new Error(`the database isn't empty (${holds}); take a backup, then add --with-data`);
  console.log(`target …${expectRef.slice(-4)}: ${expectApplied} applied (match the repo); ${holds}`);
  console.log(`batch: ${batch.map((e) => e.tag).join(", ")}`);

  if (!rehearse && !apply) {
    console.log("check only: nothing changed");
  } else {
    let locked = 0;
    // One snapshot throughout, so other people's edits can't look like ours.
    await sql
      .begin("isolation level repeatable read", async (tx) => {
        await tx.unsafe("set local lock_timeout = '5s'; set local statement_timeout = '60s'").simple();
        await checkApplied(tx, expectApplied);
        const tables = await tableColumns(tx);
        const before = await fingerprint(tx, tables);
        locked = Date.now();
        for (const e of batch) {
          try {
            await tx.unsafe(lf(e.tag)).simple();
          } catch (err) {
            throw new Error(`${e.tag}: ${err.code ?? ""} ${err.message}`);
          }
          await tx`insert into drizzle.__drizzle_migrations (hash, created_at) values (${sha(lf(e.tag))}, ${e.when})`;
        }
        await checkApplied(tx, targetIdx + 1);
        const after = await fingerprint(tx, tables);
        const changed = tables.map((t) => t.table).filter((t) => before.get(t) !== after.get(t));
        if (changed.length) throw new Error(`existing rows changed in: ${changed.join(", ")}`);
        console.log(`checked: ${targetIdx + 1} migrations recorded; rows unchanged in all ${tables.length} tables`);
        if (rehearse) throw UNDO;
      })
      .catch((e) => {
        if (e !== UNDO) throw e;
      });
    kept = apply;
    console.log(`locks held for about ${((Date.now() - locked) / 1000).toFixed(1)}s`);
    await checkApplied(sql, apply ? targetIdx + 1 : expectApplied);
    console.log(apply ? `done: ${targetIdx + 1} migrations applied` : `rehearsal undone: still ${expectApplied} applied`);
  }
} catch (e) {
  console.error(
    `${apply || rehearse ? "FAILED" : "REFUSED"}: ${scrub(e.message)}\n` +
      (kept ? "The batch WAS applied; the check after it failed." : "Nothing was kept. If the connection dropped, run the check again to be sure."),
  );
  process.exitCode = 1;
} finally {
  await sql.end({ timeout: 5 });
}
