import { randomBytes, randomUUID } from "node:crypto";

import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { db } from "@/db";
import { withRls } from "@/db/rls";
import { projects, taskAttachments, tasks, workspaceMembers, workspaces } from "@/db/schema";
import type { SessionUser } from "@/lib/auth/dal";
import type { Actor } from "@/lib/auth/permissions";
import { getSupabaseEnv } from "@/lib/supabase/env";

import {
  deleteAttachment,
  downloadUrl,
  finishUpload,
  listAttachments,
  removeAllWorkspaceFiles,
  signUpload,
  startUpload,
  sweepWorkspaceFiles,
} from "./attachments";
import { BUCKET } from "./rules";

// End-to-end against the REAL Supabase Storage API, with real signed-in test
// users (their own sessions), so the storage policies from migration 0008 are
// what decide. Every file and row is removed afterwards.

type Who = "owner" | "emp" | "emp2" | "outsider";
const ROLES: Record<Who, Actor["role"]> = { owner: "owner", emp: "member", emp2: "member", outsider: "owner" };
const ids = { owner: randomUUID(), emp: randomUUID(), emp2: randomUUID(), outsider: randomUUID() } as Record<Who, string>;
const password = randomBytes(18).toString("base64url");
const email = (w: Who) => `att-${w}-${ids[w].slice(0, 8)}@itest.workpilot.test`;
const clients = {} as Record<Who, SupabaseClient>;
let ws = "";
let wsOther = "";
let taskId = "";

const session = (w: Who): SessionUser => ({ id: ids[w], email: email(w), claims: { sub: ids[w], role: "authenticated" } });
const actor = (w: Who): Actor => ({ userId: ids[w], role: ROLES[w] });
const pdf = (text: string) => new Blob([`%PDF-1.4\n${text}\n%%EOF`], { type: "application/pdf" });

/** The full browser flow: pending row, signed URL, upload, finish. */
async function upload(w: Who, name: string, body: Blob, contentType = "application/pdf") {
  const started = await withRls(session(w), (tx) => startUpload(tx, actor(w), ws, taskId, { name, size: body.size }));
  const token = await signUpload(clients[w], started.path);
  const { error } = await clients[w].storage.from(BUCKET).uploadToSignedUrl(started.path, token, new Blob([body], { type: contentType }), { contentType });
  if (error) throw new Error(`upload failed: ${error.message}`);
  const ok = await withRls(session(w), (tx) => finishUpload(tx, started.id));
  return { ...started, ok };
}

beforeAll(async () => {
  const [ext] = await db.execute<{ s: string }>(sql`select n.nspname as s from pg_proc p join pg_namespace n on n.oid = p.pronamespace where p.proname = 'crypt' limit 1`);
  const crypt = sql.raw(`"${ext.s}".crypt`);
  const salt = sql.raw(`"${ext.s}".gen_salt('bf')`);
  for (const w of Object.keys(ids) as Who[]) {
    await db.execute(sql`
      insert into auth.users (instance_id, id, aud, role, email, encrypted_password, email_confirmed_at, raw_app_meta_data, raw_user_meta_data, created_at, updated_at, confirmation_token, recovery_token, email_change_token_new, email_change)
      values ('00000000-0000-0000-0000-000000000000', ${ids[w]}, 'authenticated', 'authenticated', ${email(w)}, ${crypt}(${password}, ${salt}), now(),
              '{"provider":"email","providers":["email"]}', ${JSON.stringify({ name: `Att ${w}` })}::jsonb, now(), now(), '', '', '', '')`);
    await db.execute(sql`insert into auth.identities (provider_id, user_id, identity_data, provider, created_at, updated_at)
      values (${ids[w]}, ${ids[w]}, ${JSON.stringify({ sub: ids[w], email: email(w), email_verified: true })}::jsonb, 'email', now(), now())`);
  }
  const suffix = ids.owner.slice(0, 8);
  [{ id: ws }] = await db.insert(workspaces).values({ name: "Att itest", slug: `att-itest-${suffix}` }).returning({ id: workspaces.id });
  [{ id: wsOther }] = await db.insert(workspaces).values({ name: "Att other", slug: `att-itest-o-${suffix}` }).returning({ id: workspaces.id });
  await db.insert(workspaceMembers).values([
    { workspaceId: ws, userId: ids.owner, role: "owner" },
    { workspaceId: ws, userId: ids.emp, role: "member" },
    { workspaceId: ws, userId: ids.emp2, role: "member" },
    { workspaceId: wsOther, userId: ids.outsider, role: "owner" },
  ]);
  const [p] = await db.insert(projects).values({ workspaceId: ws, key: "AT", name: "Attachments" }).returning({ id: projects.id });
  // Assigned to emp: since 0013 only owners, admins and the task's assignee add files.
  [{ id: taskId }] = await db.insert(tasks).values({ projectId: p.id, title: "With files", reporterId: ids.owner, assigneeId: ids.emp }).returning({ id: tasks.id });

  const { url, publishableKey } = getSupabaseEnv();
  for (const w of Object.keys(ids) as Who[]) {
    clients[w] = createClient(url, publishableKey, { auth: { persistSession: false, autoRefreshToken: false } });
    const { error } = await clients[w].auth.signInWithPassword({ email: email(w), password });
    if (error) throw new Error(`sign-in failed for ${w}: ${error.message}`);
  }
});

