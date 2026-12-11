// Restore drill (docs/backup-plan.md, section 5) on the LOCAL throwaway
// server ONLY: 127.0.0.1:55433, data folder %USERPROFILE%\workpilot-backup-drill\pgdata.
//
//   node scripts/db/restore-drill.mjs --phase check          --plain <folder>
//   node scripts/db/restore-drill.mjs --phase restore        --plain <folder>
//   node scripts/db/restore-drill.mjs --phase auth-roundtrip
//   node scripts/db/restore-drill.mjs --phase drop
//
// <folder> holds the DECRYPTED app.dump, auth-users.csv and auth-identities.csv
// and must be inside %USERPROFILE%\workpilot-backup-drill.
//
// Phases:
//   check           read-only: proves it's the drill server, lists the dump's
//                   table-data entries, reads the CSV headers. Changes nothing.
//   restore         A = the documented procedure (stand-ins, migrations, account
//                   CSVs, app.dump data); B = app.dump restored whole. Compares
//                   A and B (structure, migration history, row counts), runs
//                   audit.mjs and the RLS suite (rolled back) on A.
//   auth-roundtrip  synthetic accounts only (…@drill.test): C gets them, the
//                   workflow's exact \copy commands export them, D loads them
//                   with the documented SQL, and C and D must match row for row.
//   drop            drops drill_a, drill_b, drill_c, drill_d (and nothing else).
//
// Safety:
//   - Connection settings come ONLY from .env.drill.local (DRILL_PG_* keys);
//     host must be 127.0.0.1, port 55433. Every connection then asks the
//     server itself for its address, port and data folder, and refuses
//     anything but the drill server (and any server with Supabase's roles).
//   - Creates and drops only drill_a..drill_d. Never touches development or
//     production: child programs get a minimal environment holding only the
//     drill settings (DATABASE_URL*, PG*), with the Supabase URL/key set to
//     empty so audit.mjs/test-rls.mjs can't fall back to .env.local.
//   - Prints counts, names and PASS/FAIL only. Never row contents, never the
//     password (scrubbed from all child output), never a connection string.

import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import postgres from "postgres";

export const HOST = "127.0.0.1";
export const PORT = 55433;
export const DRILL_ROOT = path.join(homedir(), "workpilot-backup-drill");
export const PGDATA = path.join(DRILL_ROOT, "pgdata");
export const DRILL_DBS = ["drill_a", "drill_b", "drill_c", "drill_d"];
const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const ENV_FILE = path.join(REPO, ".env.drill.local");
const BIN = path.join(process.env.ProgramFiles || "C:\\Program Files", "PostgreSQL", "17", "bin");
const STUB = path.join(REPO, "scripts", "db", "drill", "supabase-stub.sql");

// The documented account load (docs/backup-plan.md, section 5, step 4). Keep in step.
export const AUTH_LOAD_SQL = String.raw`SET session_replication_role = replica;
CREATE TEMP TABLE s_users (LIKE auth.users);
\copy s_users FROM 'auth-users.csv' WITH (FORMAT csv, HEADER match)
SELECT format('INSERT INTO auth.users (%1$s) SELECT %1$s FROM s_users', string_agg(quote_ident(column_name), ', ' ORDER BY ordinal_position))
  FROM information_schema.columns WHERE table_schema = 'auth' AND table_name = 'users' AND is_generated = 'NEVER' \gexec
CREATE TEMP TABLE s_identities (LIKE auth.identities);
\copy s_identities FROM 'auth-identities.csv' WITH (FORMAT csv, HEADER match)
SELECT format('INSERT INTO auth.identities (%1$s) SELECT %1$s FROM s_identities', string_agg(quote_ident(column_name), ', ' ORDER BY ordinal_position))
  FROM information_schema.columns WHERE table_schema = 'auth' AND table_name = 'identities' AND is_generated = 'NEVER' \gexec
`;

