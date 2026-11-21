// Demo workspace (roadmap R1) for the DEVELOPMENT database only.
//
//   node scripts/db/seed-demo.mjs            create the demo workspace
//   node scripts/db/seed-demo.mjs --reset    remove it, then create it again
//                                            (dates are relative to today, so
//                                            re-run it the day before a demo)
//   node scripts/db/seed-demo.mjs --cleanup  remove it
//   node scripts/db/seed-demo.mjs --check    count demo and non-demo data only
//   add --superadmin to seed/reset: also make a demo Super Admin (in no
//   workspace). Viewing workspaces as them writes permanent rows to the
//   append-only admin audit log, so it's opt-in.
//
// Safety:
//   - Refuses to run if any connection setting matches .env.prod.local.
//   - Everything is marked: workspace slug "demo-larkspur", users
//     "demo-<name>@demo.workpilot.test". Clean-up deletes only rows with
//     those markers (and the demo's own uploaded files).
//   - Counts every non-demo row (your real account and workspace) before and
//     after, and fails if anything outside the demo changed.
//   - Fictional company and people; no real Filesie names or customer data.
//   - No email is sent: accounts are created already confirmed.
//
// Realism (permission model v2): owners and admins create the projects,
// tasks, labels and checklists; assignees tick their checklists, attach
// evidence and move their tasks along; an admin approves. Everything is done
// AS the person doing it (role authenticated +
// their JWT claims, as the app does), so RLS applies and the activity history
// and notifications name the right people. Only users, memberships and the
// completion dates of finished tasks (spread over past weeks, for the
// reports) are written directly. Creation dates and the history show the day
// the seed ran: the database protects those timestamps, and this script
// doesn't bypass that.
//
// The shared demo password and the account list go to
// node_modules/.cache/demo-accounts.json (git-ignored, never printed).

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

// --suffix <letters>: seed a separate copy (slug "demo-larkspur-<suffix>",
// emails "demo-<name>-<suffix>@..."), e.g. to test this script without
// touching the demo. Its clean-up and its "non-demo data unchanged" check then
// treat the real demo workspace as data that must not change.
const SUFFIX = (() => {
  const i = process.argv.indexOf("--suffix");
  if (i < 0) return "";
  const v = process.argv[i + 1] ?? "";
  if (!/^[a-z]{2,12}$/.test(v)) throw new Error("--suffix takes 2-12 lowercase letters");
  return v;
})();
const SLUG = SUFFIX ? `demo-larkspur-${SUFFIX}` : "demo-larkspur";
const DOMAIN = "demo.workpilot.test";
const EMAIL_RE = SUFFIX ? `^demo-[a-z]+-${SUFFIX}@demo\\.workpilot\\.test$` : "^demo-[a-z]+@demo\\.workpilot\\.test$";
const OUT = SUFFIX ? `node_modules/.cache/demo-accounts-${SUFFIX}.json` : "node_modules/.cache/demo-accounts.json";
const WORKSPACE_NAME = SUFFIX ? `Larkspur Document Services (test ${SUFFIX})` : "Larkspur Document Services";
const BUCKET = "task-attachments";

const sql = postgres(url, { max: 1, onnotice: () => {} });

// ---------------------------------------------------------------------------
// Content (fictional)
// ---------------------------------------------------------------------------

const DEPARTMENTS = ["Management", "Operations", "Client Services", "Digitisation", "Records Management", "Quality & Compliance"];

// key, name, role, department, job title
const PEOPLE = [
  ["priya", "Priya Raman", "owner", "Management", "Managing Director"],
  ["daniel", "Daniel Okafor", "admin", "Operations", "Operations Lead"],
  ["meera", "Meera Iyer", "manager", "Client Services", "Client Services Manager"],
  ["tomas", "Tomás Silva", "manager", "Digitisation", "Digitisation Manager"],
  ["aisha", "Aisha Khan", "member", "Client Services", "Account Coordinator"],
  ["ben", "Ben Carter", "member", "Client Services", "Client Support Specialist"],
  ["sofia", "Sofia Rossi", "member", "Client Services", "Onboarding Specialist"],
  ["chen", "Chen Wei", "member", "Digitisation", "Scanning Technician"],
  ["luis", "Luis Ortega", "member", "Digitisation", "Indexing Specialist"],
  ["ravi", "Ravi Shah", "member", "Digitisation", "Imaging Technician"],
  ["kavya", "Kavya Menon", "member", "Records Management", "Records Analyst"],
  ["nadia", "Nadia Petrova", "member", "Records Management", "Archivist"],
  ["fatima", "Fatima Noor", "member", "Quality & Compliance", "Compliance Officer"],
];

// A confirmed account in no workspace, so an invitation can be accepted live
// during the demo without any email.
const NEWCOMER = ["jordan", "Jordan Lee"];

