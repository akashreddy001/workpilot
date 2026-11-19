// Read-only production-readiness audit of the database (security + performance).
//
// Mirrors the checks in Supabase's Security and Performance Advisors, plus
// WorkPilot-specific expectations. It only runs SELECTs, inside a READ ONLY
// transaction, so it is safe against production.
//
// Usage: npm run db:audit            (reads DATABASE_URL_DIRECT from .env.local)
//        DATABASE_URL_DIRECT=... npm run db:audit   (another project, e.g. production)
// Exit code 1 if any FAIL.

import { fileURLToPath } from "node:url";

import { config } from "dotenv";
import postgres from "postgres";

config({ path: fileURLToPath(new URL("../../.env.local", import.meta.url)), quiet: true });

const sql = postgres(process.env.DATABASE_URL_DIRECT, { max: 1, onnotice: () => {} });
const out = [];
const report = (level, check, detail = "") => out.push({ level, check, detail });

const APP_SCHEMAS = ["public", "private"];

async function main() {
  await sql.begin("read only", async (tx) => {
    const [{ version }] = await tx`select current_setting('server_version') as version`;
    report("INFO", "Postgres version", version);

    // 1. Every table in exposed/app schemas has RLS enabled.
    const noRls = await tx`
      select n.nspname || '.' || c.relname as t
      from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where c.relkind in ('r','p') and n.nspname = any(${APP_SCHEMAS}) and not c.relrowsecurity`;
    report(noRls.length ? "FAIL" : "PASS", "RLS enabled on every app table", noRls.length ? noRls.map((r) => r.t).join(", ") : "");

    // 2. Tables with RLS on but no policies (deny-all: fine if intended, flag for review).
    const noPolicies = await tx`
      select n.nspname || '.' || c.relname as t
      from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where c.relkind in ('r','p') and n.nspname = any(${APP_SCHEMAS}) and c.relrowsecurity
        and not exists (select 1 from pg_policy p where p.polrelid = c.oid)`;
    report(noPolicies.length ? "INFO" : "PASS", "Tables with RLS but no policies (deny-all to API roles)",
      noPolicies.map((r) => r.t).join(", "));

    // 3. The anon role can't touch app data.
    const anonTables = await tx`
      select table_schema || '.' || table_name || ' (' || string_agg(privilege_type, ',') || ')' as g
      from information_schema.role_table_grants
      where grantee in ('anon','PUBLIC') and table_schema = any(${APP_SCHEMAS})
      group by table_schema, table_name`;
    report(anonTables.length ? "FAIL" : "PASS", "No table privileges for anon/PUBLIC", anonTables.length ? anonTables.map((r) => r.g).join("; ") : "");

    // 4. Functions callable by anon/PUBLIC in app schemas.
    const anonFns = await tx`
      select n.nspname || '.' || p.proname as f, p.prosecdef as definer
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = any(${APP_SCHEMAS})
        and has_function_privilege('anon', p.oid, 'execute')
        -- Trigger functions can't be called directly ("can only be called as triggers").
        and p.prorettype not in ('trigger'::regtype, 'event_trigger'::regtype)`;
    const anonDefiner = anonFns.filter((f) => f.definer);
    report(anonDefiner.length ? "FAIL" : "PASS", "No SECURITY DEFINER function executable by anon", anonDefiner.length ? anonDefiner.map((f) => f.f).join(", ") : "");
    report(anonFns.length ? "WARN" : "PASS", "Functions executable by anon (invoker rights)",
      anonFns.filter((f) => !f.definer).map((f) => f.f).join(", "));

    // 5. SECURITY DEFINER functions pin search_path (Advisor: function_search_path_mutable).
    const mutable = await tx`
      select n.nspname || '.' || p.proname as f
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = any(${APP_SCHEMAS})
        and not exists (select 1 from unnest(coalesce(p.proconfig, '{}')) c where c like 'search_path=%')`;
    report(mutable.length ? "WARN" : "PASS", "Every app function pins search_path", mutable.length ? mutable.map((r) => r.f).join(", ") : "");

    // 6. SECURITY DEFINER functions live outside the exposed schema.
    const definerInPublic = await tx`
      select p.proname as f from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'public' and p.prosecdef
        and p.prorettype not in ('trigger'::regtype, 'event_trigger'::regtype)`;
    report(definerInPublic.length ? "WARN" : "PASS", "SECURITY DEFINER functions kept out of public", definerInPublic.length ? definerInPublic.map((r) => r.f).join(", ") : "");

    // 7. Views bypassing RLS (Advisor: security_definer_view).
    const views = await tx`
      select n.nspname || '.' || c.relname as v
      from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where c.relkind in ('v','m') and n.nspname = 'public'
        and not coalesce(c.reloptions::text[] @> array['security_invoker=true'], false)`;
    report(views.length ? "FAIL" : "PASS", "No public views that bypass RLS", views.length ? views.map((r) => r.v).join(", ") : "");

    // 8. Extensions installed in public (Advisor: extension_in_public).
    const ext = await tx`
      select e.extname from pg_extension e join pg_namespace n on n.oid = e.extnamespace where n.nspname = 'public'`;
    report(ext.length ? "WARN" : "PASS", "No extensions in the public schema", ext.map((r) => r.extname).join(", "));

    // 9. Storage: buckets private, RLS on storage.objects, policies present.
    const buckets = await tx`select id, public, file_size_limit, allowed_mime_types from storage.buckets order by id`;
    for (const b of buckets) {
      report(b.public ? "FAIL" : "PASS", `Storage bucket "${b.id}" is private`,
        `size limit ${b.file_size_limit ?? "none"}, mime types ${b.allowed_mime_types ? b.allowed_mime_types.length : "any"}`);
    }
    const [objRls] = await tx`
      select c.relrowsecurity as on from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'storage' and c.relname = 'objects'`;
    report(objRls?.on ? "PASS" : "FAIL", "RLS enabled on storage.objects");
    const storagePolicies = await tx`
      select policyname, roles::text, cmd from pg_policies where schemaname = 'storage' and tablename = 'objects' order by policyname`;
    const anonStorage = storagePolicies.filter((p) => /anon|public/.test(p.roles));
    report(anonStorage.length ? "FAIL" : "PASS", `Storage policies apply to signed-in users only (${storagePolicies.length} policies)`,
      anonStorage.map((p) => p.policyname).join(", "));

    // 10. Policies that call auth.uid()/auth.jwt() per row instead of once
    //     (Advisor: auth_rls_initplan). Performance only.
    const perRow = await tx`
      select schemaname || '.' || tablename || ': ' || policyname as p
      from pg_policies
      where schemaname = any(${APP_SCHEMAS})
        and (coalesce(qual,'') || coalesce(with_check,'')) ~ 'auth\\.(uid|jwt|role)\\(\\)'
        and (coalesce(qual,'') || coalesce(with_check,'')) !~ 'SELECT auth\\.(uid|jwt|role)\\(\\)'`;
    report(perRow.length ? "WARN" : "PASS", "Policies evaluate auth.uid() once per query", perRow.map((r) => r.p).join("; "));

    // 11. Foreign keys without an index on the referencing columns
    //     (Advisor: unindexed_foreign_keys). Performance only.
    const unindexed = await tx`
      select c.conrelid::regclass::text || '(' || string_agg(a.attname, ',' order by a.attnum) || ')' as fk
      from pg_constraint c
      join pg_namespace n on n.oid = c.connamespace
      join pg_attribute a on a.attrelid = c.conrelid and a.attnum = any(c.conkey)
      where c.contype = 'f' and n.nspname = any(${APP_SCHEMAS})
        and not exists (
          select 1 from pg_index i
          where i.indrelid = c.conrelid and (i.indkey::int2[])[0:array_length(c.conkey,1)-1] @> c.conkey
            and (i.indkey::int2[])[0:array_length(c.conkey,1)-1] <@ c.conkey)
      group by c.oid, c.conrelid`;
    report(unindexed.length ? "WARN" : "PASS", "Foreign keys are indexed", unindexed.map((r) => r.fk).join(", "));

    // 12. Multiple permissive policies for the same role+command (Advisor: multiple_permissive_policies).
    const multi = await tx`
      select schemaname || '.' || tablename || ' ' || cmd || ' x' || count(*) as m
      from pg_policies, unnest(roles) r
      where schemaname = any(${APP_SCHEMAS}) and permissive = 'PERMISSIVE' and cmd <> 'ALL'
      group by schemaname, tablename, cmd, r having count(*) > 1`;
    report(multi.length ? "INFO" : "PASS", "One permissive policy per table/command/role", multi.map((r) => r.m).join("; "));

    // 14. Migrations applied.
    // A brand-new project has no migrations table yet; report 0 rather than stop.
    const [{ exists }] = await tx`select to_regclass('drizzle.__drizzle_migrations') is not null as exists`;
    const [mig] = exists ? await tx`select count(*)::int as n from drizzle.__drizzle_migrations` : [{ n: 0 }];
    report("INFO", "Migrations applied", String(mig.n));

    // 15. Connection headroom for pool sizing.
    const [conn] = await tx`
      select current_setting('max_connections')::int as max,
             (select count(*)::int from pg_stat_activity) as used`;
    report("INFO", "Database connections", `${conn.used} in use of ${conn.max} max (direct); app uses the pooler`);

    // 16. Data volume (sizing).
    const sizes = await tx`
      select relname as t, n_live_tup::int as rows from pg_stat_user_tables
      where schemaname = 'public' order by n_live_tup desc limit 8`;
    report("INFO", "Largest tables (approx rows)", sizes.map((s) => `${s.t} ${s.rows}`).join(", "));
    const [db] = await tx`select pg_size_pretty(pg_database_size(current_database())) as s`;
    report("INFO", "Database size", db.s);
  });
}

