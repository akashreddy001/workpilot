import { randomUUID } from "node:crypto";

import { and, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { db } from "@/db";
import { withRls } from "@/db/rls";
import { notifications, projects, workspaceMembers, workspaces } from "@/db/schema";
import type { SessionUser } from "@/lib/auth/dal";
import type { Actor } from "@/lib/auth/permissions";
import { addComment, assignTask, createTask, reviewTask, setTaskStatus } from "@/lib/tasks/mutations";

import { mentionToken } from "./mentions";
import { countHidden, countUnread, listNotificationTarget, listNotifications, markRead, syncDueSoon } from "./queries";

// Fixtures: one workspace, a manager and two employees, and an outsider in a
// second workspace. Everything is deleted afterwards (by id).
const U = { mgr: randomUUID(), emp: randomUUID(), emp2: randomUUID(), outsider: randomUUID() };
const NAMES = { mgr: "Nia Manager", emp: "Eli Employee", emp2: "Ivy Second", outsider: "Oz Outsider" };
let ws = "";
let wsOther = "";
let projectId = "";

const session = (id: string): SessionUser => ({ id, email: null, claims: { sub: id, role: "authenticated" } });
const actor = (id: string, role: Actor["role"]): Actor => ({ userId: id, role });
const asMgr = <T>(fn: Parameters<typeof withRls<T>>[1]) => withRls(session(U.mgr), fn);
const mine = (who: keyof typeof U) => withRls(session(U[who]), (tx) => listNotifications(tx, U[who], ws));

beforeAll(async () => {
  for (const [k, id] of Object.entries(U)) {
    await db.execute(sql`insert into auth.users (instance_id, id, aud, role, email, raw_user_meta_data, created_at, updated_at)
      values ('00000000-0000-0000-0000-000000000000', ${id}, 'authenticated', 'authenticated',
              ${`notif-${k}-${id.slice(0, 8)}@itest.workpilot.test`}, ${JSON.stringify({ name: NAMES[k as keyof typeof NAMES] })}::jsonb, now(), now())`);
  }
  const suffix = U.mgr.slice(0, 8);
  [{ id: ws }] = await db.insert(workspaces).values({ name: "Notif itest", slug: `notif-itest-${suffix}` }).returning({ id: workspaces.id });
  [{ id: wsOther }] = await db.insert(workspaces).values({ name: "Notif other", slug: `notif-itest-o-${suffix}` }).returning({ id: workspaces.id });
  await db.insert(workspaceMembers).values([
    { workspaceId: ws, userId: U.mgr, role: "owner" },
    { workspaceId: ws, userId: U.emp, role: "member" },
    { workspaceId: ws, userId: U.emp2, role: "member" },
    { workspaceId: wsOther, userId: U.outsider, role: "owner" },
  ]);
  [{ id: projectId }] = await db.insert(projects).values({ workspaceId: ws, key: "NT", name: "Notif project" }).returning({ id: projects.id });
});

afterAll(async () => {
  if (ws) await db.delete(workspaces).where(eq(workspaces.id, ws));
  if (wsOther) await db.delete(workspaces).where(eq(workspaces.id, wsOther));
  await db.execute(sql`delete from auth.users where id in (${U.mgr}, ${U.emp}, ${U.emp2}, ${U.outsider})`);
});

const newTask = (title: string, assigneeId: string | null, dueDate: string | null = null) =>
  asMgr((tx) => createTask(tx, actor(U.mgr, "owner"), ws, { projectId, title, description: null, priority: "medium", assigneeId, dueDate }));

describe("created by the app's own task and comment code", () => {
  it("assigning a task notifies the assignee, with the task key and the actor's name", async () => {
    const t = await newTask("Write the brief", U.emp);
    const [n] = (await mine("emp")).filter((x) => x.taskId === t.id);
    expect(n).toMatchObject({ type: "task_assigned", actorName: NAMES.mgr, taskKey: `NT-${t.number}`, taskTitle: "Write the brief", read: false });
  });

  it("reassigning notifies the new assignee only; assigning yourself notifies nobody", async () => {
    const t = await newTask("Review copy", U.emp);
    await asMgr((tx) => assignTask(tx, actor(U.mgr, "owner"), ws, t.id, U.emp2));
    expect((await mine("emp2")).filter((x) => x.taskId === t.id).map((x) => x.type)).toEqual(["task_assigned"]);

    const open = await newTask("Unclaimed", null);
    await asMgr((tx) => assignTask(tx, actor(U.mgr, "owner"), ws, open.id, U.mgr));
    expect((await mine("mgr")).filter((x) => x.taskId === open.id)).toHaveLength(0);
  });

  it("a comment notifies assignee and reporter; mentions show names in the preview", async () => {
    const t = await newTask("Plan launch", U.emp);
    // A colleague can't see (or comment on) someone else's task (phase 3).
    await expect(withRls(session(U.emp2), (tx) => addComment(tx, actor(U.emp2, "member"), ws, t.id, "hi"))).rejects.toThrow(/can't see it/);
    // The assignee comments, mentioning the reporter, a colleague and an outsider.
    await withRls(session(U.emp), (tx) =>
      addComment(tx, actor(U.emp, "member"), ws, t.id, `Looping in ${mentionToken(U.mgr)}, ${mentionToken(U.emp2)} and ${mentionToken(U.outsider)}`),
    );
    const mgr = (await mine("mgr")).filter((x) => x.taskId === t.id);
    expect(mgr.map((x) => x.type)).toEqual(["mention"]); // the reporter is mentioned, so one notification, not two
    expect(mgr[0].preview).toBe(`Looping in @${NAMES.mgr}, @${NAMES.emp2} and @unknown`); // an outsider's name isn't visible
    // The colleague can't see the task, so isn't notified (phase 3).
    expect((await mine("emp2")).filter((x) => x.taskId === t.id && x.type === "mention")).toHaveLength(0);
    const outsider = await withRls(session(U.outsider), (tx) => listNotifications(tx, U.outsider, wsOther));
    expect(outsider).toHaveLength(0);
  });
});

describe("notifications about tasks you can no longer see (phase 4.1)", () => {
  it("are left out of the list and the unread count, and counted as hidden", async () => {
    const t = await newTask("Moved on", U.emp2);
    const before = await withRls(session(U.emp2), (tx) => countHidden(tx, U.emp2, ws));
    expect((await mine("emp2")).some((x) => x.taskId === t.id)).toBe(true); // "assigned to you"
    const unreadBefore = await withRls(session(U.emp2), (tx) => countUnread(tx, U.emp2, ws));
    // Reassigned to someone else: emp2 no longer sees the task.
    await asMgr((tx) => assignTask(tx, actor(U.mgr, "owner"), ws, t.id, U.emp));
    expect((await mine("emp2")).some((x) => x.taskId === t.id)).toBe(false);
    expect(await withRls(session(U.emp2), (tx) => countHidden(tx, U.emp2, ws))).toBe(before + 1);
    expect(await withRls(session(U.emp2), (tx) => countUnread(tx, U.emp2, ws))).toBe(unreadBefore - 1);
    // Opening it leads nowhere (the route then explains it on the list).
    const [n] = await db.select({ id: notifications.id }).from(notifications).where(and(eq(notifications.taskId, t.id), eq(notifications.recipientId, U.emp2)));
    expect(await withRls(session(U.emp2), (tx) => listNotificationTarget(tx, U.emp2, ws, n.id))).toBeNull();
  });
});

describe("reading and marking", () => {
  it("counts unread, marks your own read, and can't touch anyone else's", async () => {
    const before = await withRls(session(U.emp), (tx) => countUnread(tx, U.emp, ws));
    expect(before).toBeGreaterThan(0);
    const [other] = await mine("emp2");
    // Passing someone else's notification id changes nothing.
    expect(await withRls(session(U.emp), (tx) => markRead(tx, U.emp, ws, [other.id]))).toBe(0);
    expect(await withRls(session(U.emp), (tx) => markRead(tx, U.emp2, ws, [other.id]))).toBe(0); // RLS, even with the wrong user id
    expect((await mine("emp2")).find((x) => x.id === other.id)?.read).toBe(false);

    const [first] = await mine("emp");
    expect(await withRls(session(U.emp), (tx) => markRead(tx, U.emp, ws, [first.id]))).toBe(1);
    expect(await withRls(session(U.emp), (tx) => countUnread(tx, U.emp, ws))).toBe(before - 1);
    await withRls(session(U.emp), (tx) => markRead(tx, U.emp, ws));
    expect(await withRls(session(U.emp), (tx) => countUnread(tx, U.emp, ws))).toBe(0);
  });

  it("opening resolves only your own notification", async () => {
    const [n] = await mine("emp2");
    expect(await withRls(session(U.emp2), (tx) => listNotificationTarget(tx, U.emp2, ws, n.id))).toBe(n.taskId);
    expect(await withRls(session(U.emp), (tx) => listNotificationTarget(tx, U.emp, ws, n.id))).toBeNull();
  });

  it("a suspended member sees none of their notifications", async () => {
    await db.update(workspaceMembers).set({ status: "suspended" }).where(and(eq(workspaceMembers.workspaceId, ws), eq(workspaceMembers.userId, U.emp2)));
    try {
      expect(await mine("emp2")).toHaveLength(0);
    } finally {
      await db.update(workspaceMembers).set({ status: "active" }).where(and(eq(workspaceMembers.workspaceId, ws), eq(workspaceMembers.userId, U.emp2)));
    }
  });
});

describe("due-soon reminders", () => {
  const iso = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);

  it("once per open task due today or tomorrow, only for its assignee", async () => {
    const tomorrow = await newTask("Due tomorrow", U.emp, iso(1));
    const later = await newTask("Due next week", U.emp, iso(7));
    const done = await newTask("Done already", U.emp, iso(1));
    // Completed the only way there is: submitted, then approved (0015).
    await asMgr((tx) => setTaskStatus(tx, actor(U.mgr, "owner"), ws, done.id, "in_review"));
    await asMgr((tx) => reviewTask(tx, actor(U.mgr, "owner"), ws, done.id, "approved", null));
    await newTask("Someone else's", U.emp2, iso(1));

    expect(await syncDueSoon(U.emp, ws)).toBe(1);
    expect(await syncDueSoon(U.emp, ws)).toBe(0);
    const due = (await mine("emp")).filter((x) => x.type === "task_due_soon");
    expect(due.map((x) => x.taskId)).toEqual([tomorrow.id]);
    expect(due[0].dueDate).toBe(iso(1));
    expect(due.some((x) => x.taskId === later.id || x.taskId === done.id)).toBe(false);
  });

  it("API callers still can't insert notifications themselves", async () => {
    await expect(
      withRls(session(U.emp), (tx) =>
        tx.insert(notifications).values({ workspaceId: ws, recipientId: U.mgr, type: "task_assigned", taskId: projectId }),
      ),
    ).rejects.toThrow();
  });
});