const LABELS = [
  ["Client request", "blue"],
  ["Blocked", "red"],
  ["Compliance", "purple"],
  ["Quick win", "green"],
  ["Waiting on client", "amber"],
  ["Quality check", "teal"],
  ["Scanning", "indigo"],
  ["Billing", "orange"],
];

// key, name, description, status, owner, created by, start (days from today), due
const PROJECTS = [
  ["ONB", "Client onboarding portal", "A self-service portal where new clients upload documents, sign agreements and track their first batch.", "active", "meera", "daniel", -42, 24],
  ["SCAN", "St. Aldric Hospital records digitisation", "Scan, index and quality-check 180,000 patient records for St. Aldric Hospital (fictional client), batch by batch.", "active", "tomas", "daniel", -63, 9],
  ["RET", "Records retention policy review", "Review retention periods for every record class and agree destruction schedules with clients.", "active", "kavya", "daniel", -28, 46],
  ["ISO", "ISO 27001 surveillance audit", "Prepare evidence, close last year's findings and host the external surveillance audit.", "active", "fatima", "daniel", -35, 17],
  ["MOVE", "Warehouse relocation", "Move the archive store to the new climate-controlled warehouse with zero lost boxes.", "completed", "daniel", "daniel", -96, -6],
  ["NEWS", "Client newsletter relaunch", "A quarterly newsletter for clients. Paused until the onboarding portal launches.", "on_hold", "meera", "priya", -20, 70],
];

// Phase 3: each project's department (its manager sees it). Plan D3.
const PROJECT_DEPARTMENT = {
  ONB: "Client Services",
  NEWS: "Client Services",
  SCAN: "Digitisation",
  RET: "Records Management",
  ISO: "Quality & Compliance",
  MOVE: "Operations",
};

// Task: [title, assignee | null, status, priority, due (days from today) | null, labels, reporter?]
// Status: T todo, P in progress, R in review, D done, C cancelled. The reporter
// defaults to the project's creator.
const S = { T: "todo", P: "in_progress", R: "in_review", D: "done", C: "cancelled" };
const TASKS = {
  ONB: [
    ["Map the current onboarding steps", "sofia", "D", "medium", -30, ["Quick win"]],
    ["Agree portal requirements with sales", "meera", "D", "high", -24, []],
    ["Draft the client welcome pack", "aisha", "R", "medium", 2, ["Client request"]],
    ["Design the document upload page", "sofia", "P", "high", 5, []],
    ["Write the e-signature agreement text", "aisha", "P", "medium", 8, ["Compliance"]],
    ["Set up the client status tracker", "ben", "T", "medium", 12, []],
    ["Collect feedback from three pilot clients", "ben", "T", "high", 16, ["Waiting on client"]],
    ["Prepare training for the support team", "ben", "T", "low", 20, []],
    ["Choose the portal's file size limits", "sofia", "D", "low", -12, ["Quick win"]],
    ["Translate the welcome pack into Spanish", null, "T", "low", 22, []],
    ["Review data-protection wording with compliance", "fatima", "R", "high", 1, ["Compliance"]],
    ["Fix the pilot client's duplicate account", "ben", "D", "urgent", -3, ["Client request"]],
    ["Set up billing codes for onboarding fees", "aisha", "T", "medium", -1, ["Billing"]],
    ["Decide on portal launch date", "meera", "T", "high", 10, []],
  ],
  SCAN: [
    ["Collect batch 12 from the hospital", "ravi", "D", "high", -40, ["Scanning"]],
    ["Scan batch 12 (14,000 pages)", "chen", "D", "high", -33, ["Scanning"]],
    ["Index batch 12", "luis", "D", "medium", -27, []],
    ["Quality-check batch 12", "chen", "D", "high", -22, ["Quality check"]],
    ["Collect batch 13 from the hospital", "ravi", "D", "high", -25, ["Scanning"]],
    ["Scan batch 13 (16,500 pages)", "chen", "D", "high", -18, ["Scanning"]],
    ["Index batch 13", "luis", "D", "medium", -11, []],
    ["Quality-check batch 13", "chen", "R", "high", -4, ["Quality check"]],
    ["Collect batch 14 from the hospital", "ravi", "D", "high", -10, ["Scanning"]],
    ["Scan batch 14 (12,800 pages)", "chen", "P", "high", -2, ["Scanning", "Blocked"]],
    ["Index batch 14", "luis", "T", "medium", 3, []],
    ["Replace the worn rollers on scanner 2", "ravi", "P", "urgent", -1, ["Blocked"]],
    ["Agree the index fields for X-ray envelopes", "tomas", "T", "high", 0, ["Waiting on client"]],
    ["Send the weekly progress report to the hospital", "tomas", "T", "medium", 1, ["Client request"]],
    ["Collect batch 15 from the hospital", "ravi", "T", "high", 6, ["Scanning"]],
    ["Scan batch 15", null, "T", "high", 9, ["Scanning"]],
    ["Invoice batches 12 and 13", "aisha", "D", "medium", -8, ["Billing"]],
    ["Re-scan 40 faded pages from batch 13", "chen", "T", "medium", -3, ["Quality check"]],
    ["Order replacement toner cartridges", "ravi", "C", "low", -15, ["Quick win"]],
    ["Plan the final handover meeting", "tomas", "T", "medium", 9, []],
  ],
  RET: [
    ["List every record class we store", "kavya", "D", "medium", -18, []],
    ["Compare retention periods with legal guidance", "kavya", "P", "high", 4, ["Compliance"]],
    ["Draft the destruction certificate template", "nadia", "R", "medium", 2, []],
    ["Contact clients with records past retention", "nadia", "T", "medium", 14, ["Waiting on client"]],
    ["Update the retention policy document", "kavya", "T", "high", 21, ["Compliance"]],
    ["Get sign-off from the managing director", "priya", "T", "high", 35, []],
    ["Book the secure shredding contractor", "nadia", "T", "low", 30, ["Billing"]],
    ["Check legal holds before any destruction", "fatima", "T", "urgent", 12, ["Compliance"]],
    ["Tag boxes due for review in the warehouse", null, "T", "low", 25, ["Quick win"]],
  ],
  ISO: [
    ["Close last year's minor findings", "fatima", "D", "high", -14, ["Compliance"]],
    ["Update the statement of applicability", "fatima", "R", "high", 3, ["Compliance"]],
    ["Run the internal access review", "daniel", "P", "high", 5, ["Compliance"]],
    ["Collect visitor log samples", "nadia", "T", "medium", 7, []],
    ["Test the backup restore and record the result", "luis", "T", "high", 9, ["Compliance"]],
    ["Refresh security awareness training", "ben", "D", "medium", -6, []],
    ["Book the auditor's site visit", "daniel", "D", "medium", -20, ["Quick win"]],
    ["Prepare the evidence folder", "fatima", "P", "high", 12, ["Compliance"]],
    ["Fix the broken badge reader at door 3", "ravi", "T", "urgent", -2, ["Blocked"]],
    ["Review supplier security questionnaires", "fatima", "T", "medium", 14, []],
  ],
  MOVE: [
    ["Survey the new warehouse", "daniel", "D", "high", -88, []],
    ["Book the removal company", "daniel", "D", "high", -80, ["Billing"]],
    ["Barcode every archive box", "nadia", "D", "high", -60, ["Quick win"]],
    ["Install shelving and climate sensors", "ravi", "D", "high", -45, []],
    ["Move boxes, wave 1 (aisles A–F)", "nadia", "D", "urgent", -30, []],
    ["Move boxes, wave 2 (aisles G–M)", "kavya", "D", "urgent", -20, []],
    ["Reconcile box counts after the move", "kavya", "D", "high", -10, ["Quality check"]],
    ["Hand back the old warehouse keys", "daniel", "D", "low", -6, []],
  ],
  NEWS: [
    ["Choose a newsletter tool", "meera", "D", "low", -10, []],
    ["Write the first issue's outline", "aisha", "T", "low", 40, []],
    ["Collect client success stories", "sofia", "T", "low", 55, ["Waiting on client"]],
  ],
};

