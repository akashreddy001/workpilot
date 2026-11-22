// Management demonstration workspace (Phase 4.3) for the DEVELOPMENT database
// only. A SEPARATE workspace: it never touches the existing demo
// ("demo-larkspur") or any real data. Proposal (owner-approved):
// docs/proposals/phase-4-demo-workspace-proposal.md.
//
//   node scripts/db/seed-meridian.mjs            create the workspace
//   node scripts/db/seed-meridian.mjs --check    count its rows and everything else
//   node scripts/db/seed-meridian.mjs --cleanup  remove it (marked rows only)
//   add --suffix <letters> to work on a separate test copy instead
//   (slug "demo-meridian-<suffix>", emails "meridian-<name>-<suffix>@...").
//
// Safety:
//   - Refuses to run if any connection setting matches .env.prod.local.
//   - Marked: workspace slug "demo-meridian", users
//     "meridian-<name>@demo.workpilot.test". Clean-up deletes only those (and
//     the workspace's own uploaded files). These markers don't overlap the
//     existing demo ("demo-<name>@...") or real accounts.
//   - Counts every row outside this workspace before and after, and fails if
//     anything outside it changed.
//   - Fictional company and people. No email is sent (accounts are created
//     already confirmed).
//
// Realism: everything is written AS the person doing it (role authenticated +
// their JWT claims, as the app does), so the database rules apply (review
// workflow, visibility, locks) and the history and notifications are produced
// by the database. Only users, memberships and the completion dates of
// approved tasks (spread over past weeks, for the reports) are written
// directly. The shared password goes to node_modules/.cache/meridian-accounts.json
// (git-ignored, never printed).

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";

import { config, parse } from "dotenv";
import postgres from "postgres";

config({ path: ".env.local", quiet: true });
const env = process.env;
const url = env.DATABASE_URL_DIRECT;
if (!url) throw new Error("DATABASE_URL_DIRECT is not set (.env.local)");
if (existsSync(".env.prod.local")) {
  const prod = parse(readFileSync(".env.prod.local"));
  for (const k of ["DATABASE_URL_DIRECT", "DATABASE_URL", "NEXT_PUBLIC_SUPABASE_URL"]) {
    if (prod[k] && env[k] && prod[k] === env[k]) throw new Error(`Refusing to run: ${k} matches the production project.`);
  }
}

const SUFFIX = (() => {
  const i = process.argv.indexOf("--suffix");
  if (i < 0) return "";
  const v = process.argv[i + 1] ?? "";
  if (!/^[a-z]{2,12}$/.test(v)) throw new Error("--suffix takes 2-12 lowercase letters");
  return v;
})();
const SLUG = SUFFIX ? `demo-meridian-${SUFFIX}` : "demo-meridian";
const DOMAIN = "demo.workpilot.test";
const EMAIL_RE = SUFFIX ? `^meridian-[a-z]+-${SUFFIX}@demo\\.workpilot\\.test$` : "^meridian-[a-z]+@demo\\.workpilot\\.test$";
const OUT = SUFFIX ? `node_modules/.cache/meridian-accounts-${SUFFIX}.json` : "node_modules/.cache/meridian-accounts.json";
const WORKSPACE_NAME = SUFFIX ? `Meridian Records & Digital Services (test ${SUFFIX})` : "Meridian Records & Digital Services";
const BUCKET = "task-attachments";

const sql = postgres(url, { max: 1, onnotice: () => {} });

// ---------------------------------------------------------------------------
// Content (fictional; see the proposal)
// ---------------------------------------------------------------------------

const DEPARTMENTS = ["Management", "Operations", "Client Delivery", "Digitisation", "Records & Archive", "Quality & Compliance"];