// ---------- guards (exported for the static tests) ----------
export function parseDrillEnv(text) {
  const o = {};
  for (const line of String(text).split(/\r?\n/)) {
    const m = line.match(/^([A-Z0-9_]+)=(.*)$/);
    if (m) o[m[1]] = m[2];
  }
  const other = Object.keys(o).filter((k) => !k.startsWith("DRILL_PG_"));
  if (other.length) throw new Error(`.env.drill.local has unexpected settings: ${other.join(", ")}`);
  if (o.DRILL_PG_HOST !== HOST) throw new Error("DRILL_PG_HOST must be 127.0.0.1");
  if (o.DRILL_PG_PORT !== String(PORT)) throw new Error("DRILL_PG_PORT must be 55433");
  if (o.DRILL_PG_USER !== "postgres") throw new Error("DRILL_PG_USER must be postgres");
  if (!/^[A-Za-z0-9]{40}$/.test(o.DRILL_PG_PASSWORD ?? "")) throw new Error("DRILL_PG_PASSWORD must be 40 letters and digits");
  return { user: o.DRILL_PG_USER, password: o.DRILL_PG_PASSWORD };
}

const norm = (p) => path.resolve(String(p)).replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();

export function checkIdentity(row) {
  const problems = [];
  if (String(row.addr) !== HOST) problems.push(`server address is ${row.addr}`);
  if (Number(row.port) !== PORT) problems.push(`server port is ${row.port}`);
  if (norm(row.data_directory) !== norm(PGDATA)) problems.push("server data folder isn't the drill's pgdata");
  if (Number(row.supabase_roles) !== 0) problems.push("server has Supabase roles");
  if (!/^PostgreSQL 17\./.test(String(row.version))) problems.push("server isn't PostgreSQL 17");
  return problems;
}

export function assertDrillDb(name) {
  if (name !== "postgres" && !DRILL_DBS.includes(name)) throw new Error(`refusing database ${name}: only ${DRILL_DBS.join(", ")}`);
  return name;
}

export function scrub(text, password) {
  let s = String(text ?? "");
  if (password) s = s.split(password).join("<pw>");
  return s.replace(/postgres(ql)?:\/\/\S+/gi, "<url>");
}

export function insideDrillRoot(dir) {
  const real = norm(realpathSync(dir));
  return real.startsWith(norm(DRILL_ROOT) + "/") && !real.startsWith(norm(PGDATA));
}

// ---------- helpers ----------
const results = [];
const check = (name, ok, detail = "") => {
  results.push({ ok, name, detail });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  [${detail}]` : ""}`);
  return ok;
};
const say = (m) => console.log(m);
const sha256 = (s) => createHash("sha256").update(s).digest("hex");

async function connect(cfg, db) {
  const sql = postgres({ host: HOST, port: PORT, user: cfg.user, password: cfg.password, database: assertDrillDb(db), ssl: false, max: 1, onnotice: () => {}, connection: { application_name: "workpilot-restore-drill" } });
  const [row] = await sql`select host(inet_server_addr()) addr, inet_server_port() port, current_setting('data_directory') data_directory,
      (select count(*)::int from pg_roles where rolname like 'supabase%') supabase_roles, version()`;
  const problems = checkIdentity(row);
  if (problems.length) {
    await sql.end({ timeout: 2 });
    throw new Error(`refusing: not the drill server (${problems.join("; ")})`);
  }
  return sql;
}

function childEnv(cfg, db, extra = {}) {
  assertDrillDb(db);
  const keep = ["SystemRoot", "SYSTEMROOT", "windir", "PATH", "Path", "PATHEXT", "TEMP", "TMP", "USERPROFILE", "HOMEDRIVE", "HOMEPATH", "APPDATA", "LOCALAPPDATA", "ComSpec", "NUMBER_OF_PROCESSORS", "PROCESSOR_ARCHITECTURE"];
  const env = {};
  for (const k of keep) if (process.env[k] !== undefined) env[k] = process.env[k];
  const url = `postgresql://${cfg.user}:${cfg.password}@${HOST}:${PORT}/${db}`;
  return {
    ...env,
    PGHOST: HOST, PGPORT: String(PORT), PGUSER: cfg.user, PGPASSWORD: cfg.password, PGDATABASE: db, PGSSLMODE: "disable",
    PGAPPNAME: "workpilot-restore-drill",
    // Present (so dotenv in test-rls/audit never fills them from .env.local) and pointing at the drill only.
    DATABASE_URL: url, DATABASE_URL_DIRECT: url, NEXT_PUBLIC_SUPABASE_URL: "", NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "",
    ...extra,
  };
}

