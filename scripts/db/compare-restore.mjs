// Restore drill check (docs/backup-plan.md, section 5). READ-ONLY on both
// sides: compares a restored database with its source, table by table.
//
//   node scripts/db/compare-restore.mjs <source.env> <restored.env>
//
// Each env file needs DATABASE_URL_DIRECT. Typical use: source = the
// production env file, restored = the env file of the temporary project
// used for the drill. Checks:
//   - same migration history (count and hashes)
//   - same row count in every public table, and in auth.users / identities
//   - same Storage object count in the task-attachments bucket
//   - RLS still enabled on every public table in the restored copy
// Prints no credentials. Exits 1 on any difference.

import { readFileSync } from "node:fs";

import { parse } from "dotenv";
import postgres from "postgres";

const [srcFile, dstFile] = process.argv.slice(2);
if (!srcFile || !dstFile) {
  console.error("usage: node scripts/db/compare-restore.mjs <source.env> <restored.env>");
  process.exit(2);
}
const urlOf = (f) => {
  const u = parse(readFileSync(f)).DATABASE_URL_DIRECT;
  if (!u) throw new Error(`${f} has no DATABASE_URL_DIRECT`);
  return u;
};
const src = urlOf(srcFile);
const dst = urlOf(dstFile);
if (src === dst) throw new Error("source and restored point at the same database");

async function snapshot(url) {
  const sql = postgres(url, { prepare: false, max: 1, onnotice: () => {} });
  try {
    return await sql.begin("read only", async (t) => {
      const tables = await t`select c.relname as name, c.relrowsecurity as rls from pg_class c
        join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relkind = 'r' order by 1`;
      const counts = {};
      for (const { name } of tables) {
        const [{ n }] = await t.unsafe(`select count(*)::int as n from public."${name.replace(/"/g, "")}"`);
        counts[name] = n;
      }
      const [auth] = await t`select (select count(*)::int from auth.users) users, (select count(*)::int from auth.identities) identities`;
      const [files] = await t`select count(*)::int as n from storage.objects where bucket_id = 'task-attachments'`;
      const migrations = (await t`select hash from drizzle.__drizzle_migrations order by created_at`).map((r) => r.hash);
      return { tables, counts, auth, files: files.n, migrations };
    });
  } finally {
    await sql.end();
  }
}

const [a, b] = await Promise.all([snapshot(src), snapshot(dst)]);
const problems = [];
if (a.migrations.join() !== b.migrations.join()) problems.push(`migration history differs (${a.migrations.length} vs ${b.migrations.length})`);
for (const name of new Set([...Object.keys(a.counts), ...Object.keys(b.counts)])) {
  if (a.counts[name] !== b.counts[name]) problems.push(`public.${name}: ${a.counts[name] ?? "missing"} vs ${b.counts[name] ?? "missing"}`);
}
for (const k of ["users", "identities"]) if (a.auth[k] !== b.auth[k]) problems.push(`auth.${k}: ${a.auth[k]} vs ${b.auth[k]}`);
if (a.files !== b.files) problems.push(`storage files: ${a.files} vs ${b.files}`);
for (const t of b.tables) if (!t.rls) problems.push(`restored public.${t.name} has RLS disabled`);

console.log(`source:   ${a.migrations.length} migrations, ${Object.values(a.counts).reduce((x, y) => x + y, 0)} rows in ${a.tables.length} tables, ${a.auth.users} accounts, ${a.files} files`);
console.log(`restored: ${b.migrations.length} migrations, ${Object.values(b.counts).reduce((x, y) => x + y, 0)} rows in ${b.tables.length} tables, ${b.auth.users} accounts, ${b.files} files`);
if (problems.length) {
  console.log(problems.map((p) => `DIFF ${p}`).join("\n"));
  process.exit(1);
}
console.log("PASS the restored copy matches the source");