// key, name, role, department, job title
const PEOPLE = [
  ["elena", "Elena Varga", "owner", "Management", "Managing Director"],
  ["samuel", "Samuel Osei", "admin", "Operations", "Operations Director"],
  ["grace", "Grace Liu", "admin", "Quality & Compliance", "Head of Quality"],
  ["rafael", "Rafael Moreno", "manager", "Client Delivery", "Client Delivery Manager"],
  ["hannah", "Hannah Becker", "manager", "Digitisation", "Digitisation Manager"],
  ["arjun", "Arjun Nair", "manager", "Records & Archive", "Records Manager"],
  ["olivia", "Olivia Grant", "member", "Client Delivery", "Account Coordinator"],
  ["marcus", "Marcus Reid", "member", "Client Delivery", "Client Support Specialist"],
  ["leila", "Leila Haddad", "member", "Client Delivery", "Onboarding Specialist"],
  ["tom", "Tom Novak", "member", "Digitisation", "Scanning Technician"],
  ["priscilla", "Priscilla Mensah", "member", "Digitisation", "Indexing Specialist"],
  ["kenji", "Kenji Watanabe", "member", "Digitisation", "Imaging Technician"],
  ["sofia", "Sofia Lindqvist", "member", "Records & Archive", "Records Analyst"],
  ["ahmed", "Ahmed Farouk", "member", "Records & Archive", "Archivist"],
  ["nina", "Nina Petrov", "member", "Quality & Compliance", "Compliance Officer"],
  ["ben", "Ben Okoro", "member", "Operations", "Facilities Coordinator"],
];
// A confirmed account in no workspace, for a live invitation.
const NEWCOMER = ["jamie", "Jamie Ortiz"];

const LABELS = [
  ["Client request", "blue"], ["Blocked", "red"], ["Compliance", "purple"], ["Quick win", "green"],
  ["Waiting on client", "amber"], ["Quality check", "teal"], ["Scanning", "indigo"], ["Billing", "orange"],
];

// key, name, description, status, owner, department, creator, start, due
const PROJECTS = [
  ["CLP", "Client portal rollout", "A self-service portal where clients upload documents, sign agreements and follow their first batch.", "active", "rafael", "Client Delivery", "samuel", -40, 25],
  ["HSP", "Riverside Hospital records digitisation", "Scan, index and quality-check the patient records of Riverside Hospital (fictional client), batch by batch.", "active", "hannah", "Digitisation", "samuel", -60, 10],
  ["RRP", "Retention schedule refresh", "Review retention periods for every record class and agree destruction schedules with clients.", "active", "arjun", "Records & Archive", "samuel", -28, 45],
  ["ISO", "ISO 27001 surveillance audit", "Prepare evidence, close last year's findings and host the external surveillance audit.", "active", "grace", "Quality & Compliance", "samuel", -35, 18],
  ["WHM", "Archive warehouse expansion", "Add a climate-controlled mezzanine to the archive warehouse and move the boxes, with zero losses.", "completed", "samuel", "Operations", "elena", -96, -6],
  ["CXS", "Customer satisfaction survey", "A short survey of our clients. Paused until the portal launches.", "on_hold", "rafael", "Client Delivery", "samuel", -20, 70],
];