// Over HTTP, as a stranger would: the Data API must not serve app schemas.
// Uses the public URL and publishable key (no secrets). Skipped if unset.
async function apiExposure() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  if (!url || !key) return report("INFO", "Data API exposure", "skipped (NEXT_PUBLIC_SUPABASE_* not set)");
  // PGRST106: schema not exposed (Data API on, public removed; development).
  // PGRST002: the Data API serves nothing (Data API disabled; production).
  const exposed = [];
  const codes = new Set();
  for (const schema of APP_SCHEMAS) {
    const res = await fetch(`${url}/rest/v1/workspaces?select=id&limit=1`, { headers: { apikey: key, "Accept-Profile": schema } });
    const body = await res.json().catch(() => ({}));
    codes.add(body.code);
    if (body.code !== "PGRST106" && body.code !== "PGRST002") exposed.push(`${schema} (HTTP ${res.status})`);
  }
  const how = codes.has("PGRST002") ? "Data API disabled (PGRST002)" : "";
  report(exposed.length ? "WARN" : "PASS", "App schemas not exposed through the Data API", exposed.join(", ") || how);
}

main()
  .then(apiExposure)
  .then(() => {
    const width = Math.max(...out.map((o) => o.check.length));
    for (const o of out) console.log(`${o.level.padEnd(4)}  ${o.check.padEnd(width)}  ${o.detail}`);
    const fails = out.filter((o) => o.level === "FAIL").length;
    const warns = out.filter((o) => o.level === "WARN").length;
    console.log(`\n${fails} fail, ${warns} warn`);
    process.exitCode = fails ? 1 : 0;
  })
  .catch((e) => {
    console.error("audit failed:", e.message);
    process.exitCode = 2;
  })
  .finally(() => sql.end());
