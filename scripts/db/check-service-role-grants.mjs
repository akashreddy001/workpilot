// Check (and rehearse) proposed migration 0021: least-privilege grants for
// service_role in public (docs/proposals/production-migration-0021-plan.md).
//
//   node --env-file=<env file> scripts/db/check-service-role-grants.mjs --expect-ref <ref> [--expect-target]
//       READ-ONLY (stages A, C, E). Lists every service_role privilege in public
//       with its grantor, and says whether 0021's target state is reached.
//       --expect-target turns "not reached" into a FAIL (development, and
//       production after applying).
//   node --env-file=.env.prod.local scripts/db/check-service-role-grants.mjs --expect-ref <ref> \
//       --rehearse --proposal-sha256 <hash> --expect-migrations 21
//       REHEARSAL (stage B). On one reserved connection: BEGIN, apply the
//       proposal, check the target state and that no other role's privileges
//       changed, ROLLBACK. Stops before BEGIN if the proposal isn't the
//       reviewed file (sha256), has any statement other than a REVOKE /
//       ALTER DEFAULT PRIVILEGES … FROM service_role, or anything could act
//       outside the transaction. Compares a catalog fingerprint and data
//       counts before and after: they must be identical.
//
// The RLS suite with 0021 applied is a separate, existing command:
//   node --env-file=.env.prod.local scripts/db/test-rls.mjs --dry-run docs/proposals/0021-service-role-grants-proposal.sql
//
// Runs as the connecting login (postgres). Prints object names, privilege
// names and counts only: never connection strings, passwords or row data.

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

import postgres from "postgres";

export const PROPOSAL = "docs/proposals/0021-service-role-grants-proposal.sql";
const DATA_PRIVS = ["SELECT", "INSERT", "UPDATE", "DELETE"];
// Supabase's own event-trigger function: not WorkPilot's, left as it is.
export const SUPABASE_OWNED = ["public.rls_auto_enable()"];