// Task states: T to do · P in progress · C cancelled · R submitted for review
// today · A:reviewer approved · X:reviewer changes requested (FEEDBACK) ·
// O:approver:reopener approved, then reopened (REOPEN_REASON).
// [#, project, title, assignee | null, state, priority, due, labels]
const TASKS = [
  [1, "CLP", "Map the current onboarding steps", "leila", "A:samuel", "medium", -30, ["Quick win"]],
  [2, "CLP", "Agree portal requirements with sales", "rafael", "A:samuel", "high", -24, []],
  [3, "CLP", "Write the client welcome pack", "olivia", "R", "medium", 2, ["Client request"]],
  [4, "CLP", "Design the document upload page", "leila", "P", "high", 6, []],
  [5, "CLP", "Set up portal accounts for pilot clients", "marcus", "X:samuel", "high", 3, ["Client request"]],
  [6, "CLP", "Review data-protection wording", "nina", "R", "high", 1, ["Compliance"]],
  [7, "CLP", "Train the support team on the portal", "marcus", "T", "medium", 14, []],
  [8, "CLP", "Collect feedback from pilot clients", "olivia", "T", "high", 16, ["Waiting on client"]],
  [9, "CLP", "Fix the pilot client's duplicate account", "marcus", "A:grace", "urgent", -3, ["Client request"]],
  [10, "CLP", "Set up billing codes for onboarding fees", "rafael", "T", "medium", 9, ["Billing"]],
  [11, "CLP", "Translate the welcome pack into Spanish", null, "T", "low", 20, []],
  [12, "HSP", "Collect batch 1 from the hospital", "kenji", "A:samuel", "high", -40, ["Scanning"]],
  [13, "HSP", "Scan batch 1 (12,000 pages)", "tom", "A:samuel", "high", -33, ["Scanning"]],
  [14, "HSP", "Index batch 1", "priscilla", "A:grace", "medium", -27, []],
  [15, "HSP", "Quality-check batch 1", "tom", "A:grace", "high", -22, ["Quality check"]],
  [16, "HSP", "Collect batch 2 from the hospital", "kenji", "A:samuel", "high", -20, ["Scanning"]],
  [17, "HSP", "Scan batch 2 (15,500 pages)", "tom", "A:samuel", "high", -14, ["Scanning"]],
  [18, "HSP", "Index batch 2", "priscilla", "R", "medium", -2, []],
  [19, "HSP", "Quality-check batch 2", "tom", "X:samuel", "high", -1, ["Quality check"]],
  [20, "HSP", "Re-scan 35 faded pages from batch 2", "tom", "T", "medium", -3, ["Quality check"]],
  [21, "HSP", "Replace the worn rollers on scanner 2", "kenji", "P", "urgent", -1, ["Blocked"]],
  [22, "HSP", "Collect batch 3 from the hospital", "kenji", "T", "high", 4, ["Scanning"]],
  [23, "HSP", "Scan batch 3", null, "T", "high", 9, ["Scanning"]],
  [24, "HSP", "Agree the index fields for X-ray envelopes", "hannah", "T", "high", 0, ["Waiting on client"]],
  [25, "HSP", "Send the weekly progress report to the hospital", "hannah", "T", "medium", 1, ["Client request"]],
  [26, "HSP", "Invoice batches 1 and 2", "olivia", "A:grace", "medium", -8, ["Billing"]],
  [27, "HSP", "Order replacement toner", "kenji", "C", "low", -15, []],
  [28, "RRP", "List every record class we store", "sofia", "A:grace", "medium", -18, []],
  [29, "RRP", "Compare retention periods with legal guidance", "sofia", "P", "high", 5, []],
  [30, "RRP", "Draft the destruction certificate template", "ahmed", "O:grace:elena", "medium", 4, []],
  [31, "RRP", "Check legal holds before any destruction", "nina", "T", "urgent", 12, ["Compliance"]],
  [32, "RRP", "Tag boxes due for review in the archive", null, "T", "low", 26, []],
  [33, "RRP", "Get sign-off from the managing director", "elena", "T", "high", 40, []],
  [34, "ISO", "Close last year's minor findings", "nina", "A:grace", "high", -14, ["Compliance"]],
  [35, "ISO", "Update the statement of applicability", "nina", "R", "high", 3, ["Compliance"]],
  [36, "ISO", "Run the internal access review", "samuel", "R", "high", 5, ["Compliance"]],
  [37, "ISO", "Refresh security awareness training", "marcus", "A:grace", "medium", -6, []],
  [38, "ISO", "Book the auditor's site visit", "grace", "A:samuel", "medium", -20, ["Quick win"]],
  [39, "ISO", "Test the backup restore and record the result", "priscilla", "T", "high", 9, ["Compliance"]],
  [40, "ISO", "Fix the broken badge reader at door 3", "kenji", "T", "urgent", -2, ["Blocked"]],
  [41, "WHM", "Survey the new mezzanine", "ben", "A:samuel", "high", -88, []],
  [42, "WHM", "Get the fire officer's approval", "samuel", "A:elena", "high", -75, []],
  [43, "WHM", "Install shelving and climate sensors", "ben", "A:samuel", "high", -45, []],
  [44, "WHM", "Move boxes, wave 1", "ahmed", "A:samuel", "urgent", -30, []],
  [45, "WHM", "Move boxes, wave 2", "sofia", "A:samuel", "urgent", -20, []],
  [46, "WHM", "Reconcile box counts after the move", "sofia", "A:samuel", "high", -10, ["Quality check"]],
  [47, "WHM", "Hand back the old storage keys", "ben", "A:samuel", "low", -6, []],
  [48, "CXS", "Choose a survey tool", "olivia", "A:samuel", "low", -10, []],
  [49, "CXS", "Draft the survey questions", "leila", "T", "medium", 30, []],
  [50, "CXS", "Pick the first 20 clients to survey", null, "T", "low", 35, []],
];
const REPORTER = { WHM: "elena" }; // otherwise Samuel

