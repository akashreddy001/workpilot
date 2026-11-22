// Apply migrations up to (and including) one tag, after read-only guards.
// Written for the production migration of 0013–0020 (Phase 5), which has to
// go in batches: 0014 and 0017 add enum values, and Postgres can't use a new
// enum value in the transaction that adds it, while drizzle-kit applies
// everything pending in ONE transaction.
//
//   node --env-file=.env.prod.local scripts/db/migrate-batch.mjs \
//     --through 0014_review_types --expect-applied 13 --expect-ref <project ref> [--apply]
//
// Without --apply it only checks and prints the plan (read-only).
// Guards (all must pass, or nothing runs):
//   - the target project's ref equals --expect-ref (from NEXT_PUBLIC_SUPABASE_URL
//     and the database user, which on Supabase's pooler is postgres.<ref>)
//   - exactly --expect-applied migrations are applied, and they are the repo's
//     first N files, byte for byte (sha256, as drizzle records them)
//   - --through names a repo migration after the applied ones
//   - the database holds no workspaces, users or files (production is empty
//     until launch; this script is not for databases with data)
// With --apply: runs drizzle-kit migrate against a temporary copy of drizzle/
// whose journal ends at --through (the repo's files are not edited), then
// checks the result the same way. Never prints connection strings.

import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

import postgres from "postgres";

const arg = (name) => {
  const i = process.argv.indexOf(name);
  return i > -1 ? process.argv[i + 1] : undefined;
};
const through = arg("--through");
const expectApplied = Number(arg("--expect-applied"));
const expectRef = arg("--expect-ref");
const apply = process.argv.includes("--apply");
if (!through || !Number.isInteger(expectApplied) || !expectRef) {
  console.error("usage: migrate-batch.mjs --through <tag> --expect-applied <n> --expect-ref <ref> [--apply]");
  process.exit(2);
}

const url = process.env.DATABASE_URL_DIRECT;
if (!url) throw new Error("DATABASE_URL_DIRECT is not set (run with --env-file=<env file>)");
const supabaseRef = new URL(process.env.NEXT_PUBLIC_SUPABASE_URL ?? "https://unset").hostname.split(".")[0];
const userRef = decodeURIComponent(new URL(url).username).split(".")[1];
const fail = (msg) => {
  console.error(`REFUSED: ${msg}`);
  process.exit(1);
};
if (supabaseRef !== expectRef) fail(`NEXT_PUBLIC_SUPABASE_URL points at a different project (…${supabaseRef.slice(-4)})`);
if (userRef !== expectRef) fail(`DATABASE_URL_DIRECT points at a different project (…${String(userRef).slice(-4)})`);

const journal = JSON.parse(readFileSync("drizzle/meta/_journal.json", "utf8"));
const entries = journal.entries;
const fileHash = (tag) => createHash("sha256").update(readFileSync(`drizzle/${tag}.sql`, "utf8")).digest("hex");
const targetIdx = entries.findIndex((e) => e.tag === through);
if (targetIdx < 0) fail(`${through} is not a migration in drizzle/meta/_journal.json`);

const ROLLBACK = new Error("rollback");
async function state() {
  const sql = postgres(url, { max: 1, onnotice: () => {} });
  try {
    let out;
    await sql
      .begin("read only", async (tx) => {
        const rows = await tx`select hash from drizzle.__drizzle_migrations order by created_at, id`;
        const [c] = await tx`select (select count(*)::int from public.workspaces) workspaces,
          (select count(*)::int from auth.users) users, (select count(*)::int from storage.objects) files`;
        out = { hashes: rows.map((r) => r.hash), counts: c };
        throw ROLLBACK;
      })
      .catch((e) => {
        if (e !== ROLLBACK) throw e;
      });
    return out;
  } finally {
    await sql.end({ timeout: 5 });
  }
}
function checkApplied(hashes, n) {
  if (hashes.length !== n) return `${hashes.length} migrations applied, expected ${n}`;
  for (let i = 0; i < n; i++) if (hashes[i] !== fileHash(entries[i].tag)) return `applied migration ${i} doesn't match ${entries[i].tag}`;
  return null;
}

const before = await state();
const problem = checkApplied(before.hashes, expectApplied);
if (problem) fail(problem);
if (targetIdx < expectApplied) fail(`${through} is already applied`);
const { workspaces, users, files } = before.counts;
if (workspaces || users || files) fail(`the database isn't empty (${workspaces} workspaces, ${users} users, ${files} files)`);

const batch = entries.slice(expectApplied, targetIdx + 1).map((e) => e.tag);
console.log(`target …${expectRef.slice(-4)}: ${expectApplied} applied (match the repo), empty`);
console.log(`batch: ${batch.join(", ")}`);
if (!apply) {
  console.log("check only (no --apply): nothing changed");
  process.exit(0);
}

// Temporary migrations folder: the same files, a journal ending at --through.
const dir = mkdtempSync(path.join(tmpdir(), "workpilot-migrate-"));
try {
  mkdirSync(path.join(dir, "drizzle", "meta"), { recursive: true });
  for (const e of entries.slice(0, targetIdx + 1)) cpSync(`drizzle/${e.tag}.sql`, path.join(dir, "drizzle", `${e.tag}.sql`));
  writeFileSync(path.join(dir, "drizzle", "meta", "_journal.json"), JSON.stringify({ ...journal, entries: entries.slice(0, targetIdx + 1) }, null, 2));
  const config = path.join(dir, "drizzle.batch.config.mjs");
  writeFileSync(
    config,
    `export default { dialect: "postgresql", out: ${JSON.stringify(path.join(dir, "drizzle"))}, schema: ${JSON.stringify(path.resolve("src/db/schema.ts"))}, dbCredentials: { url: process.env.DATABASE_URL_DIRECT }, strict: true, verbose: true };\n`,
  );
  console.log(`applying ${batch.length} migration(s) in one transaction…`);
  const r = spawnSync(process.execPath, ["node_modules/drizzle-kit/bin.cjs", "migrate", "--config", pathToFileURL(config).pathname.replace(/^\/([A-Za-z]:)/, "$1")], {
    stdio: ["ignore", "pipe", "pipe"],
    env: process.env,
    encoding: "utf8",
  });
  const scrub = (s) => String(s ?? "").replace(/postgres(ql)?:\/\/\S+/g, "<url>");
  if (r.status !== 0) {
    console.error(scrub(r.stdout).slice(-2000), scrub(r.stderr).slice(-2000));
    fail(`drizzle-kit migrate failed (exit ${r.status}); nothing from this batch is applied (one transaction)`);
  }
} finally {
  rmSync(dir, { recursive: true, force: true });
}

const after = await state();
const afterProblem = checkApplied(after.hashes, targetIdx + 1);
if (afterProblem) fail(`after migrating: ${afterProblem}`);
console.log(`done: ${targetIdx + 1} migrations applied, all match the repo; still empty: ${JSON.stringify(after.counts)}`);
