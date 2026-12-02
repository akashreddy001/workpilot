// Create backup_reader on PRODUCTION from docs/proposals/backup-reader-role-b-proposal.sql
// without the SQL editor and without ever showing the password or its verifier.
//
//   node --env-file=.env.prod.local scripts/db/apply-backup-reader.mjs --expect-ref <ref> --proposal-sha256 <hash>
//
// Run it yourself, in your own terminal (hidden input needs one). It:
//   1. checks the env file points at the expected project (twice), the
//      proposal is the reviewed file (sha256), every statement is of an
//      allowed kind, backup_reader/backup_export don't exist yet, and no
//      event trigger that can fire here could act outside the transaction
//   2. asks for the new password twice (hidden): 40-128 letters and digits
//   3. makes the SCRAM-SHA-256 verifier in memory (Node's crypto; RFC 7677
//      known-answer test first)
//   4. BEGIN; runs the 16 statements; checks inside the transaction that the
//      role exists and stored exactly this verifier; COMMIT (or ROLLBACK on
//      any problem)
//   5. signs in AS backup_reader through the same pooler with the new
//      password, reads every app table and both views, and confirms a write
//      is refused (in a transaction that is rolled back)
// Prints only step names, PASS/FAIL and error codes: never the password, the
// verifier, the SQL text with the verifier, or connection strings.
//
// Note: production has log_statement = ddl (set by Supabase), so Postgres's
// own log records the CREATE ROLE statement, which contains the verifier
// (not the password). That's true for every way of setting a password.