function run(cfg, db, exe, args, { cwd = REPO, input, extraEnv } = {}) {
  const file = exe === "node" ? process.execPath : path.join(BIN, `${exe}.exe`);
  const r = spawnSync(file, args, { cwd, input, env: childEnv(cfg, db, extraEnv), encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });
  return { status: r.status, out: scrub(`${r.stdout ?? ""}${r.stderr ?? ""}${r.error ? r.error.message : ""}`, cfg.password) };
}

// Error output from psql/pg_restore can quote row VALUES (DETAIL/CONTEXT lines,
// "invalid input … \"value\""). Keep only the error lines themselves, drop
// DETAIL/CONTEXT/HINT/LINE, and blank anything quoted or in Key (…)=(…).
export function safeTail(s, n = 6) {
  return String(s)
    .split(/\r?\n/)
    .filter((l) => l.trim() && !/^\s*(DETAIL|CONTEXT|HINT|LINE \d+|QUERY|\^)/.test(l) && !/^\s+/.test(l))
    .map((l) =>
      l
        .replace(/\)=\(.*?\)/g, ")=(<value>)")
        .replace(/"[^"]*"/g, '"<value>"')
        .replace(/'[^']*'/g, "'<value>'")
        .slice(0, 200),
    )
    .slice(-n)
    .join(" | ");
}
const tail = safeTail;

function plainFolder() {
  const i = process.argv.indexOf("--plain");
  const dir = i > -1 ? process.argv[i + 1] : undefined;
  if (!dir || !existsSync(dir)) throw new Error("--plain <folder with the decrypted files> is required");
  if (!insideDrillRoot(dir)) throw new Error(`--plain must be inside ${DRILL_ROOT} (and not pgdata)`);
  for (const f of ["app.dump", "auth-users.csv", "auth-identities.csv"]) if (!existsSync(path.join(dir, f))) throw new Error(`${f} is missing from --plain`);
  return path.resolve(dir);
}

function expectedTables() {
  const set = new Set(["drizzle.__drizzle_migrations"]);
  for (const f of readdirSync(path.join(REPO, "drizzle")).filter((n) => n.endsWith(".sql"))) {
    for (const m of readFileSync(path.join(REPO, "drizzle", f), "utf8").matchAll(/CREATE TABLE (?:IF NOT EXISTS )?(?:"public"\.|public\.)?"?([a-z_]+)"?\s*\(/g)) set.add(`public.${m[1]}`);
  }
  return set;
}

// Counts CSV records (quoted fields may contain line breaks); never keeps the data.
function csvRecords(file) {
  const s = readFileSync(file, "utf8");
  let records = 0;
  let inQuotes = false;
  let sawChar = false;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (ch === '"') inQuotes = !inQuotes;
    else if (ch === "\n" && !inQuotes) {
      if (sawChar) records++;
      sawChar = false;
      continue;
    }
    if (ch !== "\r") sawChar = true;
  }
  if (sawChar) records++;
  return Math.max(0, records - 1); // minus the header row
}

function dumpTableData(cfg, dump) {
  const r = run(cfg, "postgres", "pg_restore", ["--list", dump]);
  if (r.status !== 0) throw new Error(`pg_restore --list failed: ${tail(r.out)}`);
  return [...r.out.matchAll(/TABLE DATA (\S+) (\S+)/g)].map((m) => `${m[1]}.${m[2]}`);
}

// A whole-dump restore into an empty database: pg_dump --schema=public writes
// "CREATE SCHEMA public", which every new database already has. Drop exactly
// that one table-of-contents entry (and nothing else) from the restore list.
export function withoutPublicSchemaEntry(listText) {
  const lines = String(listText).split(/\r?\n/);
  const isPublicSchema = (l) => /^\d+; \d+ \d+ SCHEMA - public \S+$/.test(l.trim());
  const removed = lines.filter(isPublicSchema);
  return { list: lines.filter((l) => !isPublicSchema(l)).join("\n"), removed: removed.length };
}