const FEEDBACK = {
  5: "Two pilot accounts still use the old password policy. Please apply the new rules and test again.",
  19: "The sample covers only boxes 1–10. Please sample boxes 11–20 as well and attach the results.",
};
const REOPEN_REASON = { 30: "Legal asked us to add a witness signature line." };

// [#, items, how many the assignee has ticked]
const CHECKLISTS = [
  [3, ["Who we are", "Your first week", "Uploading documents", "Contacts"], 4],
  [13, ["Unpack and log boxes", "Remove staples", "Scan boxes 1–20", "Scan boxes 21–40", "Upload to indexing"], 5],
  [19, ["Sample boxes 1–10", "Sample boxes 11–20", "Record faded pages", "Attach results"], 2],
  [5, ["Create pilot accounts", "Apply password rules", "Test sign-in"], 1],
  [35, ["Access control", "Asset management", "Cryptography", "Operations security", "Supplier relationships"], 5],
  [29, ["Health records", "Financial records", "HR records", "Client correspondence"], 2],
  [22, ["Confirm pick-up time", "Book the van", "Log the boxes"], 0],
  [30, ["Draft layout", "Legal wording", "Witness line"], 2],
];

// [#, author, text, when]  when: "setup" (before today's events) or "today".
// @key becomes a mention. Authors and mentions can all see the task.
const COMMENTS = [
  [19, "tom", "Sampled 300 pages from boxes 1–10: 35 are too faded and need a re-scan.", "setup"],
  [19, "hannah", "Thanks Tom, I've logged the re-scan as its own task.", "setup"],
  [21, "kenji", "Parts arrive tomorrow. The engineer is booked for 9am.", "setup"],
  [18, "priscilla", "Index complete. @hannah ready for review.", "setup"],
  [18, "arjun", "Once this is approved, please flag any boxes past their retention date.", "setup"],
  [24, "hannah", "Still waiting for the hospital's records lead to confirm the field list.", "setup"],
  [3, "olivia", "First draft attached. @rafael could you check the week-one section?", "setup"],
  [3, "rafael", "Looks good. Add a short FAQ, then send it for review.", "setup"],
  [5, "marcus", "Applying the new password rules to all pilot accounts and testing again.", "today"],
  [6, "nina", "Two small changes in the consent paragraph; otherwise ready.", "setup"],
  [35, "nina", "All controls reviewed. Version 3 attached.", "setup"],
  [35, "grace", "Thanks Nina, I'll review it today.", "setup"],
  [36, "samuel", "Managers have until Wednesday to confirm their team's access.", "setup"],
  [30, "ahmed", "Template drafted to the new policy wording.", "setup"],
  [30, "ahmed", "Adding the witness signature line now.", "today"],
  [29, "sofia", "Health and financial records done; HR records next.", "setup"],
  [29, "arjun", "Great progress. Let's review it together on Thursday.", "setup"],
  [46, "sofia", "All 4,212 boxes accounted for.", "setup"],
  [46, "samuel", "Brilliant work, everyone. Zero lost boxes.", "setup"],
  [48, "rafael", "Paused until the portal launches.", "setup"],
];

const PDF = `%PDF-1.4
1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj
2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj
3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 595 842]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>endobj
4 0 obj<</Length 88>>stream
BT /F1 18 Tf 72 770 Td (Statement of applicability - draft v3) Tj 0 -28 Td (Demo document) Tj ET
endstream endobj
5 0 obj<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>endobj
trailer<</Root 1 0 R>>
%%EOF
`;
// [#, uploader, file name, type, content]
const ATTACHMENTS = [
  [3, "olivia", "welcome-pack-draft.txt", "text/plain",
    "Welcome to Meridian Records & Digital Services (demo)\n\n1. Who we are\n2. Your first week\n3. Uploading documents\n4. Contacts\n"],
  [19, "tom", "batch-2-qc-sample.csv", "text/csv",
    "box,pages_sampled,faded,misindexed,result\n1,30,4,0,rescan\n2,30,0,0,pass\n3,30,6,1,rescan\n4,30,0,0,pass\n"],
  [35, "nina", "statement-of-applicability-v3.pdf", "application/pdf", PDF],
];

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const emailOf = (key) => `meridian-${key}${SUFFIX ? `-${SUFFIX}` : ""}@${DOMAIN}`;