// Descriptions for the tasks most likely to be opened in a demo.
const DESCRIPTIONS = {
  "SCAN/Scan batch 14 (12,800 pages)": "Batch 14 is outpatient records from 2009–2012: 40 boxes, about 12,800 pages. Thin carbon copies need the slower feed setting.",
  "SCAN/Quality-check batch 13": "Sample 2% of pages for image clarity and index accuracy, following the client's quality plan. Anything unreadable goes to a re-scan task.",
  "SCAN/Replace the worn rollers on scanner 2": "Scanner 2 jams on thin paper. The supplier's engineer replaces the feed rollers; test with a 200-page batch afterwards.",
  "SCAN/Agree the index fields for X-ray envelopes": "The hospital wants X-ray envelopes indexed separately. Agree the fields (patient ID, date, body part) before batch 15.",
  "ONB/Draft the client welcome pack": "A short pack every new client receives on day one: who we are, what happens in week one, how to upload documents and who to call.",
  "ONB/Design the document upload page": "Clients drag and drop files, see progress, and get a receipt. Must work on phones and meet accessibility guidelines.",
  "ONB/Review data-protection wording with compliance": "Check the portal's consent and privacy text against our data-protection policy before pilot clients see it.",
  "ISO/Update the statement of applicability": "Review all 93 controls, record exclusions with reasons, and link each control to its evidence for the auditor.",
  "ISO/Run the internal access review": "Every manager confirms who in their team has access to client systems. Remove leavers and record the result as audit evidence.",
  "RET/Compare retention periods with legal guidance": "For each record class, compare our retention period with current legal guidance and note any changes needed.",
  "RET/Check legal holds before any destruction": "No records may be destroyed while a legal hold applies. Confirm with each affected client in writing.",
};

