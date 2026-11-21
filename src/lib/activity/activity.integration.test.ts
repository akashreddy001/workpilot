import { randomUUID } from "node:crypto";

import { and, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { db } from "@/db";
import { withRls } from "@/db/rls";
import { activityLog, taskComments, workspaceMembers, workspaces } from "@/db/schema";
import type { SessionUser } from "@/lib/auth/dal";
import type { Actor } from "@/lib/auth/permissions";
import { createProject, deleteProject, updateProject } from "@/lib/projects/mutations";
import { addComment, assignTask, createTask, deleteTask, setTaskStatus, updateTaskDetails } from "@/lib/tasks/mutations";

import { decodeCursor } from "./format";
import { listActivity } from "./queries";

// Activity history written by the database triggers (0009), driven through
// the app's own mutations, read back through listActivity under RLS.

type Who = "owner" | "mgr" | "emp" | "emp2" | "outsider";
const ids = { owner: randomUUID(), mgr: randomUUID(), emp: randomUUID(), emp2: randomUUID(), outsider: randomUUID() } as Record<Who, string>;
const NAMES: Record<Who, string> = { owner: "Ola Owner", mgr: "Mo Manager", emp: "Em Ployee", emp2: "Eve Second", outsider: "Out Sider" };
const ROLES: Record<Who, Actor["role"]> = { owner: "owner", mgr: "manager", emp: "member", emp2: "member", outsider: "owner" };
let ws = "";
let wsOther = "";
let projectId = "";
let otherProjectId = "";

const session = (w: Who): SessionUser => ({ id: ids[w], email: null, claims: { sub: ids[w], role: "authenticated" } });
const actor = (w: Who): Actor => ({ userId: ids[w], role: ROLES[w] });
const as = <T>(w: Who, fn: Parameters<typeof withRls<T>>[1]) => withRls(session(w), fn);
const rawLog = (where: ReturnType<typeof eq>) =>
  db.select().from(activityLog).where(where).orderBy(activityLog.createdAt, activityLog.id);

beforeAll(async () => {
  for (const w of Object.keys(ids) as Who[]) {
    await db.execute(sql`insert into auth.users (instance_id, id, aud, role, email, raw_user_meta_data, created_at, updated_at)
      values ('00000000-0000-0000-0000-000000000000', ${ids[w]}, 'authenticated', 'authenticated',
              ${`act-${w}-${ids[w].slice(0, 8)}@itest.workpilot.test`}, ${JSON.stringify({ name: NAMES[w] })}::jsonb, now(), now())`);
  }
  const suffix = ids.owner.slice(0, 8);
  [{ id: ws }] = await db.insert(workspaces).values({ name: "Act itest", slug: `act-itest-${suffix}` }).returning({ id: workspaces.id });
  [{ id: wsOther }] = await db.insert(workspaces).values({ name: "Act other", slug: `act-itest-o-${suffix}` }).returning({ id: workspaces.id });
  await db.insert(workspaceMembers).values([
    { workspaceId: ws, userId: ids.owner, role: "owner" },
    { workspaceId: ws, userId: ids.mgr, role: "manager" },
    { workspaceId: ws, userId: ids.emp, role: "member" },
    { workspaceId: ws, userId: ids.emp2, role: "member" },
    { workspaceId: wsOther, userId: ids.outsider, role: "owner" },
  ]);
  projectId = await as("owner", (tx) =>
    createProject(tx, actor("owner"), ws, { name: "Website", key: "WEB", description: null, status: "active", ownerId: null, startDate: null, dueDate: null, departmentId: null }),
  );
  otherProjectId = await as("outsider", (tx) =>
    createProject(tx, actor("outsider"), wsOther, { name: "Secret B", key: "SEC", description: null, status: "active", ownerId: null, startDate: null, dueDate: null, departmentId: null }),
  );
});

afterAll(async () => {
  // Deleting the workspaces is the one way history may be removed (cascade).
  if (ws) await db.delete(workspaces).where(eq(workspaces.id, ws));
  if (wsOther) await db.delete(workspaces).where(eq(workspaces.id, wsOther));
  await db.execute(sql`delete from auth.users where id in (${ids.owner}, ${ids.mgr}, ${ids.emp}, ${ids.emp2}, ${ids.outsider})`);
});

describe("entries record the right user, action, time and workspace", () => {
  it("task lifecycle through the app's own code", async () => {
    const start = Date.now();
    const t = await as("owner", (tx) =>
      createTask(tx, actor("owner"), ws, { projectId, title: "Homepage", description: null, priority: "medium", assigneeId: ids.emp, dueDate: null }),
    );
    await as("emp", (tx) => setTaskStatus(tx, actor("emp"), ws, t.id, "in_progress"));
    await as("owner", (tx) => assignTask(tx, actor("owner"), ws, t.id, ids.emp2));
    await as("owner", (tx) =>
      updateTaskDetails(tx, actor("owner"), ws, t.id, { title: "Homepage copy", description: "contains a password: hunter2", priority: "high", dueDate: "2027-03-01" }),
    );
    // The previous assignee no longer sees the task (phase 3); the new one comments.
    await expect(as("emp", (tx) => addComment(tx, actor("emp"), ws, t.id, "still here?"))).rejects.toThrow(/can't see it/);
    await as("emp2", (tx) => addComment(tx, actor("emp2"), ws, t.id, "my token is abc123"));

    const rows = await rawLog(eq(activityLog.taskId, t.id));
    expect(rows.map((r) => `${r.action}:${Object.entries(ids).find(([, v]) => v === r.actorId)?.[0]}`)).toEqual([
      "task_created:owner",
      "task_status_changed:emp",
      "task_assignee_changed:owner",
      "task_priority_changed:owner",
      "task_due_date_changed:owner",
      "task_title_changed:owner",
      "task_description_changed:owner",
      "comment_added:emp2",
    ]);
    for (const r of rows) {
      expect(r.workspaceId).toBe(ws);
      expect(r.projectId).toBe(projectId);
      expect(r.createdAt.getTime()).toBeGreaterThanOrEqual(start - 5_000); // database clock, allow small skew
      expect(r.createdAt.getTime()).toBeLessThanOrEqual(Date.now() + 5_000);
    }
    // Sensitive text from descriptions and comments is never copied.
    const json = JSON.stringify(rows);
    expect(json).not.toContain("hunter2");
    expect(json).not.toContain("abc123");
  });

  it("project changes and deletes are logged with the actor; history outlives the task", async () => {
    await as("owner", (tx) =>
      updateProject(tx, actor("owner"), ws, projectId, { name: "Website v2", key: "WEB", description: null, status: "on_hold", ownerId: ids.emp, startDate: null, dueDate: null, departmentId: null }),
    );
    const proj = await rawLog(and(eq(activityLog.projectId, projectId), sql`${activityLog.taskId} is null`)!);
    expect(proj.map((r) => r.action)).toEqual(["project_created", "project_status_changed", "project_owner_changed", "project_renamed"]);
    expect(proj.every((r) => r.actorId === ids.owner)).toBe(true);

    const t = await as("owner", (tx) =>
      createTask(tx, actor("owner"), ws, { projectId, title: "Short-lived", description: null, priority: "low", assigneeId: null, dueDate: null }),
    );
    await as("owner", (tx) => deleteTask(tx, actor("owner"), ws, t.id));
    const rows = await rawLog(eq(activityLog.taskId, t.id));
    expect(rows.map((r) => r.action)).toEqual(["task_created", "task_deleted"]);
    expect(rows[1].actorId).toBe(ids.owner);
  });
});

describe("reading: timelines, wording, pagination", () => {
  it("a task timeline reads newest first with names and clear text", async () => {
    const [t] = await rawLog(eq(activityLog.label, "WEB-1 Homepage"));
    const page = await as("emp2", (tx) => listActivity(tx, ws, { kind: "task", taskId: t.taskId! }));
    const texts = page.items.map((i) => `${i.actorName} ${i.text}`);
    expect(texts.at(-1)).toBe(`${NAMES.owner} created this task, assigned to ${NAMES.emp}`);
    expect(texts).toContain(`${NAMES.emp} changed the status from To do to In progress`);
    expect(texts).toContain(`${NAMES.owner} assigned this task to ${NAMES.emp2} (was ${NAMES.emp})`);
    expect(texts).toContain(`${NAMES.owner} renamed this task from “Homepage” to “Homepage copy”`);
    expect(texts[0]).toBe(`${NAMES.emp2} commented`);
    // newest first, strictly
    const times = page.items.map((i) => i.createdAt);
    expect([...times].sort().reverse()).toEqual(times);
  });

  it("pages with a keyset cursor: no gaps, no repeats", async () => {
    const t = await as("owner", (tx) =>
      createTask(tx, actor("owner"), ws, { projectId, title: "Busy", description: null, priority: "medium", assigneeId: ids.emp, dueDate: null }),
    );
    // Inserted directly (the activity trigger still fires): 24 comments through
    // the app in a few seconds would hit the comment rate limit, by design.
    for (let i = 0; i < 24; i++) await db.insert(taskComments).values({ taskId: t.id, authorId: ids.emp, body: `update ${i}` });
    const all = await rawLog(eq(activityLog.taskId, t.id));
    expect(all).toHaveLength(25);

    const p1 = await as("emp", (tx) => listActivity(tx, ws, { kind: "task", taskId: t.id }, { limit: 10 }));
    expect(p1.items).toHaveLength(10);
    expect(decodeCursor(p1.next)).not.toBeNull();
    const p2 = await as("emp", (tx) => listActivity(tx, ws, { kind: "task", taskId: t.id }, { limit: 10, before: p1.next }));
    const p3 = await as("emp", (tx) => listActivity(tx, ws, { kind: "task", taskId: t.id }, { limit: 10, before: p2.next }));
    expect(p3.items).toHaveLength(5);
    expect(p3.next).toBeNull();
    const seen = [...p1.items, ...p2.items, ...p3.items].map((i) => i.id);
    expect(new Set(seen).size).toBe(25);
    expect(seen).toEqual(all.map((r) => r.id).reverse());
  });

  it("a malformed cursor is ignored (first page), never an error", async () => {
    const page = await as("emp", (tx) => listActivity(tx, ws, { kind: "workspace" }, { before: "'); drop table x; --", limit: 5 }));
    expect(page.items).toHaveLength(5);
  });
});

describe("isolation and read-only access", () => {
  it("another workspace's owner sees none of this workspace's history, even asking for it by id", async () => {
    const theirs = await as("outsider", (tx) => listActivity(tx, ws, { kind: "workspace" }, { limit: 100 }));
    expect(theirs.items).toHaveLength(0);
    const byProject = await as("outsider", (tx) => listActivity(tx, ws, { kind: "project", projectId }, { limit: 100 }));
    expect(byProject.items).toHaveLength(0);
    // and our members can't see theirs
    const mine = await as("owner", (tx) => listActivity(tx, wsOther, { kind: "project", projectId: otherProjectId }));
    expect(mine.items).toHaveLength(0);
    const own = await as("outsider", (tx) => listActivity(tx, wsOther, { kind: "workspace" }));
    expect(own.items.map((i) => i.text)).toEqual(["created the project Secret B"]);
  });

  it("a suspended member reads nothing", async () => {
    await db.update(workspaceMembers).set({ status: "suspended" }).where(and(eq(workspaceMembers.workspaceId, ws), eq(workspaceMembers.userId, ids.emp2)));
    try {
      const page = await as("emp2", (tx) => listActivity(tx, ws, { kind: "workspace" }));
      expect(page.items).toHaveLength(0);
    } finally {
      await db.update(workspaceMembers).set({ status: "active" }).where(and(eq(workspaceMembers.workspaceId, ws), eq(workspaceMembers.userId, ids.emp2)));
    }
  });

  it("nobody can insert, edit or delete entries through the app's database access", async () => {
    const [entry] = await rawLog(eq(activityLog.workspaceId, ws));
    await expect(as("owner", (tx) => tx.insert(activityLog).values({ workspaceId: ws, projectId, action: "project_created", label: "forged" }))).rejects.toThrow();
    await expect(as("owner", (tx) => tx.update(activityLog).set({ label: "edited" }).where(eq(activityLog.id, entry.id)))).rejects.toThrow();
    // No DELETE grant at all: refused outright, not just filtered to 0 rows.
    await expect(as("owner", (tx) => tx.delete(activityLog).where(eq(activityLog.id, entry.id)))).rejects.toMatchObject({ cause: { code: "42501" } });
    // not even the server's privileged connection
    await expect(db.update(activityLog).set({ label: "edited" }).where(eq(activityLog.id, entry.id))).rejects.toThrow();
    await expect(db.delete(activityLog).where(eq(activityLog.id, entry.id))).rejects.toThrow();
    const [still] = await rawLog(eq(activityLog.id, entry.id));
    expect(still.label).toBe(entry.label);
  });

  it("deleting a project writes one entry and keeps the project's history", async () => {
    const before = (await rawLog(eq(activityLog.projectId, projectId))).length;
    await as("owner", (tx) => deleteProject(tx, actor("owner"), ws, projectId));
    const after = await rawLog(eq(activityLog.projectId, projectId));
    expect(after).toHaveLength(before + 1);
    expect(after.at(-1)?.action).toBe("project_deleted");
  });
});