/** Run as a signed-in user: the database rules apply, and auth.uid() names them. */
function as(userId, run) {
  return sql.begin(async (tx) => {
    await tx`select set_config('request.jwt.claims', ${JSON.stringify({ sub: userId, role: "authenticated" })}, true)`;
    await tx`set local role authenticated`;
    return run(tx);
  });
}

const day = (n) => {
  const d = new Date();
  d.setUTCHours(0, 0, 0, 0);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};

/** Everything outside this workspace (the existing demo, real data). */
async function otherCounts() {
  const [c] = await sql`
    select
      (select count(*)::int from auth.users where email is null or email !~ ${EMAIL_RE}) users,
      (select count(*)::int from public.workspaces where slug <> ${SLUG}) workspaces,
      (select count(*)::int from public.workspace_members m join public.workspaces w on w.id = m.workspace_id where w.slug <> ${SLUG}) members,
      (select count(*)::int from public.projects p join public.workspaces w on w.id = p.workspace_id where w.slug <> ${SLUG}) projects,
      (select count(*)::int from public.tasks t join public.projects p on p.id = t.project_id join public.workspaces w on w.id = p.workspace_id where w.slug <> ${SLUG}) tasks,
      (select count(*)::int from public.task_comments c join public.tasks t on t.id = c.task_id join public.projects p on p.id = t.project_id join public.workspaces w on w.id = p.workspace_id where w.slug <> ${SLUG}) comments,
      (select count(*)::int from public.task_reviews r join public.workspaces w on w.id = r.workspace_id where w.slug <> ${SLUG}) reviews,
      (select count(*)::int from public.activity_log a join public.workspaces w on w.id = a.workspace_id where w.slug <> ${SLUG}) activity,
      (select count(*)::int from public.notifications n join public.workspaces w on w.id = n.workspace_id where w.slug <> ${SLUG}) notifications,
      (select count(*)::int from public.notifications n join public.workspaces w on w.id = n.workspace_id where w.slug <> ${SLUG} and n.read_at is null) unread,
      (select count(*)::int from public.labels l join public.workspaces w on w.id = l.workspace_id where w.slug <> ${SLUG}) labels,
      (select count(*)::int from public.project_access a join public.workspaces w on w.id = a.workspace_id where w.slug <> ${SLUG}) grants,
      (select count(*)::int from public.task_attachments a join public.workspaces w on w.id = a.workspace_id where w.slug <> ${SLUG}) attachments,
      (select count(*)::int from storage.objects o where o.bucket_id = ${BUCKET}
         and not exists (select 1 from public.workspaces w where w.slug = ${SLUG} and o.name like w.id::text || '/%')) files,
      (select md5(coalesce(string_agg(t.id::text || t.status || coalesce(t.assignee_id::text, ''), ',' order by t.id), ''))
         from public.tasks t join public.projects p on p.id = t.project_id join public.workspaces w on w.id = p.workspace_id where w.slug <> ${SLUG}) tasks_hash`;
  return c;
}

async function ownCounts() {
  const [c] = await sql`
    select
      (select count(*)::int from auth.users where email ~ ${EMAIL_RE}) users,
      (select count(*)::int from public.workspaces where slug = ${SLUG}) workspaces,
      (select count(*)::int from public.projects p join public.workspaces w on w.id = p.workspace_id where w.slug = ${SLUG}) projects,
      (select count(*)::int from public.tasks t join public.projects p on p.id = t.project_id join public.workspaces w on w.id = p.workspace_id where w.slug = ${SLUG}) tasks,
      (select count(*)::int from public.task_reviews r join public.workspaces w on w.id = r.workspace_id where w.slug = ${SLUG}) reviews,
      (select count(*)::int from public.task_checklist_items c join public.workspaces w on w.id = c.workspace_id where w.slug = ${SLUG}) checklist_items,
      (select count(*)::int from public.task_labels x join public.workspaces w on w.id = x.workspace_id where w.slug = ${SLUG}) task_labels,
      (select count(*)::int from public.task_comments c join public.tasks t on t.id = c.task_id join public.projects p on p.id = t.project_id join public.workspaces w on w.id = p.workspace_id where w.slug = ${SLUG}) comments,
      (select count(*)::int from public.task_attachments a join public.workspaces w on w.id = a.workspace_id where w.slug = ${SLUG} and a.uploaded_at is not null) attachments,
      (select count(*)::int from public.project_access a join public.workspaces w on w.id = a.workspace_id where w.slug = ${SLUG}) grants,
      (select count(*)::int from public.activity_log a join public.workspaces w on w.id = a.workspace_id where w.slug = ${SLUG}) activity,
      (select count(*)::int from public.notifications n join public.workspaces w on w.id = n.workspace_id where w.slug = ${SLUG}) notifications,
      (select count(*)::int from storage.objects o join public.workspaces w on o.name like w.id::text || '/%' where o.bucket_id = ${BUCKET} and w.slug = ${SLUG}) files`;
  return c;
}

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