// Checklists: [project key, task title, items, how many are ticked]
const CHECKLISTS = [
  ["ONB", "Draft the client welcome pack", ["Company introduction", "What to expect in week one", "Contact list", "How to upload documents", "Proofread"], 4],
  ["ONB", "Design the document upload page", ["Wireframe", "Accessibility check", "File type and size rules", "Review with Meera"], 2],
  ["SCAN", "Scan batch 14 (12,800 pages)", ["Unpack and log boxes", "Remove staples and repair tears", "Scan boxes 1–20", "Scan boxes 21–40", "Upload to the indexing queue"], 2],
  ["SCAN", "Quality-check batch 13", ["Sample 2% of pages", "Check image clarity", "Check index accuracy", "Sign off the batch"], 3],
  ["SCAN", "Replace the worn rollers on scanner 2", ["Order parts", "Book engineer", "Test scan after repair"], 1],
  ["RET", "Compare retention periods with legal guidance", ["Health records", "Financial records", "HR records", "Contracts", "Correspondence"], 2],
  ["ISO", "Update the statement of applicability", ["Review all 93 controls", "Mark exclusions with reasons", "Link evidence", "Approval"], 3],
  ["ISO", "Prepare the evidence folder", ["Policies", "Risk register", "Access review", "Training records", "Incident log", "Supplier reviews"], 2],
  ["ISO", "Run the internal access review", ["Export user lists", "Managers confirm access", "Remove leavers", "Record the result"], 1],
  ["MOVE", "Reconcile box counts after the move", ["Count aisles A–F", "Count aisles G–M", "Investigate differences", "Report to Daniel"], 4],
];

// Comments: [project key, task title, author, text]. @name becomes a mention.
const COMMENTS = [
  ["SCAN", "Scan batch 14 (12,800 pages)", "chen", "Scanner 2 keeps jamming on the thin carbon copies, so I'm down to one machine. @tomas we may slip by a day or two."],
  ["SCAN", "Scan batch 14 (12,800 pages)", "tomas", "Thanks for the warning. @daniel can we prioritise the roller replacement? I'll let the hospital know."],
  ["SCAN", "Scan batch 14 (12,800 pages)", "daniel", "Engineer booked for tomorrow morning. Parts arrived today."],
  ["SCAN", "Replace the worn rollers on scanner 2", "ravi", "Parts are here. Engineer comes tomorrow at 9."],
  ["SCAN", "Quality-check batch 13", "chen", "Sampled 330 pages. 40 are too faded to read and need a re-scan. Everything else passes."],
  ["SCAN", "Quality-check batch 13", "tomas", "Good catch. I'll ask Luis to hold the index for those 40 pages until the re-scan is done."],
  ["SCAN", "Agree the index fields for X-ray envelopes", "tomas", "Still waiting for the hospital's records manager to confirm. Chasing again today."],
  ["SCAN", "Invoice batches 12 and 13", "aisha", "Invoices sent. The hospital's finance team confirmed receipt."],
  ["ONB", "Draft the client welcome pack", "aisha", "First draft attached. @meera could you review the week-one section?"],
  ["ONB", "Draft the client welcome pack", "meera", "Looks great. Let's add a short FAQ at the end and then it's ready."],
  ["ONB", "Review data-protection wording with compliance", "fatima", "Two small changes needed in the consent paragraph. Otherwise approved."],
  ["ONB", "Collect feedback from three pilot clients", "ben", "Two of the three pilots have agreed to a call next week."],
  ["ONB", "Fix the pilot client's duplicate account", "ben", "Merged the two accounts and confirmed with the client. Closing this."],
  ["ONB", "Set up billing codes for onboarding fees", "meera", "@daniel do we bill onboarding as a one-off or spread it over the first quarter?"],
  ["ISO", "Update the statement of applicability", "fatima", "All controls reviewed. @daniel I need your approval before Friday."],
  ["ISO", "Run the internal access review", "daniel", "Managers have until Wednesday to confirm their team's access."],
  ["ISO", "Fix the broken badge reader at door 3", "ravi", "Supplier says the replacement reader ships on Monday."],
  ["ISO", "Test the backup restore and record the result", "luis", "I'll run this on the test server so production isn't affected."],
  ["RET", "Compare retention periods with legal guidance", "kavya", "Health and financial records done. HR records next."],
  ["RET", "Draft the destruction certificate template", "nadia", "Template drafted. @daniel can you check it matches the new policy wording?"],
  ["RET", "Check legal holds before any destruction", "fatima", "Nothing gets destroyed until this is signed off. Two clients have active holds."],
  ["MOVE", "Reconcile box counts after the move", "kavya", "All 4,212 boxes accounted for. Report sent to Daniel."],
  ["MOVE", "Reconcile box counts after the move", "daniel", "Brilliant work, everyone. Zero lost boxes."],
  ["NEWS", "Choose a newsletter tool", "meera", "Paused until the portal launches. We'll pick this up next quarter."],
];