afterAll(async () => {
  // Files first (Storage API, as the owner), then rows and users.
  if (ws && clients.owner) await removeAllWorkspaceFiles(clients.owner, ws).catch(() => {});
  for (const c of Object.values(clients)) await c.auth.signOut({ scope: "local" }).catch(() => {});
  if (ws) await db.delete(workspaces).where(eq(workspaces.id, ws));
  if (wsOther) await db.delete(workspaces).where(eq(workspaces.id, wsOther));
  await db.execute(sql`delete from auth.users where id in (${ids.owner}, ${ids.emp}, ${ids.emp2}, ${ids.outsider})`);
  const [{ n }] = await db.execute<{ n: number }>(sql`select count(*)::int n from storage.objects where bucket_id = ${BUCKET} and name like ${`${ws}/%`}`);
  if (n !== 0) console.warn(`attachment test left ${n} objects in Storage`);
});

describe("upload, list, download (real Storage)", () => {
  let first: Awaited<ReturnType<typeof upload>>;

  it("the assignee uploads a file and it appears on the task", async () => {
    first = await upload("emp", "Spec v2.pdf", pdf("hello"));
    expect(first.ok).toBe(true);
    // A colleague doesn't see another person's task files (phase 3).
    expect(await withRls(session("emp2"), (tx) => listAttachments(tx, ws, taskId))).toEqual([]);
    const list = await withRls(session("owner"), (tx) => listAttachments(tx, ws, taskId));
    expect(list.map((a) => a.fileName)).toEqual(["Spec v2.pdf"]);
    expect(list[0].sizeBytes).toBe(pdf("hello").size); // Storage's real size
  });

  it("a colleague can't download it, not even from Storage directly (phase 3)", async () => {
    expect(await withRls(session("emp2"), (tx) => downloadUrl(tx, clients.emp2, ws, first.id))).toBeNull();
    const { data } = await clients.emp2.storage.from(BUCKET).createSignedUrl(first.path, 60);
    expect(data?.signedUrl ?? null).toBeNull();
  });

  it("an owner can download it, under the original name", async () => {
    const url = await withRls(session("owner"), (tx) => downloadUrl(tx, clients.owner, ws, first.id));
    expect(url).toBeTruthy();
    expect(new URL(url!).searchParams.get("download")).toBe("Spec v2.pdf");
    const res = await fetch(url!);
    expect(res.status).toBe(200);
    expect(await res.text()).toContain("hello");
  });

  it("an outsider gets nothing, even with the attachment id", async () => {
    expect(await withRls(session("outsider"), (tx) => downloadUrl(tx, clients.outsider, wsOther, first.id))).toBeNull();
    // and Storage itself refuses to sign for them
    const { data } = await clients.outsider.storage.from(BUCKET).createSignedUrl(first.path, 60);
    expect(data?.signedUrl ?? null).toBeNull();
  });

  it("Storage won't sign an upload for a path without your own pending row", async () => {
    await expect(signUpload(clients.emp2, first.path)).rejects.toThrow(); // finished, and not theirs
    await expect(signUpload(clients.emp, `${ws}/${taskId}/${randomUUID()}`)).rejects.toThrow(); // no row
    const { error } = await clients.emp.storage.from(BUCKET).upload(`${ws}/${taskId}/${randomUUID()}`, pdf("x"), { contentType: "application/pdf" });
    expect(error).toBeTruthy(); // direct upload with their session is refused too
  });

  it("files can't be overwritten", async () => {
    const { error } = await clients.emp.storage.from(BUCKET).update(first.path, pdf("replaced"), { contentType: "application/pdf" });
    expect(error).toBeTruthy();
    const url = await withRls(session("emp"), (tx) => downloadUrl(tx, clients.emp, ws, first.id));
    expect(await (await fetch(url!)).text()).toContain("hello");
  });

  it("a type the bucket doesn't allow is refused by Storage", async () => {
    const started = await withRls(session("emp"), (tx) => startUpload(tx, actor("emp"), ws, taskId, { name: "notes.txt", size: 5 }));
    const token = await signUpload(clients.emp, started.path);
    const { error } = await clients.emp.storage
      .from(BUCKET)
      .uploadToSignedUrl(started.path, token, new Blob(["<script>"], { type: "text/html" }), { contentType: "text/html" });
    expect(error).toBeTruthy();
    expect(await withRls(session("emp"), (tx) => finishUpload(tx, started.id))).toBe(false);
  });

  it("a mismatched type is refused at finish, and the file never shows", async () => {
    const started = await withRls(session("emp"), (tx) => startUpload(tx, actor("emp"), ws, taskId, { name: "photo.png", size: 9 }));
    const token = await signUpload(clients.emp, started.path);
    await clients.emp.storage.from(BUCKET).uploadToSignedUrl(started.path, token, pdf("not png"), { contentType: "application/pdf" });
    expect(await withRls(session("emp"), (tx) => finishUpload(tx, started.id))).toBe(false);
    const names = (await withRls(session("emp"), (tx) => listAttachments(tx, ws, taskId))).map((a) => a.fileName);
    expect(names).not.toContain("photo.png");
  });

  it("disallowed names and types are rejected before anything is created", async () => {
    await expect(withRls(session("emp"), (tx) => startUpload(tx, actor("emp"), ws, taskId, { name: "logo.svg", size: 10 }))).rejects.toThrow(/allowed type/);
    await expect(withRls(session("emp"), (tx) => startUpload(tx, actor("emp"), ws, taskId, { name: "big.pdf", size: 11 * 1024 * 1024 }))).rejects.toThrow(/10 MB/);
    await expect(withRls(session("outsider"), (tx) => startUpload(tx, actor("outsider"), wsOther, taskId, { name: "x.pdf", size: 10 }))).rejects.toThrow(/doesn't exist/);
  });
});

describe("deleting", () => {
  it("someone not assigned to the task can't add files to it (0013)", async () => {
    // A colleague can't even see the task (phase 3).
    await expect(withRls(session("emp2"), (tx) => startUpload(tx, actor("emp2"), ws, taskId, { name: "nope.txt", size: 4 }))).rejects.toThrow(/doesn't exist|can't see/);
    // A forged role reaches the database, which refuses the pending row.
    await expect(withRls(session("emp2"), (tx) => startUpload(tx, { userId: ids.emp2, role: "admin" }, ws, taskId, { name: "nope.txt", size: 4 }))).rejects.toThrow();
  });

  it("only the uploader or an admin can delete; the file goes from Storage too", async () => {
    const a = await upload("emp", "Delete me.pdf", pdf("bye"));
    await expect(withRls(session("emp2"), (tx) => deleteAttachment(tx, clients.emp2, actor("emp2"), ws, a.id))).rejects.toThrow(/doesn't exist/);
    await withRls(session("emp"), (tx) => deleteAttachment(tx, clients.emp, actor("emp"), ws, a.id));
    const [{ n }] = await db.execute<{ n: number }>(sql`select count(*)::int n from storage.objects where name = ${a.path}`);
    expect(n).toBe(0);

    const b = await upload("emp", "Admin removes.pdf", pdf("b"));
    await withRls(session("owner"), (tx) => deleteAttachment(tx, clients.owner, actor("owner"), ws, b.id));
    expect((await db.select().from(taskAttachments).where(eq(taskAttachments.id, b.id))).length).toBe(0);
  });

  it("deleting the task leaves no reachable file; the sweep removes the stored objects", async () => {
    const c = await upload("emp", "Orphan.pdf", pdf("c")); // the assignee (0013)
    await db.delete(tasks).where(eq(tasks.id, taskId)); // rows cascade, objects stay
    const [{ before }] = await db.execute<{ before: number }>(sql`select count(*)::int before from storage.objects where name = ${c.path}`);
    expect(before).toBe(1);
    // A member's session can't sweep (Storage policy), an owner's can.
    expect(await sweepWorkspaceFiles(clients.emp, ws)).toBe(0);
    const [{ still }] = await db.execute<{ still: number }>(sql`select count(*)::int still from storage.objects where name = ${c.path}`);
    expect(still).toBe(1); // the member's attempt really removed nothing
    expect(await sweepWorkspaceFiles(clients.owner, ws)).toBeGreaterThanOrEqual(1);
    const [{ after }] = await db.execute<{ after: number }>(sql`select count(*)::int after from storage.objects where bucket_id = ${BUCKET} and name like ${`${ws}/%`}`);
    expect(after).toBe(0);
  });
});
