// Safe local check (no database, no network): the backup workflow is valid
// YAML with the expected structure, and its integrity check lists every
// table the migrations create in the public schema, so a new table can't be
// silently left out of the backup check.
//
//   node scripts/ci/check-backup-tables.mjs
import { readFileSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const yaml = require("js-yaml");

const wf = yaml.load(readFileSync(".github/workflows/backup.yml", "utf8"));
const problems = [];
const steps = wf?.jobs?.backup?.steps ?? [];
if (!wf?.on?.schedule?.[0]?.cron) problems.push("no schedule");
if (wf?.permissions?.contents !== "read") problems.push("permissions should be contents: read");
for (const name of ["Check configuration", "Install PostgreSQL 17 client and age", "Dump database", "Encrypt", "Keep encrypted backup (30 days)"]) {
  if (!steps.some((s) => s.name === name)) problems.push(`missing step: ${name}`);
}
const dump = steps.find((s) => s.name === "Dump database")?.run ?? "";
const listed = new Set((dump.match(/for t in ([\s\S]*?); do/)?.[1] ?? "").replace(/\\n/g, " ").split(/\s+/).filter(Boolean));

// Tables created in public by the migrations (CREATE TABLE "x" or public.x).
const created = new Set();
for (const f of readdirSync("drizzle").filter((n) => n.endsWith(".sql"))) {
  for (const m of readFileSync(`drizzle/${f}`, "utf8").matchAll(/CREATE TABLE (?:IF NOT EXISTS )?(?:"public"\.|public\.)?"?([a-z_]+)"?\s*\(/g)) created.add(m[1]);
}
for (const t of created) if (!listed.has(t)) problems.push(`integrity check doesn't list table: ${t}`);
for (const t of listed) if (!created.has(t)) problems.push(`integrity check lists unknown table: ${t}`);
if (!/encrypt -r "\$AGE_RECIPIENT"/.test(steps.find((s) => s.name === "Encrypt")?.run ?? "")) problems.push("backups are not encrypted to the age recipient");

console.log(`backup workflow: ${steps.length} steps; tables created by migrations: ${created.size}; listed in integrity check: ${listed.size}`);
if (problems.length) { console.log(problems.map((p) => `FAIL ${p}`).join("\n")); process.exit(1); }
console.log("PASS backup workflow is valid YAML and covers every public table");