async function storageClient(email, password) {
  const { createClient } = await import("@supabase/supabase-js");
  const client = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { error } = await client.auth.signInWithPassword({ email, password });
  if (error) throw new Error(`Couldn't sign in as ${email}: ${error.message}`);
  return client;
}

// ---------------------------------------------------------------------------
// Clean-up (marked rows only)
// ---------------------------------------------------------------------------

async function cleanup() {
  const before = await otherCounts();
  const files = await sql`
    select o.name from storage.objects o join public.workspaces w on o.name like w.id::text || '/%'
    where o.bucket_id = ${BUCKET} and w.slug = ${SLUG}`;
  if (files.length) {
    let saved = null;
    try { saved = JSON.parse(readFileSync(OUT, "utf8")); } catch { /* no saved password */ }
    if (!saved) throw new Error(`${files.length} file(s) in Storage but ${OUT} is missing, so they can't be removed. Nothing deleted.`);
    const client = await storageClient(emailOf("elena"), saved.password);
    const { data, error } = await client.storage.from(BUCKET).remove(files.map((f) => f.name));
    await client.auth.signOut({ scope: "local" });
    if (error || (data?.length ?? 0) < files.length) throw new Error(`Couldn't remove the files: ${error?.message ?? "some remained"}. Nothing else deleted.`);
  }
  const ws = await sql`delete from public.workspaces where slug = ${SLUG} returning slug`;
  const us = await sql`delete from auth.users where email ~ ${EMAIL_RE} returning id`;
  const after = await otherCounts();
  if (!same(before, after)) throw new Error(`Data outside ${SLUG} changed during clean-up: ${JSON.stringify({ before, after })}`);
  console.log(`removed ${ws.length} workspace, ${us.length} user(s), ${files.length} file(s); left: ${JSON.stringify(await ownCounts())}`);
  console.log(`everything else unchanged: ${JSON.stringify(after)}`);
}

// ---------------------------------------------------------------------------
// Seed
// ---------------------------------------------------------------------------