// Objects that exist in production's public schema because SUPABASE created
// them (not WorkPilot's migrations). pg_dump copies them; a database built
// from the migrations doesn't have them. Ignored in the A-vs-B comparison
// only; every Supabase project already has them.
export const SUPABASE_ONLY_FUNCTIONS = [
  {
    schema: "public",
    name: "rls_auto_enable",
    why: "Supabase's event-trigger function behind the ensure_rls trigger: turns on row-level security for tables created later. Created by Supabase, not by WorkPilot.",
  },
];
const isSupabaseOnlyFunction = (row) => SUPABASE_ONLY_FUNCTIONS.some((f) => row.startsWith(`${f.schema} | ${f.name} | `));

function repoMigrationHashes() {
  const journal = JSON.parse(readFileSync(path.join(REPO, "drizzle", "meta", "_journal.json"), "utf8"));
  return journal.entries.map((e) => sha256(readFileSync(path.join(REPO, "drizzle", `${e.tag}.sql`), "utf8")));
}

async function createDb(admin, name) {
  assertDrillDb(name);
  if (name === "postgres") throw new Error("refusing to create postgres");
  const [e] = await admin`select count(*)::int n from pg_database where datname = ${name}`;
  if (e.n) throw new Error(`${name} already exists: run --phase drop first`);
  await admin.unsafe(`create database ${name}`); // name is one of the four fixed drill names
}

function applyStub(cfg, db) {
  const r = run(cfg, db, "psql", ["-X", "-q", "-v", "ON_ERROR_STOP=1", "-f", STUB]);
  if (!check(`${db}: Supabase stand-ins loaded`, r.status === 0, r.status === 0 ? "" : tail(r.out))) throw new Error("stand-ins failed");
}

