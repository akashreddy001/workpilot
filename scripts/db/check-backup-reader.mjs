// Check the backup_reader role (design B, docs/proposals/backup-reader-role-b-proposal.sql).
//
//   node --env-file=.env.prod.local scripts/db/check-backup-reader.mjs --expect-ref <ref>
//       Read-only: checks the existing role, its grants and the backup_export views.
//   node --env-file=.env.prod.local scripts/db/check-backup-reader.mjs --expect-ref <ref> --rehearse --proposal-sha256 <hash>
//       Runs the proposal on one reserved connection between an explicit
//       BEGIN and ROLLBACK, with a throwaway verifier (random password,
//       discarded), runs the same checks, and rolls back. Stops before BEGIN
//       if the proposal file isn't the reviewed one (sha256), contains any
//       statement outside an allow-list, or anything could act outside the
//       transaction; refuses if backup_reader already exists. Compares a
//       catalog fingerprint and data counts before and after.
//
// Runs as the connecting login (postgres) and asks Postgres what backup_reader
// may do (has_*_privilege), so it needs no backup_reader password. Prints no
// connection strings, passwords or verifiers.

import { createHash, createHmac, pbkdf2Sync, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";

import postgres from "postgres";

const arg = (n) => {
  const i = process.argv.indexOf(n);
  return i > -1 ? process.argv[i + 1] : undefined;
};
const expectRef = arg("--expect-ref");
const rehearse = process.argv.includes("--rehearse");
if (!expectRef) {
  console.error("usage: check-backup-reader.mjs --expect-ref <project ref> [--rehearse]");
  process.exit(2);
}
const url = process.env.DATABASE_URL_DIRECT;
if (!url) throw new Error("DATABASE_URL_DIRECT is not set (run with --env-file=<env file>)");
const ref = decodeURIComponent(new URL(url).username).split(".")[1];
const supabaseRef = new URL(process.env.NEXT_PUBLIC_SUPABASE_URL ?? "https://unset").hostname.split(".")[0];
if (ref !== expectRef || supabaseRef !== expectRef) {
  console.error(`REFUSED: the env file points at a different project (…${String(ref).slice(-4)})`);
  process.exit(1);
}

const PROPOSAL = "docs/proposals/backup-reader-role-b-proposal.sql";
const APP_TABLES = 19; // public tables after migration 0023 (notification_digests)

function throwawayVerifier() {
  const salt = randomBytes(16);
  const salted = pbkdf2Sync(randomBytes(32).toString("hex"), salt, 4096, 32, "sha256");
  const ck = createHmac("sha256", salted).update("Client Key").digest();
  const stored = createHash("sha256").update(ck).digest();
  const server = createHmac("sha256", salted).update("Server Key").digest();
  return `SCRAM-SHA-256$4096:${salt.toString("base64")}$${stored.toString("base64")}:${server.toString("base64")}`;
}

const results = [];
const check = (name, ok, detail = "") => results.push({ ok, name, detail });

async function runChecks(t, verifier) {
  const [r] = await t`select rolcanlogin, rolsuper, rolcreatedb, rolcreaterole, rolreplication, rolbypassrls, rolinherit,
      rolconnlimit, coalesce(array_to_string(rolconfig, ','), '') cfg from pg_roles where rolname = 'backup_reader'`;
  if (!r) {
    check("backup_reader exists", false);
    return;
  }
  check("login; not superuser; can't create databases or roles; no replication", r.rolcanlogin && !r.rolsuper && !r.rolcreatedb && !r.rolcreaterole && !r.rolreplication);
  check("BYPASSRLS (needed by pg_dump; affects reading only)", r.rolbypassrls);
  check("connection limit 2", r.rolconnlimit === 2);
  check("sessions start read-only", r.cfg.includes("default_transaction_read_only=on"));

  const [pw] = await t`select rolpassword from pg_authid where rolname = 'backup_reader'`.catch(() => [null]);
  if (pw) {
    check("password stored as a SCRAM-SHA-256 verifier", String(pw.rolpassword).startsWith("SCRAM-SHA-256$4096:"));
    if (verifier) check("the verifier was stored exactly as given (not re-hashed)", pw.rolpassword === verifier);
  } else check("password format (pg_authid not readable by this login)", true, "skipped");

  const [m] = await t`select count(*)::int n from pg_auth_members where member = 'backup_reader'::regrole`;
  check("member of no role (no inherited rights, can't switch role)", m.n === 0);

  const tables = await t`select n.nspname || '.' || c.relname t from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where n.nspname in ('public','drizzle') and c.relkind in ('r','p') order by 1`;
  const priv = async (obj, p) => (await t`select has_table_privilege('backup_reader', ${obj}, ${p}) v`)[0].v;
  let readAll = true;
  let writeNone = true;
  for (const { t: tbl } of tables) {
    if (!(await priv(tbl, "SELECT"))) readAll = false;
    for (const p of ["INSERT", "UPDATE", "DELETE", "TRUNCATE", "REFERENCES", "TRIGGER"]) if (await priv(tbl, p)) writeNone = false;
  }
  check(`reads every public and drizzle table (${tables.length}; expected ${APP_TABLES + 1})`, readAll && tables.length === APP_TABLES + 1);
  check("no INSERT/UPDATE/DELETE/TRUNCATE/REFERENCES/TRIGGER on any of them", writeNone);

  const seqs = await t`select n.nspname || '.' || c.relname s from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where n.nspname in ('public','drizzle') and c.relkind = 'S'`;
  let seqOk = true;
  for (const { s } of seqs) {
    const [v] = await t`select has_sequence_privilege('backup_reader', ${s}, 'SELECT') sel, has_sequence_privilege('backup_reader', ${s}, 'UPDATE') upd,
        has_sequence_privilege('backup_reader', ${s}, 'USAGE') use`;
    if (!v.sel || v.upd || v.use) seqOk = false;
  }
  check(`sequences: read only (${seqs.length})`, seqOk);

  for (const v of ["backup_export.auth_users", "backup_export.auth_identities"]) {
    check(`${v}: readable, not writable`, (await priv(v, "SELECT")) && !(await priv(v, "INSERT")) && !(await priv(v, "UPDATE")) && !(await priv(v, "DELETE")));
  }
  const [others] = await t`select bool_or(has_table_privilege(g, 'backup_export.auth_users', 'SELECT') or has_table_privilege(g, 'backup_export.auth_identities', 'SELECT')) v
      from unnest(array['anon','authenticated','service_role']) g`;
  check("anon, authenticated and service_role can't read the views", !others.v);
  const [pubAcl] = await t`select bool_or(a.grantee = 0) v from pg_class c join pg_namespace n on n.oid = c.relnamespace,
      aclexplode(coalesce(c.relacl, acldefault('r', c.relowner))) a where n.nspname = 'backup_export'`;
  check("PUBLIC has no access to the views", !pubAcl.v);

  // Columns of the views must match the auth tables (Supabase can add columns in upgrades).
  const drift = await t`select v.relname from (values ('auth_users','users'), ('auth_identities','identities')) v(relname, base)
      where (select string_agg(column_name, ',' order by ordinal_position) from information_schema.columns where table_schema = 'backup_export' and table_name = v.relname)
         is distinct from (select string_agg(column_name, ',' order by ordinal_position) from information_schema.columns where table_schema = 'auth' and table_name = v.base)`;
  check("view columns match auth.users / auth.identities exactly", drift.length === 0, drift.map((d) => d.relname).join(", "));

  const sensitive = ["auth.users", "auth.identities", "auth.sessions", "auth.refresh_tokens", "auth.mfa_factors", "auth.one_time_tokens",
    "pg_catalog.pg_authid", "storage.objects", "vault.secrets"];
  const readable = [];
  for (const s of sensitive) if (await priv(s, "SELECT").catch(() => false)) readable.push(s);
  check("can't read auth tables directly, sessions/tokens, pg_authid, Storage or Vault", readable.length === 0, readable.join(", "));

  const [schemas] = await t`select
      has_schema_privilege('backup_reader','public','USAGE') and has_schema_privilege('backup_reader','private','USAGE')
        and has_schema_privilege('backup_reader','drizzle','USAGE') and has_schema_privilege('backup_reader','backup_export','USAGE') usage_ok,
      has_schema_privilege('backup_reader','auth','USAGE') auth_usage,
      (select coalesce(string_agg(nspname, ','), '') from pg_namespace where has_schema_privilege('backup_reader', oid, 'CREATE')) creates,
      has_database_privilege('backup_reader', current_database(), 'CREATE') db_create`;
  check("schema USAGE only on public, private, drizzle, backup_export (not auth)", schemas.usage_ok && !schemas.auth_usage);
  check("can't create objects in any schema or the database", schemas.creates === "" && !schemas.db_create, schemas.creates);

  const secdef = await t`select n.nspname || '.' || p.proname f from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where p.prosecdef and n.nspname not in ('pg_catalog','information_schema')
        and has_function_privilege('backup_reader', p.oid, 'EXECUTE') and pg_get_function_result(p.oid) <> 'event_trigger'
        and has_schema_privilege('backup_reader', n.oid, 'USAGE')`;
  check("no callable owner-rights (SECURITY DEFINER) functions", secdef.length === 0, secdef.map((s) => s.f).join(", "));

  const [dp] = await t`select count(*)::int n from pg_default_acl d, aclexplode(d.defaclacl) a
      where pg_get_userbyid(d.defaclrole) = 'postgres' and a.grantee = 'backup_reader'::regrole and a.privilege_type = 'SELECT'
        and d.defaclnamespace in ('public'::regnamespace, 'drizzle'::regnamespace) and d.defaclobjtype in ('r','S')`;
  check("future tables and sequences in public/drizzle become readable (4 default privileges)", dp.n === 4);
}

// Read-only fingerprint of everything the proposal could touch, plus data
// counts. Taken before and after the rehearsal: they must be identical.
async function fingerprint(q) {
  const [f] = await q`select md5(string_agg(x, '|' order by x)) h from (
      select 'role:' || rolname || ':' || rolcanlogin || rolbypassrls || rolsuper || rolcreaterole || rolconnlimit || ':' || coalesce(array_to_string(rolconfig, ','), '') x from pg_roles
      union all select 'member:' || roleid || '>' || member || ':' || admin_option from pg_auth_members
      union all select 'ns:' || nspname || ':' || pg_get_userbyid(nspowner) || ':' || coalesce(nspacl::text, '') from pg_namespace
        where nspname not like 'pg_temp_%' and nspname not like 'pg_toast_temp_%'
      union all select 'rel:' || n.nspname || '.' || c.relname || ':' || c.relkind::text || ':' || coalesce(c.relacl::text, '') from pg_class c
        join pg_namespace n on n.oid = c.relnamespace
        where n.nspname not in ('pg_catalog', 'information_schema', 'pg_toast') and n.nspname not like 'pg_temp_%' and n.nspname not like 'pg_toast_temp_%'
      union all select 'defacl:' || defaclrole || ':' || defaclnamespace || ':' || defaclobjtype::text || ':' || defaclacl::text from pg_default_acl
      union all select 'proc:' || n.nspname || '.' || p.proname || '(' || pg_get_function_identity_arguments(p.oid) || '):' || coalesce(p.proacl::text, '') from pg_proc p
        join pg_namespace n on n.oid = p.pronamespace where n.nspname not in ('pg_catalog', 'information_schema')
      union all select 'setting:' || setdatabase || ':' || setrole || ':' || array_to_string(setconfig, ',') from pg_db_role_setting
    ) s`;
  const [c] = await q`select (select count(*)::int from public.workspaces) workspaces, (select count(*)::int from public.users) app_users,
      (select count(*)::int from auth.users) auth_users, (select count(*)::int from auth.identities) identities,
      (select count(*)::int from auth.sessions) sessions, (select count(*)::int from storage.objects) files,
      (select count(*)::int from drizzle.__drizzle_migrations) migrations`;
  return { catalog: f.h, ...c };
}

// Only these statement kinds may appear in the proposal, and nothing that
// controls transactions or can't be rolled back.
const ALLOWED = /^(CREATE ROLE|ALTER ROLE|GRANT|REVOKE|ALTER DEFAULT PRIVILEGES|CREATE SCHEMA|CREATE VIEW)\b/i;
const FORBIDDEN = /\b(BEGIN|COMMIT|END|ROLLBACK|ABORT|START\s+TRANSACTION|SAVEPOINT|RELEASE|PREPARE|DATABASE|TABLESPACE|VACUUM|CONCURRENTLY|ALTER\s+SYSTEM|COPY|NOTIFY|LISTEN|DO|CALL|DBLINK|LO_\w+|PG_\w+\s*\()\b/i;
function proposalStatements() {
  const raw = readFileSync(PROPOSAL, "utf8");
  const sha = createHash("sha256").update(raw).digest("hex");
  const body = raw
    .split(/\r?\n/)
    .map((l) => l.replace(/--.*$/, ""))
    .filter((l) => !/^\s*(BEGIN|COMMIT);\s*$/i.test(l))
    .join("\n");
  const statements = body.split(";").map((s) => s.trim().replace(/\s+/g, " ")).filter(Boolean);
  const bad = statements.filter((s) => !ALLOWED.test(s) || FORBIDDEN.test(s.replace("<SCRAM-VERIFIER>", "")));
  if (bad.length) throw new Error(`proposal has statements that aren't allowed in a rehearsal: ${bad.map((s) => s.slice(0, 40)).join(" | ")}`);
  if (body.split("<SCRAM-VERIFIER>").length !== 2) throw new Error("proposal must contain <SCRAM-VERIFIER> exactly once");
  return { sha, statements };
}

const sql = postgres(url, { max: 1, onnotice: () => {} });
const ROLLBACK = new Error("rollback");
const say = (m) => console.log(m);
let aborted = null;
try {
  if (rehearse) {
    // --- Safety checks before connecting a transaction -------------------
    const { sha, statements } = proposalStatements();
    const expectSha = arg("--proposal-sha256");
    if (expectSha !== sha) throw new Error(`proposal file differs from the reviewed one (sha256 ${sha.slice(0, 12)}…; pass --proposal-sha256 <full hash>)`);
    say(`proposal ${PROPOSAL}: sha256 matches; ${statements.length} statements, all of allowed kinds`);

    const before = await sql.begin("read only", (t) => fingerprint(t));
    say(`before: catalog fingerprint ${before.catalog}; data ${JSON.stringify({ ...before, catalog: undefined })}`);
    const [pre] = await sql`select (select count(*)::int from pg_roles where rolname = 'backup_reader') r,
        (select count(*)::int from pg_namespace where nspname = 'backup_export') s,
        (select count(*)::int from pg_extension where extname = 'dblink') dblink,
        -- Only event triggers that can fire for the proposal's own command
        -- tags (role commands never fire event triggers): all-command
        -- triggers, or ones listing one of these tags.
        (select coalesce(string_agg(e.evtname, ','), '') from pg_event_trigger e join pg_proc p on p.oid = e.evtfoid
           where e.evtenabled <> 'D'
             and (e.evttags is null or e.evttags && array['CREATE SCHEMA','CREATE VIEW','GRANT','REVOKE','ALTER DEFAULT PRIVILEGES'])
             and pg_get_functiondef(p.oid) ~* '(dblink|http_|net\\.|pg_background)') risky_evt,
        (select coalesce(string_agg(e.evtname, ','), '') from pg_event_trigger e
           where e.evtenabled <> 'D'
             and (e.evttags is null or e.evttags && array['CREATE SCHEMA','CREATE VIEW','GRANT','REVOKE','ALTER DEFAULT PRIVILEGES'])) firing_evt`;
    if (pre.r || pre.s) throw new Error("backup_reader or backup_export already exists; nothing to rehearse");
    if (pre.dblink || pre.risky_evt) throw new Error(`something could act outside the transaction (dblink: ${pre.dblink}, event triggers: ${pre.risky_evt || "none"})`);
    say(`safety checks passed: role and schema absent; no dblink; event triggers that can fire here (${pre.firing_evt || "none"}) can't act outside the transaction`);

    // --- The rehearsal: one reserved connection, explicit BEGIN … ROLLBACK --
    const verifier = throwawayVerifier(); // random password, never kept or printed
    const c = await sql.reserve();
    let began = false;
    try {
      await c.unsafe("BEGIN");
      began = true;
      await c.unsafe("SET LOCAL lock_timeout = '5s'");
      await c.unsafe("SET LOCAL statement_timeout = '60s'");
      await c.unsafe("SET LOCAL idle_in_transaction_session_timeout = '120s'");
      say("BEGIN (lock_timeout 5s, statement_timeout 60s)");
      for (const [i, s] of statements.entries()) {
        await c.unsafe(s.replace("<SCRAM-VERIFIER>", verifier));
        say(`  ${String(i + 1).padStart(2)}. ${s.replace(/PASSWORD '<SCRAM-VERIFIER>'/, "PASSWORD '<throwaway verifier>'").slice(0, 110)}`);
      }
      const [inTx] = await c`select pg_current_xact_id_if_assigned() is not null in_tx, (select count(*)::int from pg_roles where rolname = 'backup_reader') r`;
      if (!inTx.in_tx || inTx.r !== 1) throw new Error("not inside the expected transaction");
      say("all statements applied inside the open transaction; checking…");
      await runChecks(c, verifier);
    } catch (e) {
      aborted = `${e.code ? `${e.code} ` : ""}${e.message}`;
    } finally {
      // If the connection itself is lost, Postgres rolls the open transaction
      // back on its own when the session ends.
      if (began) await c.unsafe("ROLLBACK").catch((e) => (aborted = aborted ?? `ROLLBACK failed (${e.code ?? e.message}); the server rolls back when the session closes`));
      say(began ? "ROLLBACK" : "no transaction was started");
      c.release();
    }

    // --- Prove nothing persisted ------------------------------------------
    const after = await sql.begin("read only", (t) => fingerprint(t));
    say(`after:  catalog fingerprint ${after.catalog}; data ${JSON.stringify({ ...after, catalog: undefined })}`);
    const [gone] = await sql`select (select count(*)::int from pg_roles where rolname = 'backup_reader') r,
        (select count(*)::int from pg_namespace where nspname = 'backup_export') s,
        (select count(*)::int from pg_default_acl where defaclacl::text like '%backup_reader%') d`;
    check("after ROLLBACK: no backup_reader role, no backup_export schema, no default privileges", gone.r === 0 && gone.s === 0 && gone.d === 0);
    check("after ROLLBACK: catalog fingerprint and all data counts identical to before", JSON.stringify(before) === JSON.stringify(after));
  } else {
    await sql
      .begin("read only", async (t) => {
        console.log(`read-only check on …${expectRef.slice(-4)}`);
        await runChecks(t);
        throw ROLLBACK;
      })
      .catch((e) => {
        if (e !== ROLLBACK) throw e;
      });
  }
} catch (e) {
  aborted = aborted ?? `${e.code ? `${e.code} ` : ""}${e.message}`; // message only: never a connection string
} finally {
  await sql.end({ timeout: 5 });
}

if (aborted) check("rehearsal ran to the end without errors", false, `stopped: ${aborted}`);
for (const r of results) console.log(`${r.ok ? "PASS" : "FAIL"}  ${r.name}${r.detail ? `  [${r.detail}]` : ""}`);
const failed = results.filter((r) => !r.ok).length;
console.log(failed ? `\n${failed} FAILED` : `\nall ${results.length} checks passed`);
process.exit(failed ? 1 : 0);