// ---------- proposal parsing (no database; exported for static tests) ----------
// Only REVOKE … FROM service_role and ALTER DEFAULT PRIVILEGES … REVOKE … FROM
// service_role may appear; nothing that controls transactions.
const ALLOWED = /^(REVOKE\b.*\bFROM service_role|ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public REVOKE\b.*\bFROM service_role)$/i;
const FORBIDDEN = /\b(BEGIN|COMMIT|END|ROLLBACK|ABORT|START\s+TRANSACTION|SAVEPOINT|RELEASE|PREPARE|DATABASE|TABLESPACE|VACUUM|CONCURRENTLY|ALTER\s+SYSTEM|COPY|NOTIFY|LISTEN|DO|CALL|GRANT\s+\w|TO\s+\w|DBLINK|LO_\w+|PG_\w+\s*\(|anon|authenticated|backup_reader|PUBLIC\b(?!\.))/i;
export function parseProposal(raw) {
  const sha = createHash("sha256").update(raw).digest("hex");
  const body = raw
    .split(/\r?\n/)
    .map((l) => l.replace(/--.*$/, ""))
    .join("\n");
  const statements = body.split(";").map((s) => s.trim().replace(/\s+/g, " ")).filter(Boolean);
  const bad = statements.filter((s) => !ALLOWED.test(s) || FORBIDDEN.test(s.replace(/\bpublic\./gi, "x.").replace(/IN SCHEMA public\b/gi, "IN SCHEMA x")));
  return { sha, statements, bad };
}

// ---------- database checks ----------
// Every service_role privilege in public (tables/views, sequences, functions,
// the schema) and in postgres's default privileges for public, with grantor.
async function servicePrivs(q) {
  return q`
    select 'table' kind, n.nspname || '.' || c.relname obj, a.privilege_type priv, pg_get_userbyid(a.grantor) grantor
      from pg_class c join pg_namespace n on n.oid = c.relnamespace, aclexplode(c.relacl) a
     where n.nspname = 'public' and c.relkind in ('r','p','v','m','f') and a.grantee = 'service_role'::regrole::oid
    union all
    select 'sequence', n.nspname || '.' || c.relname, a.privilege_type, pg_get_userbyid(a.grantor)
      from pg_class c join pg_namespace n on n.oid = c.relnamespace, aclexplode(c.relacl) a
     where n.nspname = 'public' and c.relkind = 'S' and a.grantee = 'service_role'::regrole::oid
    union all
    select 'function', n.nspname || '.' || p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')', a.privilege_type, pg_get_userbyid(a.grantor)
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace, aclexplode(p.proacl) a
     where n.nspname = 'public' and a.grantee = 'service_role'::regrole::oid
    union all
    select 'default ' || case d.defaclobjtype when 'r' then 'tables' when 'S' then 'sequences' when 'f' then 'functions' when 'T' then 'types' when 'n' then 'schemas' end,
           'postgres in public', a.privilege_type, pg_get_userbyid(a.grantor)
      from pg_default_acl d, aclexplode(d.defaclacl) a
     where d.defaclrole = 'postgres'::regrole and d.defaclnamespace = 'public'::regnamespace and a.grantee = 'service_role'::regrole::oid
    order by 1, 2, 3`;
}

// What 0021 must leave: no data privileges on tables, nothing on sequences,
// nothing on WorkPilot's functions, and the same for postgres's defaults.
export function targetProblems(rows) {
  return rows.filter((r) => {
    if (r.kind === "table" || r.kind === "default tables") return DATA_PRIVS.includes(r.priv);
    if (r.kind === "function") return !SUPABASE_OWNED.includes(r.obj);
    return r.kind === "sequence" || r.kind === "default sequences" || r.kind === "default functions";
  });
}

// Fingerprint of every privilege of every role EXCEPT service_role (tables,
// columns, sequences, functions, schemas, default privileges), all schemas.
async function othersFingerprint(q) {
  const [f] = await q`select md5(string_agg(x, '|' order by x)) h, count(*)::int n from (
      select 'rel:' || n.nspname || '.' || c.relname || ':' || a.grantee || ':' || a.grantor || ':' || a.privilege_type || ':' || a.is_grantable x
        from pg_class c join pg_namespace n on n.oid = c.relnamespace, aclexplode(c.relacl) a
       where a.grantee <> 'service_role'::regrole::oid and n.nspname not in ('pg_catalog','information_schema','pg_toast') and n.nspname not like 'pg_%temp%'
      union all
      select 'col:' || c.oid::regclass::text || '.' || t.attname || ':' || a.grantee || ':' || a.grantor || ':' || a.privilege_type
        from pg_attribute t join pg_class c on c.oid = t.attrelid join pg_namespace n on n.oid = c.relnamespace, aclexplode(t.attacl) a
       where a.grantee <> 'service_role'::regrole::oid and n.nspname not in ('pg_catalog','information_schema','pg_toast')
      union all
      select 'proc:' || p.oid::regprocedure::text || ':' || a.grantee || ':' || a.grantor || ':' || a.privilege_type
        from pg_proc p join pg_namespace n on n.oid = p.pronamespace, aclexplode(p.proacl) a
       where a.grantee <> 'service_role'::regrole::oid and n.nspname not in ('pg_catalog','information_schema')
      union all
      select 'ns:' || n.nspname || ':' || a.grantee || ':' || a.grantor || ':' || a.privilege_type
        from pg_namespace n, aclexplode(n.nspacl) a where a.grantee <> 'service_role'::regrole::oid
      union all
      select 'def:' || d.defaclrole || ':' || d.defaclnamespace || ':' || d.defaclobjtype::text || ':' || a.grantee || ':' || a.grantor || ':' || a.privilege_type
        from pg_default_acl d, aclexplode(d.defaclacl) a where a.grantee <> 'service_role'::regrole::oid
    ) s`;
  return f;
}

// Fingerprint of the whole catalog area 0021 could touch (all roles,
// including service_role) plus data counts: identical before and after a
// rehearsal proves nothing persisted.
async function fullFingerprint(q) {
  const [f] = await q`select md5(string_agg(x, '|' order by x)) h from (
      select 'rel:' || c.oid::regclass::text || ':' || coalesce(c.relacl::text, '') x from pg_class c join pg_namespace n on n.oid = c.relnamespace
       where n.nspname not in ('pg_catalog','information_schema','pg_toast') and n.nspname not like 'pg_%temp%'
      union all select 'col:' || attrelid::regclass::text || '.' || attname || ':' || attacl::text from pg_attribute where attacl is not null
      union all select 'proc:' || p.oid::regprocedure::text || ':' || coalesce(p.proacl::text, '') from pg_proc p join pg_namespace n on n.oid = p.pronamespace
       where n.nspname not in ('pg_catalog','information_schema')
      union all select 'ns:' || nspname || ':' || coalesce(nspacl::text, '') from pg_namespace where nspname not like 'pg_%temp%'
      union all select 'def:' || defaclrole || ':' || defaclnamespace || ':' || defaclobjtype::text || ':' || defaclacl::text from pg_default_acl
      union all select 'role:' || rolname || ':' || rolsuper || rolbypassrls || rolcanlogin from pg_roles
    ) s`;
  const [c] = await q`select (select count(*)::int from public.workspaces) workspaces, (select count(*)::int from public.users) app_users,
      (select count(*)::int from auth.users) auth_users, (select count(*)::int from storage.objects) files,
      (select count(*)::int from drizzle.__drizzle_migrations) migrations`;
  return { catalog: f.h, ...c };
}

const fmt = (rows) => {
  const m = new Map();
  for (const r of rows) m.set(`${r.kind} ${r.obj}`, [...(m.get(`${r.kind} ${r.obj}`) ?? []), r.priv]);
  return [...m].map(([k, v]) => `${k}: ${v.join(",")}`);
};

async function main() {
  const arg = (n) => {
    const i = process.argv.indexOf(n);
    return i > -1 ? process.argv[i + 1] : undefined;
  };
  const expectRef = arg("--expect-ref");
  const rehearse = process.argv.includes("--rehearse");
  const expectTarget = process.argv.includes("--expect-target");
  if (!expectRef) {
    console.error("usage: check-service-role-grants.mjs --expect-ref <project ref> [--expect-target] [--rehearse --proposal-sha256 <hash> --expect-migrations <n>]");
    process.exit(2);
  }
  const url = process.env.DATABASE_URL_DIRECT;
  if (!url) throw new Error("DATABASE_URL_DIRECT is not set (run with --env-file=<env file>)");
  const ref = decodeURIComponent(new URL(url).username).split(".")[1];
  const supabaseRef = new URL(process.env.NEXT_PUBLIC_SUPABASE_URL ?? "https://unset").hostname.split(".")[0];
  if (ref !== expectRef || supabaseRef !== expectRef) {
    console.error(`REFUSED: the env file's database user and Supabase URL don't both match --expect-ref (database …${String(ref).slice(-4)}, URL …${String(supabaseRef).slice(-4)})`);
    process.exit(1);
  }

  const results = [];
  const check = (name, ok, detail = "") => results.push({ ok, name, detail });
  const say = (m) => console.log(m);
  const sql = postgres(url, { max: 1, onnotice: () => {}, connection: { application_name: "workpilot-0021-check" } });
  const ROLLBACK = new Error("rollback");
  let aborted = null;

  try {
    if (!rehearse) {
      // ---- read-only (stages A, C, E) ----
      await sql
        .begin("read only", async (t) => {
          const [{ ro }] = await t`select current_setting('transaction_read_only') ro`;
          if (ro !== "on") throw new Error("transaction is not read-only");
          say(`read-only check on …${expectRef.slice(-4)}`);
          const fp = await fullFingerprint(t);
          say(`data: ${JSON.stringify({ ...fp, catalog: undefined })}`);
          say(`catalog fingerprint ${fp.catalog}`);
          const others = await othersFingerprint(t);
          say(`other roles' privileges: ${others.n} entries, fingerprint ${others.h}`);
          const rows = await servicePrivs(t);
          say(`service_role privileges in public (${rows.length}):`);
          for (const l of fmt(rows)) say(`  ${l}`);
          const grantors = [...new Set(rows.map((r) => r.grantor))];
          check("every service_role privilege in public was granted by postgres (so 0021's REVOKEs remove it)", grantors.every((g) => g === "postgres"), grantors.join(","));
          const problems = targetProblems(rows);
          const reached = problems.length === 0;
          if (expectTarget) check("0021 target state reached (no data privileges for service_role)", reached, fmt(problems).join("; "));
          else say(`0021 target state: ${reached ? "already reached" : `not reached (${problems.length} privileges to remove)`}`);
          throw ROLLBACK;
        })
        .catch((e) => {
          if (e !== ROLLBACK) throw e;
        });
    } else {
      // ---- rehearsal (stage B) ----
      const raw = readFileSync(PROPOSAL, "utf8");
      const { sha, statements, bad } = parseProposal(raw);
      if (arg("--proposal-sha256") !== sha) throw new Error(`proposal file differs from the reviewed one (sha256 ${sha.slice(0, 12)}…; pass --proposal-sha256 <full hash>)`);
      if (bad.length) throw new Error(`proposal has statements that aren't allowed: ${bad.map((s) => s.slice(0, 50)).join(" | ")}`);
      say(`proposal ${PROPOSAL}: sha256 matches; ${statements.length} statements, all REVOKE … FROM service_role`);

      const before = await sql.begin("read only", (t) => fullFingerprint(t));
      const rowsBefore = fmt(await sql.begin("read only", (t) => servicePrivs(t)));
      const othersBefore = await sql.begin("read only", (t) => othersFingerprint(t));
      const expectMig = Number(arg("--expect-migrations"));
      if (!Number.isInteger(expectMig) || before.migrations !== expectMig) throw new Error(`expected --expect-migrations ${arg("--expect-migrations")}, found ${before.migrations}`);
      say(`before: catalog ${before.catalog}; other roles ${othersBefore.h} (${othersBefore.n}); data ${JSON.stringify({ ...before, catalog: undefined })}`);

      const [pre] = await sql`select (select count(*)::int from pg_extension where extname = 'dblink') dblink,
          (select coalesce(string_agg(e.evtname, ','), '') from pg_event_trigger e join pg_proc p on p.oid = e.evtfoid
             where e.evtenabled <> 'D' and (e.evttags is null or e.evttags && array['GRANT','REVOKE','ALTER DEFAULT PRIVILEGES'])
               and pg_get_functiondef(p.oid) ~* '(dblink|http_|net\\.|pg_background)') risky_evt,
          (select coalesce(string_agg(e.evtname, ','), '') from pg_event_trigger e
             where e.evtenabled <> 'D' and (e.evttags is null or e.evttags && array['GRANT','REVOKE','ALTER DEFAULT PRIVILEGES'])) firing_evt`;
      if (pre.dblink || pre.risky_evt) throw new Error(`something could act outside the transaction (dblink: ${pre.dblink}, event triggers: ${pre.risky_evt || "none"})`);
      say(`safety checks passed: no dblink; event triggers that can fire here (${pre.firing_evt || "none"}) can't act outside the transaction`);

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
          await c.unsafe(s);
          say(`  ${i + 1}. ${s.slice(0, 110)}`);
        }
        const [inTx] = await c`select pg_current_xact_id_if_assigned() is not null in_tx`;
        if (!inTx.in_tx) throw new Error("not inside the expected transaction");
        say("all statements applied inside the open transaction; checking…");
        const rows = await servicePrivs(c);
        say(`service_role privileges in public with 0021 applied (${rows.length}):`);
        for (const l of fmt(rows)) say(`  ${l}`);
        const problems = targetProblems(rows);
        check("with 0021: no data privileges for service_role on tables, sequences, WorkPilot functions or defaults", problems.length === 0, fmt(problems).join("; "));
        const othersDuring = await othersFingerprint(c);
        check("with 0021: every other role's privileges unchanged (anon, authenticated, backup_reader, PUBLIC, …)", othersDuring.h === othersBefore.h && othersDuring.n === othersBefore.n, `${othersDuring.n} vs ${othersBefore.n}`);
        const [m] = await c`select count(*)::int n from drizzle.__drizzle_migrations`;
        check("with 0021: migration history untouched by the rehearsal", m.n === before.migrations);
      } catch (e) {
        aborted = `${e.code ? `${e.code} ` : ""}${e.message}`;
      } finally {
        if (began) await c.unsafe("ROLLBACK").catch((e) => (aborted = aborted ?? `ROLLBACK failed (${e.code ?? e.message}); the server rolls back when the session closes`));
        say(began ? "ROLLBACK" : "no transaction was started");
        c.release();
      }

      const after = await sql.begin("read only", (t) => fullFingerprint(t));
      say(`after:  catalog ${after.catalog}; data ${JSON.stringify({ ...after, catalog: undefined })}`);
      check("after ROLLBACK: catalog fingerprint and data counts identical to before", JSON.stringify(before) === JSON.stringify(after));
      const rowsAfter = fmt(await sql.begin("read only", (t) => servicePrivs(t)));
      check("after ROLLBACK: service_role privileges exactly as before (0021 not applied)", JSON.stringify(rowsAfter) === JSON.stringify(rowsBefore), `${rowsAfter.length} vs ${rowsBefore.length} objects`);
    }
  } catch (e) {
    aborted = aborted ?? `${e.code ? `${e.code} ` : ""}${e.message}`; // message only: never a connection string
  } finally {
    await sql.end({ timeout: 5 });
  }

  if (aborted) check(rehearse ? "rehearsal ran to the end without errors" : "check ran without errors", false, `stopped: ${aborted}`);
  for (const r of results) console.log(`${r.ok ? "PASS" : "FAIL"}  ${r.name}${r.detail ? `  [${r.detail}]` : ""}`);
  const failed = results.filter((r) => !r.ok).length;
  console.log(failed ? `\n${failed} FAILED` : `\nall ${results.length} checks passed`);
  process.exit(failed ? 1 : 0);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