function migrate(cfg, db) {
  const dir = mkdtempSync(path.join(tmpdir(), "wp-drill-migrate-"));
  try {
    const config = path.join(dir, "drizzle.drill.config.mjs");
    writeFileSync(config, `export default { dialect: "postgresql", out: ${JSON.stringify(path.join(REPO, "drizzle"))}, schema: ${JSON.stringify(path.join(REPO, "src", "db", "schema.ts"))}, dbCredentials: { url: process.env.DRILL_DATABASE_URL }, strict: true, verbose: false };\n`);
    const cfgPath = pathToFileURL(config).pathname.replace(/^\/([A-Za-z]:)/, "$1");
    const url = `postgresql://${cfg.user}:${cfg.password}@${HOST}:${PORT}/${assertDrillDb(db)}`;
    const r = run(cfg, db, "node", [path.join(REPO, "node_modules", "drizzle-kit", "bin.cjs"), "migrate", "--config", cfgPath], { extraEnv: { DRILL_DATABASE_URL: url } });
    if (!check(`${db}: migrations 0000-0020 applied (drizzle-kit)`, r.status === 0, r.status === 0 ? "" : tail(r.out))) throw new Error("migrations failed");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

async function checkMigrationHistory(sql, db) {
  const rows = await sql`select hash from drizzle.__drizzle_migrations order by created_at, id`;
  const want = repoMigrationHashes();
  return check(`${db}: migration history = the repo's ${want.length} files (sha256)`, rows.length === want.length && rows.every((r, i) => r.hash === want[i]), `${rows.length} rows`);
}

function loadAuthCsv(cfg, db, folder) {
  const r = run(cfg, db, "psql", ["-X", "-q", "-v", "ON_ERROR_STOP=1"], { cwd: folder, input: AUTH_LOAD_SQL });
  return check(`${db}: account CSVs loaded with the documented SQL (HEADER match, triggers off, computed columns skipped)`, r.status === 0, r.status === 0 ? "" : tail(r.out));
}

async function structure(sql) {
  const schemas = ["public", "private", "drizzle"];
  const q = async (text) => (await sql.unsafe(text, [schemas])).map((r) => Object.values(r).map((v) => (v === null ? "-" : String(v))).join(" | ")).sort();
  return {
    tables: await q(`select n.nspname, c.relname, c.relkind, c.relrowsecurity, c.relforcerowsecurity from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = any($1) and c.relkind in ('r','p','v','m','S')`),
    columns: await q(`select n.nspname, c.relname, a.attname, format_type(a.atttypid, a.atttypmod), a.attnotnull, coalesce(pg_get_expr(d.adbin, d.adrelid), ''), a.attgenerated, a.attidentity from pg_attribute a join pg_class c on c.oid = a.attrelid join pg_namespace n on n.oid = c.relnamespace left join pg_attrdef d on d.adrelid = a.attrelid and d.adnum = a.attnum where n.nspname = any($1) and c.relkind in ('r','p','v') and a.attnum > 0 and not a.attisdropped`),
    constraints: await q(`select n.nspname, c.conrelid::regclass::text, c.conname, pg_get_constraintdef(c.oid) from pg_constraint c join pg_namespace n on n.oid = c.connamespace where n.nspname = any($1)`),
    indexes: await q(`select schemaname, tablename, indexname, indexdef from pg_indexes where schemaname = any($1)`),
    policies: await q(`select schemaname, tablename, policyname, permissive, roles::text, cmd, coalesce(qual, ''), coalesce(with_check, '') from pg_policies where schemaname = any($1)`),
    functions: await q(`select n.nspname, p.proname, pg_get_function_identity_arguments(p.oid), md5(pg_get_functiondef(p.oid)), p.prosecdef, coalesce(array_to_string(p.proconfig, ','), '') from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = any($1) and p.prokind in ('f','p')`),
    triggers: await q(`select n.nspname, c.relname, t.tgname, pg_get_triggerdef(t.oid) from pg_trigger t join pg_class c on c.oid = t.tgrelid join pg_namespace n on n.oid = c.relnamespace where n.nspname = any($1) and not t.tgisinternal`),
    types: await q(`select n.nspname, t.typname, coalesce((select string_agg(e.enumlabel, ',' order by e.enumsortorder) from pg_enum e where e.enumtypid = t.oid), '') from pg_type t join pg_namespace n on n.oid = t.typnamespace where n.nspname = any($1) and t.typtype in ('e','d','c') and not exists (select 1 from pg_class c where c.reltype = t.oid)`),
    views: await q(`select schemaname, viewname, md5(definition) from pg_views where schemaname = any($1)`),
  };
}

async function rowCounts(sql) {
  const tables = await sql`select quote_ident(n.nspname) || '.' || quote_ident(c.relname) t from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname in ('public','private','drizzle') and c.relkind in ('r','p') order by 1`;
  const out = {};
  for (const { t } of tables) out[t] = Number((await sql.unsafe(`select count(*) n from ${t}`))[0].n);
  return out;
}

// ---------- phases ----------
async function phaseCheck(cfg) {
  const folder = plainFolder();
  const admin = await connect(cfg, "postgres");
  try {
    check("connected to the drill server (127.0.0.1:55433, drill pgdata, no Supabase roles, PostgreSQL 17)", true);
    const dbs = (await admin`select datname from pg_database where not datistemplate order by 1`).map((r) => r.datname);
    say(`  databases now: ${dbs.join(", ")}`);
  } finally {
    await admin.end({ timeout: 5 });
  }
  const entries = dumpTableData(cfg, path.join(folder, "app.dump"));
  const want = expectedTables();
  const missing = [...want].filter((t) => !entries.includes(t));
  check(`app.dump has ${want.size} table-data entries (${want.size - 1} app tables + migration history)`, entries.length === want.size && missing.length === 0, `${entries.length} found${missing.length ? `; missing ${missing.join(", ")}` : ""}`);
  for (const f of ["auth-users.csv", "auth-identities.csv"]) {
    const header = readFileSync(path.join(folder, f), "utf8").split(/\r?\n/, 1)[0];
    say(`  ${f}: header with ${header.split(",").length} columns; ${csvRecords(path.join(folder, f))} record(s)`);
  }
}

async function phaseRestore(cfg) {
  const folder = plainFolder();
  const dump = path.join(folder, "app.dump");
  const admin = await connect(cfg, "postgres");
  try {
    const entries = dumpTableData(cfg, dump);
    const want = expectedTables();
    check(`app.dump: ${want.size} table-data entries, exactly the expected tables`, entries.length === want.size && [...want].every((t) => entries.includes(t)), `${entries.length} found`);

    // A: the documented restore procedure.
    say("\n--- A (drill_a): documented procedure");
    await createDb(admin, "drill_a");
    applyStub(cfg, "drill_a");
    migrate(cfg, "drill_a");
    const a = await connect(cfg, "drill_a");
    try {
      await checkMigrationHistory(a, "drill_a");
      const csvUsers = csvRecords(path.join(folder, "auth-users.csv"));
      const csvIdentities = csvRecords(path.join(folder, "auth-identities.csv"));
      loadAuthCsv(cfg, "drill_a", folder);
      const [ac] = await a`select (select count(*)::int from auth.users) u, (select count(*)::int from auth.identities) i`;
      check("drill_a: account counts = the CSVs' record counts", ac.u === csvUsers && ac.i === csvIdentities, `users ${ac.u}/${csvUsers}, identities ${ac.i}/${csvIdentities}`);
      const r = run(cfg, "drill_a", "pg_restore", ["--data-only", "--no-owner", "--schema=public", "--schema=private", "--exit-on-error", "-d", "drill_a", dump], { extraEnv: { PGOPTIONS: "-c session_replication_role=replica" } });
      check("drill_a: app.dump data loaded (public, private; triggers off)", r.status === 0, r.status === 0 ? "" : tail(r.out));

      // B: the dump restored whole (its own copy of the structure).
      say("\n--- B (drill_b): app.dump restored whole");
      await createDb(admin, "drill_b");
      applyStub(cfg, "drill_b");
      const listed = run(cfg, "drill_b", "pg_restore", ["--list", dump]);
      if (listed.status !== 0) throw new Error(`pg_restore --list failed: ${tail(listed.out)}`);
      const { list, removed } = withoutPublicSchemaEntry(listed.out);
      check('drill_b: restore list skips exactly one entry, "SCHEMA - public" (already in every new database)', removed === 1, `${removed} removed`);
      const listDir = mkdtempSync(path.join(DRILL_ROOT, "restore-list-"));
      let rb;
      try {
        const listFile = path.join(listDir, "app.list");
        writeFileSync(listFile, list);
        rb = run(cfg, "drill_b", "pg_restore", ["--no-owner", "--no-privileges", "--exit-on-error", "-L", listFile, "-d", "drill_b", dump]);
      } finally {
        rmSync(listDir, { recursive: true, force: true });
      }
      check("drill_b: app.dump restored (structure + data + migration history) with no errors at all", rb.status === 0 && !/errors ignored/i.test(rb.out), rb.status === 0 ? "" : tail(rb.out, 8));
      const b = await connect(cfg, "drill_b");
      try {
        await checkMigrationHistory(b, "drill_b");
        say("\n--- A vs B");
        const sa = await structure(a);
        const sb = await structure(b);
        // Supabase's own functions: must be absent from A, present in B (from the dump), and nothing else is excused.
        const supaA = sa.functions.filter(isSupabaseOnlyFunction);
        const supaB = sb.functions.filter(isSupabaseOnlyFunction);
        check(`Supabase-only function(s) excluded from the comparison: ${SUPABASE_ONLY_FUNCTIONS.map((f) => `${f.schema}.${f.name}`).join(", ")} (in B from the dump, not in A)`, supaA.length === 0 && supaB.length === SUPABASE_ONLY_FUNCTIONS.length, `A ${supaA.length}, B ${supaB.length}`);
        sb.functions = sb.functions.filter((x) => !isSupabaseOnlyFunction(x));
        for (const k of Object.keys(sa)) {
          const onlyA = sa[k].filter((x) => !sb[k].includes(x));
          const onlyB = sb[k].filter((x) => !sa[k].includes(x));
          check(`structure: ${k} identical (${sa[k].length})`, onlyA.length === 0 && onlyB.length === 0, [...onlyA.slice(0, 2).map((x) => `only A: ${x.slice(0, 120)}`), ...onlyB.slice(0, 2).map((x) => `only B: ${x.slice(0, 120)}`)].join(" ; "));
        }
        const ca = await rowCounts(a);
        const cb = await rowCounts(b);
        const diff = Object.keys({ ...ca, ...cb }).filter((t) => ca[t] !== cb[t]);
        const total = Object.values(cb).reduce((x, y) => x + y, 0);
        check(`row counts identical in every table (${Object.keys(cb).length} tables, ${total} rows incl. ${cb["drizzle.__drizzle_migrations"] ?? 0} migration entries)`, diff.length === 0, diff.slice(0, 4).join(", "));
      } finally {
        await b.end({ timeout: 5 });
      }
    } finally {
      await a.end({ timeout: 5 });
    }

    say("\n--- checks on A");
    const au = run(cfg, "drill_a", "node", [path.join(REPO, "scripts", "db", "audit.mjs")]);
    const am = au.out.match(/(\d+) fail, (\d+) warn/);
    const flagged = au.out.split(/\r?\n/).filter((l) => /^(FAIL|WARN)\b/.test(l)).map((l) => l.replace(/\s+/g, " ").slice(0, 160));
    check("drill_a: db:audit (security checks)", !!am && am[1] === "0", am ? `${am[1]} fail, ${am[2]} warn${flagged.length ? `: ${flagged.join(" ; ")}` : ""}` : tail(au.out));
    const rl = run(cfg, "drill_a", "node", [path.join(REPO, "scripts", "db", "test-rls.mjs")]);
    const rm = [...rl.out.matchAll(/(\d+)\/(\d+) passed/g)].pop();
    const fails = rl.out.split(/\r?\n/).filter((l) => /^FAIL\b/.test(l)).map((l) => l.slice(0, 140));
    check("drill_a: RLS security suite (rolled back)", !!rm && rm[1] === rm[2] && rl.status === 0, rm ? `${rm[1]}/${rm[2]}${fails.length ? `: ${fails.slice(0, 3).join(" ; ")}` : ""}` : tail(rl.out));
  } finally {
    await admin.end({ timeout: 5 });
  }
}

async function phaseAuthRoundtrip(cfg) {
  // The backup job lives in the private backup-only repository, checked out
  // next to this one (or set BACKUP_WORKFLOW to its backup.yml).
  const yml = readFileSync(process.env.BACKUP_WORKFLOW ?? path.join(REPO, "..", "workpilot-backups", ".github", "workflows", "backup.yml"), "utf8");
  const cmds = [...yml.matchAll(/-c "(\\copy \(select \* from backup_export\.auth_(?:users|identities)\) to 'plain\/auth-(?:users|identities)\.csv' with \(format csv, header\))"/g)].map((m) => m[1]);
  if (cmds.length !== 2) throw new Error("couldn't find the workflow's two \\copy commands in backup.yml");
  const admin = await connect(cfg, "postgres");
  const work = mkdtempSync(path.join(DRILL_ROOT, "roundtrip-"));
  try {
    say("--- C (drill_c): synthetic accounts, exported with the workflow's own commands");
    await createDb(admin, "drill_c");
    applyStub(cfg, "drill_c");
    migrate(cfg, "drill_c");
    const c = await connect(cfg, "drill_c");
    const d0 = { users: 0, identities: 0 };
    try {
      await c.unsafe(`create schema backup_export;
        create view backup_export.auth_users as select * from auth.users;
        create view backup_export.auth_identities as select * from auth.identities;`);
      // Synthetic only: awkward values on purpose (commas, quotes, line breaks, Unicode, JSON, NULLs).
      const users = [
        { email: "drill-1@drill.test", name: 'Drill, "One" O\'Brien\nsecond line', confirmed: true, phone: null },
        { email: "Drill.Two+tag@drill.test", name: "Zoë Ünicode ✓ – drill", confirmed: false, phone: "15550000002" },
        { email: "drill-3@drill.test", name: "", confirmed: true, phone: "15550000003" },
      ];
      for (const u of users) {
        const [row] = await c`insert into auth.users (instance_id, id, aud, role, email, encrypted_password, email_confirmed_at,
            raw_app_meta_data, raw_user_meta_data, is_super_admin, created_at, updated_at, phone, phone_confirmed_at)
          values ('00000000-0000-0000-0000-000000000000', gen_random_uuid(), 'authenticated', 'authenticated', ${u.email},
            '$2a$10$drilldrilldrilldrilldrilldrilldrilldrilldrilldrillu', ${u.confirmed ? new Date("2026-12-01T10:00:00Z") : null},
            ${c.json({ provider: "email", providers: ["email"] })}, ${c.json({ name: u.name, note: "synthetic drill account" })}, false,
            now(), now(), ${u.phone}, ${u.phone ? new Date("2026-12-01T09:00:00Z") : null})
          returning id`;
        await c`insert into auth.identities (provider_id, user_id, identity_data, provider, last_sign_in_at, created_at, updated_at)
          values (${row.id}::text, ${row.id}, ${c.json({ sub: row.id, email: u.email.toUpperCase(), email_verified: u.confirmed })}, 'email', null, now(), now())`;
      }
      const [cc] = await c`select (select count(*)::int from auth.users) u, (select count(*)::int from auth.identities) i, (select count(*)::int from public.users) p`;
      d0.users = cc.u;
      d0.identities = cc.i;
      check("drill_c: 3 synthetic accounts (sign-up trigger made 3 profiles)", cc.u === 3 && cc.i === 3 && cc.p === 3, `users ${cc.u}, identities ${cc.i}, profiles ${cc.p}`);
      mkdirSync(path.join(work, "plain"));
      const ex = run(cfg, "drill_c", "psql", ["-X", "-q", "-v", "ON_ERROR_STOP=1", "-c", cmds[0], "-c", cmds[1]], { cwd: work });
      check("exported with backup.yml's exact \\copy commands", ex.status === 0, ex.status === 0 ? "" : tail(ex.out));
      check("CSV record counts = 3 and 3", csvRecords(path.join(work, "plain", "auth-users.csv")) === 3 && csvRecords(path.join(work, "plain", "auth-identities.csv")) === 3);

      say("\n--- D (drill_d): loaded with the documented restore SQL");
      await createDb(admin, "drill_d");
      applyStub(cfg, "drill_d");
      migrate(cfg, "drill_d");
      loadAuthCsv(cfg, "drill_d", path.join(work, "plain"));
      const d = await connect(cfg, "drill_d");
      try {
        const digest = async (s) => (await s`select (select md5(string_agg(t::text, '|' order by t.id)) from auth.users t) u, (select md5(string_agg(t::text, '|' order by t.id)) from auth.identities t) i`)[0];
        const [hc, hd] = [await digest(c), await digest(d)];
        check("auth.users: every row and column identical in C and D (incl. recomputed confirmed_at)", !!hc.u && hc.u === hd.u);
        check("auth.identities: every row and column identical in C and D (incl. recomputed email)", !!hc.i && hc.i === hd.i);
        const [g] = await d`select (select count(*)::int from auth.users where confirmed_at is distinct from least(email_confirmed_at, phone_confirmed_at)) bad_u,
            (select count(*)::int from auth.identities where email is distinct from lower(identity_data ->> 'email')) bad_i,
            (select count(*)::int from public.users) profiles`;
        check("computed columns recalculated by Postgres in D", g.bad_u === 0 && g.bad_i === 0);
        check("no duplicate profiles from triggers in D (profiles come from app.dump in a real restore)", g.profiles === 0, `${g.profiles} profiles`);
      } finally {
        await d.end({ timeout: 5 });
      }
    } finally {
      await c.end({ timeout: 5 });
    }
  } finally {
    rmSync(work, { recursive: true, force: true });
    check("synthetic CSV folder deleted", !existsSync(work));
    await admin.end({ timeout: 5 });
  }
}

async function phaseDrop(cfg) {
  const admin = await connect(cfg, "postgres");
  try {
    for (const name of DRILL_DBS) await admin.unsafe(`drop database if exists ${assertDrillDb(name)} with (force)`);
    const [left] = await admin`select count(*)::int n from pg_database where datname like 'drill\_%'`;
    check("drill_a..drill_d dropped", left.n === 0);
  } finally {
    await admin.end({ timeout: 5 });
  }
}

async function main() {
  const i = process.argv.indexOf("--phase");
  const phase = i > -1 ? process.argv[i + 1] : undefined;
  const phases = { check: phaseCheck, restore: phaseRestore, "auth-roundtrip": phaseAuthRoundtrip, drop: phaseDrop };
  if (!phases[phase]) {
    console.error("usage: restore-drill.mjs --phase check|restore|auth-roundtrip|drop [--plain <folder>]");
    process.exit(2);
  }
  let cfg;
  try {
    cfg = parseDrillEnv(readFileSync(ENV_FILE, "utf8"));
    await phases[phase](cfg);
  } catch (e) {
    check(`phase ${phase} ran to the end`, false, `stopped: ${scrub(e.message, cfg?.password).slice(0, 300)}`);
  }
  const failed = results.filter((r) => !r.ok).length;
  console.log(failed ? `\n${failed} FAILED` : `\nall ${results.length} checks passed`);
  process.exit(failed ? 1 : 0);
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) await main();