// Live updates done "today", as the person, so the activity feed has a story.
// [project key, task title, person, change]
const TODAY = [
  ["ONB", "Draft the client welcome pack", "aisha", { status: "in_review" }],
  ["SCAN", "Quality-check batch 13", "chen", { status: "in_review" }],
  ["SCAN", "Scan batch 14 (12,800 pages)", "daniel", { priority: "urgent" }],
  ["ISO", "Update the statement of applicability", "fatima", { status: "in_review" }],
  ["RET", "Compare retention periods with legal guidance", "kavya", { status: "in_progress" }],
  ["ONB", "Design the document upload page", "sofia", { status: "in_progress" }],
  // Approved by an admin (since 0013 nobody completes their own task).
  ["RET", "Draft the destruction certificate template", "daniel", { status: "done" }],
];

// Attachments: [project key, task title, uploader, file name, type, content]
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
const ATTACHMENTS = [
  ["ONB", "Draft the client welcome pack", "aisha", "welcome-pack-draft.txt", "text/plain",
    "Welcome to Larkspur Document Services (demo)\n\n1. Who we are\n2. Your first week\n3. Uploading documents\n4. Who to contact\n"],
  ["SCAN", "Quality-check batch 13", "chen", "batch-13-qc-sample.csv", "text/csv",
    "box,pages_sampled,faded,misindexed,result\n1,22,3,0,rescan\n2,25,0,0,pass\n3,24,5,1,rescan\n4,26,0,0,pass\n"],
  ["ISO", "Update the statement of applicability", "fatima", "statement-of-applicability-v3.pdf", "application/pdf", PDF],
];

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const emailOf = (key) => `demo-${key}${SUFFIX ? `-${SUFFIX}` : ""}@${DOMAIN}`;

/** Run as a signed-in user: RLS, column grants and triggers apply, and
 *  auth.uid() names them in the activity history and notifications. */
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

/** Everything outside the demo, to prove the seed and clean-up don't touch it. */
async function nonDemoCounts() {
  const [c] = await sql`
    select
      (select count(*)::int from auth.users where email is null or email !~ ${EMAIL_RE}) users,
      (select count(*)::int from public.workspaces where slug <> ${SLUG}) workspaces,
      (select count(*)::int from public.workspace_members m join public.workspaces w on w.id = m.workspace_id where w.slug <> ${SLUG}) members,
      (select count(*)::int from public.projects p join public.workspaces w on w.id = p.workspace_id where w.slug <> ${SLUG}) projects,
      (select count(*)::int from public.tasks t join public.projects p on p.id = t.project_id join public.workspaces w on w.id = p.workspace_id where w.slug <> ${SLUG}) tasks,
      (select count(*)::int from public.task_comments c join public.tasks t on t.id = c.task_id join public.projects p on p.id = t.project_id join public.workspaces w on w.id = p.workspace_id where w.slug <> ${SLUG}) comments,
      (select count(*)::int from public.activity_log a join public.workspaces w on w.id = a.workspace_id where w.slug <> ${SLUG}) activity,
      (select count(*)::int from public.notifications n join public.workspaces w on w.id = n.workspace_id where w.slug <> ${SLUG}) notifications,
      (select count(*)::int from public.labels l join public.workspaces w on w.id = l.workspace_id where w.slug <> ${SLUG}) labels,
      (select count(*)::int from public.task_attachments a join public.workspaces w on w.id = a.workspace_id where w.slug <> ${SLUG}) attachments,
      (select count(*)::int from storage.objects o where o.bucket_id = ${BUCKET}
         and not exists (select 1 from public.workspaces w where w.slug = ${SLUG} and o.name like w.id::text || '/%')) files,
      (select count(*)::int from public.platform_admins pa join auth.users u on u.id = pa.user_id where u.email !~ ${EMAIL_RE}) super_admins`;
  return c;
}

async function demoCounts() {
  const [c] = await sql`
    select
      (select count(*)::int from auth.users where email ~ ${EMAIL_RE}) users,
      (select count(*)::int from public.workspaces where slug = ${SLUG}) workspaces,
      (select count(*)::int from public.projects p join public.workspaces w on w.id = p.workspace_id where w.slug = ${SLUG}) projects,
      (select count(*)::int from public.tasks t join public.projects p on p.id = t.project_id join public.workspaces w on w.id = p.workspace_id where w.slug = ${SLUG}) tasks,
      (select count(*)::int from public.task_checklist_items c join public.workspaces w on w.id = c.workspace_id where w.slug = ${SLUG}) checklist_items,
      (select count(*)::int from public.task_labels x join public.workspaces w on w.id = x.workspace_id where w.slug = ${SLUG}) task_labels,
      (select count(*)::int from public.task_comments c join public.tasks t on t.id = c.task_id join public.projects p on p.id = t.project_id join public.workspaces w on w.id = p.workspace_id where w.slug = ${SLUG}) comments,
      (select count(*)::int from public.task_attachments a join public.workspaces w on w.id = a.workspace_id where w.slug = ${SLUG} and a.uploaded_at is not null) attachments,
      (select count(*)::int from public.activity_log a join public.workspaces w on w.id = a.workspace_id where w.slug = ${SLUG}) activity,
      (select count(*)::int from public.notifications n join public.workspaces w on w.id = n.workspace_id where w.slug = ${SLUG}) notifications,
      (select count(*)::int from storage.objects o join public.workspaces w on o.name like w.id::text || '/%' where o.bucket_id = ${BUCKET} and w.slug = ${SLUG}) files`;
  return c;
}

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/** A Supabase client signed in as a demo user (for Storage only). */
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
// Clean-up
// ---------------------------------------------------------------------------