async function seed() {
  const existing = await ownCounts();
  if (existing.users || existing.workspaces) throw new Error(`${SLUG} already exists. Use --cleanup first.`);
  const before = await otherCounts();
  const t0 = Date.now();
  const password = randomBytes(12).toString("base64url");
  const [ext] = await sql`select n.nspname as s from pg_proc p join pg_namespace n on n.oid = p.pronamespace where p.proname = 'crypt' limit 1`;
  const U = {};
  const D = {};

  // 1. Accounts (already confirmed), workspace, departments, memberships.
  await sql.begin(async (tx) => {
    for (const [key, name] of [...PEOPLE.map(([k, n]) => [k, n]), NEWCOMER]) {
      const [u] = await tx.unsafe(
        `insert into auth.users (instance_id, id, aud, role, email, encrypted_password, email_confirmed_at, raw_app_meta_data, raw_user_meta_data, created_at, updated_at, confirmation_token, recovery_token, email_change_token_new, email_change)
         values ('00000000-0000-0000-0000-000000000000', gen_random_uuid(), 'authenticated', 'authenticated', $1, "${ext.s}".crypt($2, "${ext.s}".gen_salt('bf')), now(),
                 '{"provider":"email","providers":["email"]}', $3::jsonb, now(), now(), '', '', '', '') returning id`,
        [emailOf(key), password, { name }],
      );
      U[key] = u.id;
      await tx`insert into auth.identities (provider_id, user_id, identity_data, provider, created_at, updated_at)
        values (${u.id}, ${u.id}, ${sql.json({ sub: u.id, email: emailOf(key), email_verified: true })}, 'email', now(), now())`;
    }
    const [ws] = await tx`insert into public.workspaces (name, slug) values (${WORKSPACE_NAME}, ${SLUG}) returning id`;
    U.workspace = ws.id;
    for (const d of DEPARTMENTS) {
      const [row] = await tx`insert into public.departments (workspace_id, name) values (${ws.id}, ${d}) returning id`;
      D[d] = row.id;
    }
    for (const [key, , role, dept, title] of PEOPLE) {
      await tx`insert into public.workspace_members (workspace_id, user_id, role, department_id, job_title)
        values (${ws.id}, ${U[key]}, ${role}::public.member_role, ${D[dept]}, ${title})`;
    }
  });
  const wsId = U.workspace;

  // 2. Labels (an admin).
  const L = {};
  await as(U.samuel, async (tx) => {
    for (const [name, color] of LABELS) {
      const [row] = await tx`insert into public.labels (workspace_id, name, color) values (${wsId}, ${name}, ${color}) returning id`;
      L[name] = row.id;
    }
  });

  // 3. Projects, by their creators (with departments).
  const P = {};
  for (const [key, name, description, status, owner, dept, creator, start, due] of PROJECTS) {
    const [row] = await as(U[creator], (tx) => tx`
      insert into public.projects (workspace_id, key, name, description, status, owner_id, start_date, due_date, department_id)
      values (${wsId}, ${key}, ${name}, ${description}, ${status}::public.project_status, ${U[owner]}, ${day(start)}, ${day(due)}, ${D[dept]})
      returning id`);
    P[key] = row.id;
  }
  // Cross-department access: Grace gives Arjun (Records) the hospital project.
  await as(U.grace, (tx) => tx`insert into public.project_access (project_id, user_id) values (${P.HSP}, ${U.arjun})`);

  // 4. Tasks, by their reporters. Created the way the app allows (never Done
  //    or Cancelled): reviewed ones start In review; today's submissions
  //    start In progress.
  const T = {};
  const START = (state) => (state.startsWith("A") || state.startsWith("X") || state.startsWith("O") ? "in_review" : state === "P" || state === "R" ? "in_progress" : "todo");
  for (const [n, pkey, title, assignee, state, priority, due, labels] of TASKS) {
    const reporter = REPORTER[pkey] ?? "samuel";
    const [row] = await as(U[reporter], async (tx) => {
      const r = await tx`
        insert into public.tasks (project_id, title, status, priority, assignee_id, reporter_id, due_date)
        values (${P[pkey]}, ${title}, ${START(state)}::public.task_status, ${priority}::public.task_priority,
                ${assignee ? U[assignee] : null}, ${U[reporter]}, ${day(due)})
        returning id`;
      for (const l of labels) await tx`insert into public.task_labels (task_id, label_id) values (${r[0].id}, ${L[l]})`;
      return r;
    });
    T[n] = row.id;
  }
  const taskOf = (n) => TASKS.find((t) => t[0] === n);

  // 5. Checklists: structure by an admin, ticks by the assignee.
  for (const [n, items, ticked] of CHECKLISTS) {
    const ids = await as(U.samuel, async (tx) => {
      const out = [];
      for (const body of items) out.push((await tx`insert into public.task_checklist_items (task_id, body) values (${T[n]}, ${body}) returning id`)[0].id);
      return out;
    });
    const who = taskOf(n)[3];
    await as(U[who], async (tx) => {
      for (const id of ids.slice(0, ticked)) await tx`update public.task_checklist_items set is_done = true where id = ${id}`;
    });
  }

  // 6. Comments written before today.
  const mention = (text) => text.replace(/@([a-z]+)/g, (m, k) => (U[k] ? `<@${U[k]}>` : m));
  for (const [n, author, text, when] of COMMENTS) {
    if (when !== "setup") continue;
    await as(U[author], (tx) => tx`insert into public.task_comments (task_id, author_id, body) values (${T[n]}, ${U[author]}, ${mention(text)})`);
  }

  // 7. Files, the app's way: a pending row, the upload, then finish.
  for (const [n, who, fileName, contentType, content] of ATTACHMENTS) {
    const bytes = Buffer.from(content, "utf8");
    const [row] = await as(U[who], (tx) => tx`
      insert into public.task_attachments (task_id, file_name, content_type, size_bytes, uploaded_by)
      values (${T[n]}, ${fileName}, ${contentType}, ${bytes.length}, ${U[who]})
      returning id, object_path`);
    const client = await storageClient(emailOf(who), password);
    const { error } = await client.storage.from(BUCKET).upload(row.object_path, bytes, { contentType, upsert: false });
    await client.auth.signOut({ scope: "local" });
    if (error) throw new Error(`Upload failed for ${fileName}: ${error.message}`);
    const [fin] = await as(U[who], (tx) => tx`select private.finish_attachment(${row.id}::uuid) as ok`);
    if (!fin.ok) throw new Error(`Couldn't finish the upload of ${fileName}`);
  }

  // 8. Past decisions: approvals (and the approval that's reopened today);
  //    the cancelled task.
  for (const [n, , , , state] of TASKS) {
    if (state.startsWith("A:")) {
      await as(U[state.slice(2)], (tx) => tx`insert into public.task_reviews (task_id, decision) values (${T[n]}, 'approved')`);
    } else if (state.startsWith("O:")) {
      await as(U[state.split(":")[1]], (tx) => tx`insert into public.task_reviews (task_id, decision) values (${T[n]}, 'approved')`);
    } else if (state === "C") {
      await as(U.samuel, (tx) => tx`update public.tasks set status = 'cancelled' where id = ${T[n]}`);
    }
  }
  // Completion dates over the past weeks (on the due date, never in the
  // future), so the reports have a history. Written directly: completed_at
  // isn't protected; history timestamps are, and aren't touched.
  await sql.begin(async (tx) => {
    for (const [n, , , , state, , due] of TASKS) {
      if (!state.startsWith("A:")) continue;
      await tx`update public.tasks set completed_at = now() + make_interval(days => ${Math.min(-1, due)}::int, hours => ${-(n % 7)}::int) where id = ${T[n]}`;
    }
  });

  // 9. Everything so far happened before today: mark it read.
  await sql`update public.notifications set read_at = now() where workspace_id = ${wsId} and read_at is null`;

  // 10. Today's events, as the people doing them (these stay unread).
  for (const [n, , , , state] of TASKS) {
    if (state.startsWith("X:")) {
      await as(U[state.slice(2)], (tx) => tx`insert into public.task_reviews (task_id, decision, note) values (${T[n]}, 'rejected', ${FEEDBACK[n]})`);
    } else if (state.startsWith("O:")) {
      await as(U[state.split(":")[2]], (tx) => tx`insert into public.task_reviews (task_id, decision, note) values (${T[n]}, 'reopened', ${REOPEN_REASON[n]})`);
    }
  }
  for (const [n, author, text, when] of COMMENTS) {
    if (when !== "today") continue;
    await as(U[author], (tx) => tx`insert into public.task_comments (task_id, author_id, body) values (${T[n]}, ${U[author]}, ${mention(text)})`);
  }
  for (const [n, , , assignee, state] of TASKS) {
    if (state !== "R") continue;
    await as(U[assignee], (tx) => tx`update public.tasks set status = 'in_review' where id = ${T[n]}`);
  }

  await sql`analyze`;
  const after = await otherCounts();
  if (!same(before, after)) throw new Error(`Data outside ${SLUG} changed during the seed: ${JSON.stringify({ before, after })}`);

  mkdirSync("node_modules/.cache", { recursive: true });
  writeFileSync(OUT, JSON.stringify({
    note: "Management demo accounts (development project only). All use the same password. Created by scripts/db/seed-meridian.mjs.",
    password,
    workspace: { name: WORKSPACE_NAME, slug: SLUG },
    accounts: [
      ...PEOPLE.map(([key, name, role, dept, title]) => ({ email: emailOf(key), name, role: role === "member" ? "employee" : role, department: dept, title })),
      { email: emailOf(NEWCOMER[0]), name: NEWCOMER[1], role: "no workspace yet: invite them during the demo" },
    ],
  }, null, 2));
  console.log(`seeded ${SLUG} in ${((Date.now() - t0) / 1000).toFixed(1)}s: ${JSON.stringify(await ownCounts())}`);
  console.log(`everything else unchanged: ${JSON.stringify(after)}`);
  console.log(`accounts and password: ${OUT} (git-ignored)`);
}

try {
  const args = process.argv.slice(2);
  if (args.includes("--check")) {
    console.log("meridian:", JSON.stringify(await ownCounts()));
    console.log("everything else:", JSON.stringify(await otherCounts()));
  } else if (args.includes("--cleanup")) {
    await cleanup();
  } else {
    await seed();
  }
} finally {
  await sql.end();
}