import { createHash, createHmac, pbkdf2Sync, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";

import postgres from "postgres";

const PROPOSAL = "docs/proposals/backup-reader-role-b-proposal.sql";
const PLACEHOLDER = "<SCRAM-VERIFIER>";
const ITERATIONS = 4096;

const arg = (n) => {
  const i = process.argv.indexOf(n);
  return i > -1 ? process.argv[i + 1] : undefined;
};
const say = (m) => console.log(m);
const stop = (m) => {
  console.error(`STOPPED: ${m}`);
  process.exit(1);
};
const errText = (e) => `${e?.code ? `${e.code} ` : ""}${e?.message ?? e}`.replace(/postgres(ql)?:\/\/\S+/g, "<url>");

// ---------- 1. Guards (nothing is changed if any fails) ----------
const expectRef = arg("--expect-ref");
const expectSha = arg("--proposal-sha256");
if (!expectRef || !expectSha) stop("usage: apply-backup-reader.mjs --expect-ref <ref> --proposal-sha256 <hash>");
const url = process.env.DATABASE_URL_DIRECT;
if (!url) stop("DATABASE_URL_DIRECT is not set (run with --env-file=.env.prod.local)");
const parsed = new URL(url);
const ref = decodeURIComponent(parsed.username).split(".")[1];
const supabaseRef = new URL(process.env.NEXT_PUBLIC_SUPABASE_URL ?? "https://unset").hostname.split(".")[0];
if (ref !== expectRef || supabaseRef !== expectRef) stop(`the env file points at a different project (…${String(ref).slice(-4)})`);

const raw = readFileSync(PROPOSAL, "utf8");
const sha = createHash("sha256").update(raw).digest("hex");
if (sha !== expectSha) stop(`${PROPOSAL} isn't the reviewed file (sha256 ${sha.slice(0, 12)}…)`);
const ALLOWED = /^(CREATE ROLE|ALTER ROLE|GRANT|REVOKE|ALTER DEFAULT PRIVILEGES|CREATE SCHEMA|CREATE VIEW)\b/i;
const FORBIDDEN = /\b(BEGIN|COMMIT|END|ROLLBACK|ABORT|START\s+TRANSACTION|SAVEPOINT|RELEASE|PREPARE|DATABASE|TABLESPACE|VACUUM|CONCURRENTLY|ALTER\s+SYSTEM|COPY|NOTIFY|LISTEN|DO|CALL|DBLINK|LO_\w+|PG_\w+\s*\()\b/i;
const statements = raw
  .split(/\r?\n/)
  .map((l) => l.replace(/--.*$/, ""))
  .filter((l) => !/^\s*(BEGIN|COMMIT);\s*$/i.test(l))
  .join("\n")
  .split(";")
  .map((s) => s.trim().replace(/\s+/g, " "))
  .filter(Boolean);
if (statements.length !== 16) stop(`expected 16 statements, found ${statements.length}`);
if (statements.some((s) => !ALLOWED.test(s) || FORBIDDEN.test(s.replace(PLACEHOLDER, "")))) stop("the proposal has a statement that isn't allowed");
if (statements.filter((s) => s.includes(PLACEHOLDER)).length !== 1 || !statements[0].includes(`PASSWORD '${PLACEHOLDER}'`)) stop("the password placeholder must appear once, in CREATE ROLE");
say(`proposal: sha256 matches; 16 statements, all of allowed kinds`);
if (!process.stdin.isTTY) stop("run this in an interactive terminal (hidden input needs one); nothing was changed");

// ---------- SCRAM (RFC 7677 known-answer test first) ----------
const hmac = (k, m) => createHmac("sha256", k).update(m).digest();
const keys = (pw, salt) => {
  const salted = pbkdf2Sync(Buffer.from(pw, "utf8"), salt, ITERATIONS, 32, "sha256");
  const ck = hmac(salted, "Client Key");
  return { ck, stored: createHash("sha256").update(ck).digest(), server: hmac(salted, "Server Key") };
};
{
  const k = keys("pencil", Buffer.from("W22ZaJ0SNY7soEsUEjb6gQ==", "base64"));
  const am = "n=user,r=rOprNGfwEbeRWgbNEkqO,r=rOprNGfwEbeRWgbNEkqO%hvYDpWUa2RaTCAfuxFIlj)hNlF$k0,s=W22ZaJ0SNY7soEsUEjb6gQ==,i=4096,c=biws,r=rOprNGfwEbeRWgbNEkqO%hvYDpWUa2RaTCAfuxFIlj)hNlF$k0";
  const proof = Buffer.from(k.ck.map((x, i) => x ^ hmac(k.stored, am)[i])).toString("base64");
  if (proof !== "dHzbZapWIk4jUhN+Ute9ytag9zjfMHgsqmmiz7AndVQ=" || hmac(k.server, am).toString("base64") !== "6rriTRBi23WpRR/wtup+mMhUZUn/dB5nLTJRsjl95G4=") stop("RFC 7677 known-answer test failed");
  say("RFC 7677 known-answer test: PASS");
}

const admin = postgres(url, { max: 1, onnotice: () => {} });
try {
  const [pre] = await admin`select (select count(*)::int from pg_roles where rolname = 'backup_reader') r,
      (select count(*)::int from pg_namespace where nspname = 'backup_export') s,
      (select count(*)::int from pg_extension where extname = 'dblink') dblink,
      (select coalesce(string_agg(e.evtname, ','), '') from pg_event_trigger e join pg_proc p on p.oid = e.evtfoid
         where e.evtenabled <> 'D'
           and (e.evttags is null or e.evttags && array['CREATE SCHEMA','CREATE VIEW','GRANT','REVOKE','ALTER DEFAULT PRIVILEGES'])
           and pg_get_functiondef(p.oid) ~* '(dblink|http_|net\\.|pg_background)') risky_evt`;
  if (pre.r || pre.s) stop("backup_reader or backup_export already exists (nothing was changed)");
  if (pre.dblink || pre.risky_evt) stop(`something could act outside the transaction (dblink ${pre.dblink}, event triggers ${pre.risky_evt || "none"})`);
  say("safety checks passed: target is production, role and schema absent");
} catch (e) {
  await admin.end({ timeout: 5 });
  stop(errText(e));
}

// ---------- 2. Password (hidden, twice) ----------
function askHidden(prompt) {
  return new Promise((resolve) => {
    const { stdin, stderr } = process;
    stderr.write(prompt);
    stdin.setRawMode(true);
    stdin.resume();
    stdin.setEncoding("utf8");
    let value = "";
    const onData = (chunk) => {
      for (const ch of chunk) {
        if (ch === "\r" || ch === "\n") {
          stdin.setRawMode(false);
          stdin.pause();
          stdin.off("data", onData);
          stderr.write("\n");
          resolve(value);
          return;
        }
        if (ch === "\u0003") {
          stdin.setRawMode(false);
          stderr.write("\naborted; nothing was changed\n");
          process.exit(1);
        }
        if (ch === "\u007f" || ch === "\b") value = value.slice(0, -1);
        else value += ch;
      }
    };
    stdin.on("data", onData);
  });
}
const pw = await askHidden("NEW backup_reader password (hidden; paste, then Enter): ");
const pw2 = await askHidden("same password again: ");
if (pw !== pw2) {
  await admin.end({ timeout: 5 });
  stop("the two entries differ; nothing was changed");
}
if (!/^[A-Za-z0-9]{40,128}$/.test(pw)) {
  await admin.end({ timeout: 5 });
  stop("use 40-128 letters and digits only; nothing was changed");
}

// ---------- 3. Verifier, in memory only ----------
const salt = randomBytes(16);
const k = keys(pw, salt);
const verifier = `SCRAM-SHA-256$${ITERATIONS}:${salt.toString("base64")}$${k.stored.toString("base64")}:${k.server.toString("base64")}`;

// ---------- 4. One transaction: BEGIN … COMMIT, or ROLLBACK on any problem ----------
let committed = false;
const c = await admin.reserve();
let began = false;
try {
  await c.unsafe("BEGIN");
  began = true;
  await c.unsafe("SET LOCAL lock_timeout = '5s'");
  await c.unsafe("SET LOCAL statement_timeout = '60s'");
  say("BEGIN");
  for (const [i, s] of statements.entries()) {
    await c.unsafe(s.replace(PLACEHOLDER, verifier));
    say(`  ${String(i + 1).padStart(2)}. ${s.split(" ").slice(0, 4).join(" ")} … ok`);
  }
  const [chk] = await c`select (select rolpassword from pg_authid where rolname = 'backup_reader') = ${verifier} same,
      (select count(*)::int from pg_namespace where nspname = 'backup_export') s`;
  if (!chk.same || chk.s !== 1) throw new Error("in-transaction check failed (verifier or schema)");
  await c.unsafe("COMMIT");
  committed = true;
  say("COMMIT: backup_reader created (verifier stored exactly as made; never shown)");
} catch (e) {
  if (began && !committed) await c.unsafe("ROLLBACK").catch(() => {});
  say(`ROLLBACK: nothing was changed (${errText(e)})`);
} finally {
  c.release();
  await admin.end({ timeout: 5 });
}
if (!committed) process.exit(1);

// ---------- 5. Sign in AS backup_reader with the new password ----------
const asReader = new URL(url);
asReader.username = `backup_reader.${expectRef}`;
asReader.password = "";
const reader = postgres(asReader.toString(), { max: 1, password: pw, ssl: "require", onnotice: () => {} });
const results = [];
try {
  const ROLLBACK = new Error("rollback");
  await reader
    .begin(async (t) => {
      const [who] = await t`select current_user u, current_setting('transaction_read_only') ro`;
      results.push(["signs in as backup_reader over TLS (SCRAM through the pooler)", who.u === "backup_reader"]);
      results.push(["session is read-only by default", who.ro === "on"]);
      const tables = await t`select quote_ident(n.nspname) || '.' || quote_ident(c.relname) t from pg_class c join pg_namespace n on n.oid = c.relnamespace
          where n.nspname in ('public','drizzle') and c.relkind = 'r'`;
      let ok = 0;
      for (const { t: name } of tables) {
        await t.unsafe(`select count(*) from ${name}`);
        ok++;
      }
      results.push([`reads all ${ok} app tables`, ok === 19]);
      await t`select count(*) from backup_export.auth_users`;
      await t`select count(*) from backup_export.auth_identities`;
      results.push(["reads both account views", true]);
      throw ROLLBACK;
    })
    .catch((e) => {
      if (e !== ROLLBACK) throw e;
    });
  // Refused with the expected Postgres error code; anything else is a FAIL.
  const refused = async (q, codes) => {
    try {
      await reader.begin(async (t) => {
        await t.unsafe(q);
        throw new Error("NOT REFUSED");
      });
      return false;
    } catch (e) {
      return codes.includes(e.code);
    }
  };
  // 25006 = read-only transaction, 42501 = permission denied
  results.push(["a write is refused (read-only / permission denied)", await refused("insert into public.departments (workspace_id, name) values (gen_random_uuid(), 'x')", ["25006", "42501"])]);
  results.push(["a write is refused even after switching the session to read-write", await refused("set transaction read write; insert into public.departments (workspace_id, name) values (gen_random_uuid(), 'x')", ["42501"])]);
  results.push(["reading auth.refresh_tokens directly is refused", await refused("select 1 from auth.refresh_tokens limit 1", ["42501"])]);
} catch (e) {
  results.push([`sign-in test (${errText(e)})`, false]);
} finally {
  await reader.end({ timeout: 5 });
}
for (const [n, ok] of results) say(`${ok ? "PASS" : "FAIL"}  ${n}`);
const failed = results.filter(([, ok]) => !ok).length;
say(failed ? `\n${failed} FAILED (the role exists; tell Claude the lines above)` : "\nall sign-in checks passed");
process.exit(failed ? 1 : 0);