async function cleanup() {
  const before = await nonDemoCounts();
  const files = await sql`
    select o.name from storage.objects o join public.workspaces w on o.name like w.id::text || '/%'
    where o.bucket_id = ${BUCKET} and w.slug = ${SLUG}`;
  if (files.length) {
    // Storage deletes files only through its API; the workspace owner may.
    let saved = null;
    try {
      saved = JSON.parse(readFileSync(OUT, "utf8"));
    } catch {
      // no saved password
    }
    if (!saved) throw new Error(`${files.length} demo file(s) in Storage but ${OUT} is missing, so they can't be removed. Nothing deleted.`);
    const client = await storageClient(emailOf("priya"), saved.password);
    const { data, error } = await client.storage.from(BUCKET).remove(files.map((f) => f.name));
    await client.auth.signOut({ scope: "local" });
    if (error || (data?.length ?? 0) < files.length) throw new Error(`Couldn't remove the demo files: ${error?.message ?? "some remained"}. Nothing else deleted.`);
  }
  const ws = await sql`delete from public.workspaces where slug = ${SLUG} returning slug`;
  const us = await sql`delete from auth.users where email ~ ${EMAIL_RE} returning id`;
  const after = await nonDemoCounts();
  if (!same(before, after)) throw new Error(`Non-demo data changed during clean-up: ${JSON.stringify({ before, after })}`);
  const left = await demoCounts();
  console.log(`removed ${ws.length} demo workspace, ${us.length} demo user(s), ${files.length} file(s); demo rows left: ${JSON.stringify(left)}`);
  console.log(`non-demo data unchanged: ${JSON.stringify(after)}`);
}

// ---------------------------------------------------------------------------
// Seed
// ---------------------------------------------------------------------------

