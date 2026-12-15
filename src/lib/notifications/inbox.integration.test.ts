import { randomUUID } from "node:crypto";

import { eq, inArray, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { db } from "@/db";
import { withRls } from "@/db/rls";
import { departments, notifications, projects, tasks, workspaceMembers, workspaces } from "@/db/schema";
import type { SessionUser } from "@/lib/auth/dal";
import type { Actor, Role } from "@/lib/auth/permissions";
import { listMine } from "@/lib/dashboard/today-queries";
import { addComment, setTaskStatus } from "@/lib/tasks/mutations";

import { inboxDetails } from "./inbox";
import { inboxTag } from "./inbox-logic";
import { hasUnseenAssignment, listNotifications, markAssignmentSeen } from "./queries";

// The Inbox's reads, as each person (RLS). Invented people only.
const tag = randomUUID().slice(0, 8);
const U = { owner: randomUUID(), mgr: randomUUID(), otherMgr: randomUUID(), emp: randomUUID() };
type Who = keyof typeof U;
const ROLE: Record<Who, Role> = { owner: "owner", mgr: "manager", otherMgr: "manager", emp: "member" };
let ws = "";
let task = "";
const actor = (w: Who): Actor => ({ userId: U[w], role: ROLE[w] });
const as = <T>(w: Who, fn: Parameters<typeof withRls<T>>[1]) =>
  withRls({ id: U[w], email: `${U[w]}@itest.workpilot.test`, claims: { sub: U[w], role: "authenticated" } } satisfies SessionUser, fn);
const inbox = (w: Who) =>
  as(w, async (tx) => {
    const items = await listNotifications(tx, U[w], ws);
    return { items, ...(await inboxDetails(tx, ws, items)) };
  });

beforeAll(async () => {
  for (const w of Object.keys(U) as Who[]) {
    await db.execute(sql`insert into auth.users (instance_id, id, aud, role, email, raw_user_meta_data, created_at, updated_at)
      values ('00000000-0000-0000-0000-000000000000', ${U[w]}, 'authenticated', 'authenticated', ${`${U[w]}@itest.workpilot.test`}, ${JSON.stringify({ name: `Test ${w}` })}::jsonb, now(), now())`);
  }
  [{ id: ws }] = await db.insert(workspaces).values({ name: "Inbox itest", slug: `inbox-itest-${tag}` }).returning({ id: workspaces.id });
  const [ops] = await db.insert(departments).values({ workspaceId: ws, name: "Operations" }).returning({ id: departments.id });
  const [legal] = await db.insert(departments).values({ workspaceId: ws, name: "Legal" }).returning({ id: departments.id });
  await db.insert(workspaceMembers).values(
    (Object.keys(U) as Who[]).map((w) => ({ workspaceId: ws, userId: U[w], role: ROLE[w], departmentId: w === "owner" ? null : w === "otherMgr" ? legal.id : ops.id })),
  );
  const [p] = await db.insert(projects).values({ workspaceId: ws, key: "IB", name: "Inbox", departmentId: ops.id }).returning({ id: projects.id });
  [{ id: task }] = await db.insert(tasks).values({ projectId: p.id, title: "Prepare the report", assigneeId: U.emp, reporterId: U.mgr }).returning({ id: tasks.id });
});

afterAll(async () => {
  if (ws) await db.delete(workspaces).where(eq(workspaces.id, ws));
  await db.execute(sql`delete from auth.users where id in ${sql.raw(`('${Object.values(U).join("','")}')`)}`);
});

describe("the Inbox", () => {
  it("a new assignment is marked on Today until its owner opens it", async () => {
    const isNew = async () => (await as("emp", (tx) => listMine(tx, ws, U.emp))).tasks[0].isNew;
    expect(await isNew()).toBe(true);
    // Someone else opening the task changes nothing, and can't clear it.
    expect(await as("mgr", (tx) => hasUnseenAssignment(tx, U.emp, task))).toBe(false);
    await as("mgr", (tx) => markAssignmentSeen(tx, U.emp, ws, task));
    expect(await isNew()).toBe(true);
    await as("emp", (tx) => markAssignmentSeen(tx, U.emp, ws, task));
    expect(await isNew()).toBe(false);
  });

  it("shows the latest three comments, plus the one a notification is about", async () => {
    for (const text of ["One", "Two", "Three", "Four", "Five"]) {
      await as("mgr", (tx) => addComment(tx, actor("mgr"), ws, task, text));
    }
    const all = await inbox("emp");
    const first = all.items.find((n) => n.preview === "One")!;
    const bodies = (d: Awaited<ReturnType<typeof inbox>>) => d.tasks[task].thread.map((c) => c.body);
    expect(bodies(all)).toEqual(["One", "Two", "Three", "Four", "Five"]); // each has its own notification
    const one = await as("emp", (tx) => inboxDetails(tx, ws, [first]));
    expect(one.tasks[task].thread.map((c) => c.body)).toEqual(["One", "Three", "Four", "Five"]);
    expect(one.tasks[task].comments).toBe(5);
    expect(inboxTag(first, one.tasks[task], U.emp)?.text).toBe("Reply needed");
    await as("emp", (tx) => addComment(tx, actor("emp"), ws, task, "Answer"));
    expect(inboxTag(first, (await inbox("emp")).tasks[task], U.emp)).toBeNull();
  });

  it("asks only someone who may review", async () => {
    await as("emp", (tx) => setTaskStatus(tx, actor("emp"), ws, task, "in_progress"));
    await as("emp", (tx) => setTaskStatus(tx, actor("emp"), ws, task, "in_review"));
    const mgr = await inbox("mgr");
    expect(mgr.items[0].type).toBe("task_submitted");
    expect(mgr.tasks[task].reviewable).toBe(true);
    expect((await inbox("emp")).tasks[task].reviewable).toBe(false);
    // Another department: nothing, even when handed the notification.
    expect((await as("otherMgr", (tx) => inboxDetails(tx, ws, mgr.items))).tasks).toEqual({});
  });

  it("pages through notifications created in the same instant without skipping any", async () => {
    await db.update(notifications).set({ createdAt: sql`now()` }).where(eq(notifications.recipientId, U.emp));
    const [{ n }] = await db.select({ n: sql<number>`count(distinct ${notifications.createdAt})::int` }).from(notifications).where(inArray(notifications.recipientId, [U.emp]));
    expect(n).toBe(1);
    const all = (await as("emp", (tx) => listNotifications(tx, U.emp, ws))).map((x) => x.id);
    const seen: string[] = [];
    for (let before: string | undefined; ; before = seen[seen.length - 1]) {
      const page = await as("emp", (tx) => listNotifications(tx, U.emp, ws, { limit: 2, before }));
      if (page.length === 0) break;
      seen.push(...page.map((x) => x.id));
    }
    expect(all.length).toBeGreaterThan(4);
    expect(seen).toEqual(all);
  });
});