async function seed({ superadmin }) {
  const existing = await demoCounts();
  if (existing.users || existing.workspaces) throw new Error("The demo workspace already exists. Use --reset to recreate it, or --cleanup to remove it.");
  const before = await nonDemoCounts();
  const t0 = Date.now();
  const password = randomBytes(12).toString("base64url");
  const [ext] = await sql`select n.nspname as s from pg_proc p join pg_namespace n on n.oid = p.pronamespace where p.proname = 'crypt' limit 1`;
  const U = {};

  // 1. Accounts (already confirmed), workspace, departments, memberships.
  //    Written directly: these are what invitations and onboarding create.
  const accounts = [...PEOPLE.map(([key, name]) => [key, name]), NEWCOMER, ...(superadmin ? [["support", "Sam Support"]] : [])];
  await sql.begin(async (tx) => {
    for (const [key, name] of accounts) {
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
    if (superadmin) await tx`insert into public.platform_admins (user_id, granted_by, note) values (${U.support}, 'seed-demo.mjs', 'demo Super Admin')`;
    const [ws] = await tx`insert into public.workspaces (name, slug) values (${WORKSPACE_NAME}, ${SLUG}) returning id`;
    U.workspace = ws.id;
    const depts = U.departments = {};
    for (const d of DEPARTMENTS) {
      const [row] = await tx`insert into public.departments (workspace_id, name) values (${ws.id}, ${d}) returning id`;
      depts[d] = row.id;
    }
    for (const [key, , role, dept, title] of PEOPLE) {
      await tx`insert into public.workspace_members (workspace_id, user_id, role, department_id, job_title)
        values (${ws.id}, ${U[key]}, ${role}::public.member_role, ${depts[dept]}, ${title})`;
    }
  });
  const wsId = U.workspace;

  // 2. Labels, by a manager.
  const L = {};
  await as(U.daniel, async (tx) => {
    for (const [name, color] of LABELS) {
      const [row] = await tx`insert into public.labels (workspace_id, name, color) values (${wsId}, ${name}, ${color}) returning id`;
      L[name] = row.id;
    }
  });

  // 3. Projects, by their creators.
  const P = {};
  for (const [key, name, description, status, owner, creator, start, due] of PROJECTS) {
    const [row] = await as(U[creator], (tx) => tx`
      insert into public.projects (workspace_id, key, name, description, status, owner_id, start_date, due_date, department_id)
      values (${wsId}, ${key}, ${name}, ${description}, ${status}::public.project_status, ${U[owner]}, ${day(start)}, ${day(due)},
              ${U.departments[PROJECT_DEPARTMENT[key]] ?? null})
      returning id`);
    P[key] = { id: row.id, creator, start };
  }

  // 4. Tasks, by their reporters (grouped per reporter and project), with labels.
  //    Tasks that move "today" (step 8) start one step behind, so their
  //    history shows a single forward move.
  const T = {};
  const BACK = { done: "in_review", in_review: "in_progress", in_progress: "todo" };
  // Never created Done or Cancelled (0015): approved / cancelled in step 7b.
  const CREATE_AS = { D: "in_review", C: "todo" };
  const startStatus = new Map(TODAY.filter(([, , , c]) => c.status).map(([p, t, , c]) => [`${p}/${t}`, BACK[c.status]]));
  for (const [pkey, list] of Object.entries(TASKS)) {
    const byReporter = new Map();
    for (const t of list) {
      const reporter = t[6] ?? P[pkey].creator;
      if (!byReporter.has(reporter)) byReporter.set(reporter, []);
      byReporter.get(reporter).push(t);
    }
    for (const [reporter, group] of byReporter) {
      await as(U[reporter], async (tx) => {
        for (const [title, assignee, st, priority, due, labels] of group) {
          const [row] = await tx`
            insert into public.tasks (project_id, title, description, status, priority, assignee_id, reporter_id, due_date)
            values (${P[pkey].id}, ${title}, ${DESCRIPTIONS[`${pkey}/${title}`] ?? null},${startStatus.get(`${pkey}/${title}`) ?? CREATE_AS[st] ?? S[st]}::public.task_status, ${priority}::public.task_priority,
                    ${assignee ? U[assignee] : null}, ${U[reporter]}, ${due === null ? null : day(due)})
            returning id`;
          T[`${pkey}/${title}`] = row.id;
          for (const l of labels) await tx`insert into public.task_labels (task_id, label_id) values (${row.id}, ${L[l]})`;
        }
      });
    }
  }
  const task = (pkey, title) => {
    const id = T[`${pkey}/${title}`];
    if (!id) throw new Error(`Unknown task in the seed content: ${pkey} / ${title}`);
    return id;
  };
  const assigneeOf = (pkey, title) => TASKS[pkey].find((t) => t[0] === title)[1];
  for (const key of Object.keys(DESCRIPTIONS)) task(...key.split(/\/(.*)/s, 2)); // catches typos in the content

  // 5. Checklists: written by an admin, ticked off by the assignee (0013).
  for (const [pkey, title, items, ticked] of CHECKLISTS) {
    const who = assigneeOf(pkey, title);
    const ids = await as(U.daniel, async (tx) => {
      const out = [];
      for (const body of items) {
        const [row] = await tx`insert into public.task_checklist_items (task_id, body) values (${task(pkey, title)}, ${body}) returning id`;
        out.push(row.id);
      }
      return out;
    });
    await as(U[who], async (tx) => {
      for (const id of ids.slice(0, ticked)) await tx`update public.task_checklist_items set is_done = true where id = ${id}`;
    });
  }

  // 6. Comments, by their authors; @name becomes a mention (and a notification).
  for (const [pkey, title, author, text] of COMMENTS) {
    const body = text.replace(/@([a-z]+)/g, (m, k) => (U[k] ? `<@${U[k]}>` : m));
    await as(U[author], (tx) => tx`insert into public.task_comments (task_id, author_id, body) values (${task(pkey, title)}, ${U[author]}, ${body})`);
  }

  // 7. Attachments, the app's way: a pending row, the upload, then finish.
  for (const [pkey, title, who, fileName, contentType, content] of ATTACHMENTS) {
    const bytes = Buffer.from(content, "utf8");
    const [row] = await as(U[who], (tx) => tx`
      insert into public.task_attachments (task_id, file_name, content_type, size_bytes, uploaded_by)
      values (${task(pkey, title)}, ${fileName}, ${contentType}, ${bytes.length}, ${U[who]})
      returning id, object_path`);
    const client = await storageClient(emailOf(who), password);
    const { error } = await client.storage.from(BUCKET).upload(row.object_path, bytes, { contentType, upsert: false });
    await client.auth.signOut({ scope: "local" });
    if (error) throw new Error(`Upload failed for ${fileName}: ${error.message}`);
    const [fin] = await as(U[who], (tx) => tx`select private.finish_attachment(${row.id}::uuid) as ok`);
    if (!fin.ok) throw new Error(`Couldn't finish the upload of ${fileName}`);
  }

  // 7b. Finished work goes through review (0015): an admin approves it, never
  //     their own task (the owner approves the admin's). Cancelled tasks are
  //     cancelled by the admin.
  const movesToday = new Set(TODAY.filter(([, , , c]) => c.status).map(([p, t]) => `${p}/${t}`));
  for (const [pkey, list] of Object.entries(TASKS)) {
    for (const [title, assignee, st] of list) {
      if (movesToday.has(`${pkey}/${title}`)) continue;
      if (st === "D") {
        const reviewer = assignee === "daniel" ? "priya" : "daniel";
        await as(U[reviewer], (tx) => tx`insert into public.task_reviews (task_id, decision) values (${task(pkey, title)}, 'approved')`);
      } else if (st === "C") {
        await as(U.daniel, (tx) => tx`update public.tasks set status = 'cancelled' where id = ${task(pkey, title)}`);
      }
    }
  }

  // 8. Today's updates, as the person.
  for (const [pkey, title, who, change] of TODAY) {
    const id = task(pkey, title);
    await as(U[who], async (tx) => {
      if (change.status === "done") {
        // Completed the only way the app allows: an approval (0015).
        await tx`insert into public.task_reviews (task_id, decision, note) values (${id}, 'approved', ${change.note ?? null})`;
      } else if (change.status) {
        await tx`update public.tasks set status = ${change.status}::public.task_status, completed_at = null where id = ${id}`;
      }
      if (change.priority) await tx`update public.tasks set priority = ${change.priority}::public.task_priority where id = ${id}`;
    });
  }

  // 9. Completion dates for finished tasks, spread over past weeks so the
  //    reports have a history (written directly, as postgres; tasks' own
  //    completed_at isn't trigger-controlled). Creation dates and the
  //    activity history keep today's date: the database fixes created_at on
  //    every update (private.set_timestamps) and the history is append-only,
  //    and neither protection is bypassed here.
  await sql.begin(async (tx) => {
    for (const [pkey, list] of Object.entries(TASKS)) {
      const start = P[pkey].start;
      for (const [i, [title, , st, , due]] of list.entries()) {
        if (st !== "D") continue;
        // On or a little before the due date, after the project started, never
        // in the future. Recent ones exactly on the due date, so this week has
        // completions.
        const target = due === null ? -1 : due >= -7 ? due : due - (i % 3);
        const finished = Math.min(-1, Math.max(start + 1, target));
        await tx`update public.tasks set completed_at = now() + make_interval(days => ${finished}::int, hours => ${-(i % 7)}::int) where id = ${task(pkey, title)}`;
      }
    }
  });

  // 10. Notifications: mark assignment notices read (as the recipient), except
  //     the two most urgent open tasks', so each person's bell shows a few
  //     meaningful items. Approvals from past weeks (step 7b) are read too;
  //     today's stay unread.
  const todayIds = [...movesToday].map((k) => T[k]);
  for (const [key] of PEOPLE) {
    await as(U[key], (tx) => tx`
      update public.notifications set read_at = now()
      where recipient_id = ${U[key]} and read_at is null and type::text = 'task_approved'
        and not (task_id = any(${todayIds}::uuid[]))`);
    await as(U[key], (tx) => tx`
      update public.notifications set read_at = now()
      where recipient_id = ${U[key]} and read_at is null and type = 'task_assigned'
        and id not in (
          select n.id from public.notifications n join public.tasks t on t.id = n.task_id
          where n.recipient_id = ${U[key]} and n.type = 'task_assigned' and t.status in ('todo', 'in_progress', 'in_review')
          order by t.due_date nulls last, n.id limit 2)`);
  }

  await sql`analyze`;
  const after = await nonDemoCounts();
  if (!same(before, after)) throw new Error(`Non-demo data changed during the seed: ${JSON.stringify({ before, after })}`);

  mkdirSync("node_modules/.cache", { recursive: true });
  writeFileSync(
    OUT,
    JSON.stringify(
      {
        note: "Demo accounts for the development project only. All use the same password. Created by scripts/db/seed-demo.mjs.",
        password,
        workspace: { name: WORKSPACE_NAME, slug: SLUG },
        accounts: [
          ...PEOPLE.map(([key, name, role, dept, title]) => ({ email: emailOf(key), name, role: role === "member" ? "employee" : role, department: dept, title })),
          { email: emailOf(NEWCOMER[0]), name: NEWCOMER[1], role: "no workspace yet: invite them during the demo" },
          ...(superadmin ? [{ email: emailOf("support"), name: "Sam Support", role: "super admin (no workspace)" }] : []),
        ],
      },
      null,
      2,
    ),
  );
  console.log(`seeded ${SLUG} in ${((Date.now() - t0) / 1000).toFixed(1)}s: ${JSON.stringify(await demoCounts())}`);
  console.log(`non-demo data unchanged: ${JSON.stringify(after)}`);
  console.log(`accounts and password: ${OUT} (git-ignored)`);
}

try {
  const args = process.argv.slice(2);
  if (args.includes("--check")) {
    console.log("demo:", JSON.stringify(await demoCounts()));
    console.log("non-demo:", JSON.stringify(await nonDemoCounts()));
  } else if (args.includes("--cleanup")) {
    await cleanup();
  } else {
    if (args.includes("--reset")) await cleanup();
    await seed({ superadmin: args.includes("--superadmin") });
  }
} finally {
  await sql.end();
}
