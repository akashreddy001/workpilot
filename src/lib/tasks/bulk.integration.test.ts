import { randomUUID } from "node:crypto";

import { and, eq, inArray, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { db } from "@/db";
import { withRls } from "@/db/rls";
import { activityLog, departments, notifications, projects, tasks, workspaceMembers, workspaces } from "@/db/schema";
import type { SessionUser } from "@/lib/auth/dal";
import { PermissionError, type Actor, type Role } from "@/lib/auth/permissions";
import { UserFacingError } from "@/lib/people/mutations";

import { BULK_LIMIT, bulkInputSchema, bulkUpdateTasks } from "./bulk";
import { listCalendarTasks } from "./queries";

// Bulk edit (R3; owner and admin only since 0013) and the calendar query
// against the real database, as each role under RLS. Fixtures are marked with a random tag and removed afterwards.

const tag = randomUUID().slice(0, 8);
const U = { owner: randomUUID(), manager: randomUUID(), emp: randomUUID(), emp2: randomUUID(), outsider: randomUUID() };
const ROLE: Record<keyof typeof U, Role> = { owner: "owner", manager: "manager", emp: "member", emp2: "member", outsider: "owner" };
let wsA = "";
let wsB = "";
const T: Record<string, string> = {};

const asUser = (id: string): SessionUser => ({ id, email: `${id}@itest.workpilot.test`, claims: { sub: id, role: "authenticated", aud: "authenticated" } });
const actor = (k: keyof typeof U): Actor => ({ userId: U[k], role: ROLE[k] });
const as = <R>(k: keyof typeof U, fn: Parameters<typeof withRls<R>>[1]) => withRls(asUser(U[k]), fn);
const task = (id: string) => db.select().from(tasks).where(eq(tasks.id, id)).then((r) => r[0]);

beforeAll(async () => {
  for (const [name, id] of Object.entries(U)) {
    await db.execute(sql`
      insert into auth.users (instance_id, id, aud, role, email, raw_user_meta_data, created_at, updated_at)
      values ('00000000-0000-0000-0000-000000000000', ${id}, 'authenticated', 'authenticated',
              ${`${id}@itest.workpilot.test`}, ${JSON.stringify({ name: `Itest ${name}` })}::jsonb, now(), now())`);
  }
  const [a] = await db.insert(workspaces).values({ name: "Bulk A", slug: `bulk-a-${tag}` }).returning();
  const [b] = await db.insert(workspaces).values({ name: "Bulk B", slug: `bulk-b-${tag}` }).returning();
  wsA = a.id;
  wsB = b.id;
  await db.insert(workspaceMembers).values([
    { workspaceId: wsA, userId: U.owner, role: "owner" },
    { workspaceId: wsA, userId: U.manager, role: "manager" },
    { workspaceId: wsA, userId: U.emp, role: "member" },
    { workspaceId: wsA, userId: U.emp2, role: "member" },
    { workspaceId: wsB, userId: U.outsider, role: "owner" },
  ]);
  // Phase 3: everyone in workspace A works in one department, which owns both projects.
  const [dept] = await db.insert(departments).values({ workspaceId: wsA, name: "Delivery" }).returning({ id: departments.id });
  await db.update(workspaceMembers).set({ departmentId: dept.id }).where(and(eq(workspaceMembers.workspaceId, wsA), inArray(workspaceMembers.userId, [U.manager, U.emp, U.emp2])));
  const [web] = await db.insert(projects).values({ workspaceId: wsA, key: "WEB", name: "Website", departmentId: dept.id }).returning();
  const [ops] = await db.insert(projects).values({ workspaceId: wsA, key: "OPS", name: "Ops", departmentId: dept.id }).returning();
  const [sec] = await db.insert(projects).values({ workspaceId: wsB, key: "SEC", name: "Secret B" }).returning();
  const rows = await db
    .insert(tasks)
    .values([
      { projectId: web.id, title: "Emp's", assigneeId: U.emp, reporterId: U.manager, dueDate: "2026-11-20" },
      { projectId: web.id, title: "Emp2's", assigneeId: U.emp2, reporterId: U.manager, dueDate: "2026-11-21" },
      { projectId: ops.id, title: "Unassigned", reporterId: U.manager, dueDate: "2026-11-25" },
      { projectId: ops.id, title: "Manager's", assigneeId: U.manager, reporterId: U.manager, dueDate: "2026-12-02" },
      { projectId: web.id, title: "No date", assigneeId: U.emp, reporterId: U.emp },
      { projectId: web.id, title: "Owner's", assigneeId: U.owner, reporterId: U.owner, dueDate: "2026-12-10" },
      { projectId: sec.id, title: "B's", assigneeId: U.outsider, reporterId: U.outsider, dueDate: "2026-11-20" },
    ])
    .returning({ id: tasks.id, title: tasks.title });
  for (const r of rows) T[r.title] = r.id;
});

afterAll(async () => {
  await db.delete(workspaces).where(inArray(workspaces.id, [wsA, wsB].filter(Boolean)));
  await db.execute(sql`delete from auth.users where id in ${sql.raw(`('${Object.values(U).join("','")}')`)}`);
});

describe("bulk edit (as each role, under RLS)", () => {
  it("the owner changes the status of tasks across projects; each change is in the history under their name", async () => {
    const ids = [T["Emp's"], T["Emp2's"], T["Manager's"]];
    const r = await as("owner", (tx) => bulkUpdateTasks(tx, actor("owner"), wsA, ids, { field: "status", value: "in_progress" }));
    expect(r.updated.sort()).toEqual([...ids].sort());
    expect(r.skipped).toEqual([]);
    for (const id of ids) expect((await task(id)).status).toBe("in_progress");
    const logged = await db
      .select()
      .from(activityLog)
      .where(and(inArray(activityLog.taskId, ids), eq(activityLog.action, "task_status_changed")));
    expect(logged).toHaveLength(3);
    expect(logged.every((l) => l.actorId === U.owner)).toBe(true);
  });

  it("cancelling and restoring in bulk work as for a single edit", async () => {
    const id = T["Manager's"];
    await as("owner", (tx) => bulkUpdateTasks(tx, actor("owner"), wsA, [id], { field: "status", value: "cancelled" }));
    expect(await task(id)).toMatchObject({ status: "cancelled", completedAt: null });
    await as("owner", (tx) => bulkUpdateTasks(tx, actor("owner"), wsA, [id], { field: "status", value: "todo" }));
    expect(await task(id)).toMatchObject({ status: "todo", completedAt: null });
  });

  it("managers and employees can't change definitions in bulk: every task is skipped with the reason (0013)", async () => {
    const r = await as("emp", (tx) => bulkUpdateTasks(tx, actor("emp"), wsA, [T["Emp's"], T["Emp2's"]], { field: "priority", value: "urgent" }));
    expect(r.updated).toEqual([]);
    expect(r.skipped.map((s) => s.id).sort()).toEqual([T["Emp's"], T["Emp2's"]].sort());
    // Their own task: not theirs to define. A colleague's: they can't even see it (phase 3).
    expect(r.skipped.find((s) => s.id === T["Emp's"])?.reason).toMatch(/Only owners and admins can change a task's details/);
    expect(r.skipped.find((s) => s.id === T["Emp2's"])?.reason).toMatch(/can't see it/);
    const m = await as("manager", (tx) => bulkUpdateTasks(tx, actor("manager"), wsA, [T["Emp2's"]], { field: "status", value: "in_review" }));
    expect(m.updated).toEqual([]);
    expect((await task(T["Emp's"])).priority).toBe("medium");
    expect((await task(T["Emp2's"])).status).toBe("in_progress");
  });

  it("an employee can't take an unassigned task through bulk edit (0013)", async () => {
    const r = await as("emp", (tx) => bulkUpdateTasks(tx, actor("emp"), wsA, [T["Unassigned"]], { field: "assignee", value: U.emp }));
    expect(r.updated).toEqual([]);
    // Employees don't see unassigned tasks at all (phase 3).
    expect(r.skipped[0].reason).toMatch(/can't see it/);
    expect((await task(T["Unassigned"])).assigneeId).toBeNull();
  });

  it("reassigning notifies the new assignee, as a single edit does", async () => {
    await as("owner", (tx) => bulkUpdateTasks(tx, actor("owner"), wsA, [T["Emp2's"]], { field: "assignee", value: U.emp }));
    const n = await db
      .select()
      .from(notifications)
      .where(and(eq(notifications.recipientId, U.emp), eq(notifications.taskId, T["Emp2's"]), eq(notifications.type, "task_assigned")));
    expect(n).toHaveLength(1);
  });

  it("another workspace's task is skipped and stays unchanged", async () => {
    const r = await as("owner", (tx) => bulkUpdateTasks(tx, actor("owner"), wsA, [T["Emp's"], T["B's"]], { field: "dueDate", value: "2026-12-24" }));
    expect(r.updated).toEqual([T["Emp's"]]);
    expect(r.skipped).toEqual([{ id: T["B's"], reason: "That task doesn't exist or you can't see it." }]);
    expect((await task(T["Emp's"])).dueDate).toBe("2026-12-24");
    expect((await task(T["B's"])).dueDate).toBe("2026-11-20");
  });

  it("a database refusal skips only that task (assignee outside the workspace)", async () => {
    const r = await as("owner", (tx) => bulkUpdateTasks(tx, actor("owner"), wsA, [T["Manager's"]], { field: "assignee", value: U.outsider }));
    expect(r.updated).toEqual([]);
    expect(r.skipped[0].reason).toMatch(/active member of this workspace/);
    expect((await task(T["Manager's"])).assigneeId).toBe(U.manager);
  });

  it("due dates can be removed", async () => {
    await as("owner", (tx) => bulkUpdateTasks(tx, actor("owner"), wsA, [T["Emp's"]], { field: "dueDate", value: null }));
    expect((await task(T["Emp's"])).dueDate).toBeNull();
  });

  it("there is no bulk approval: Done is refused for every task, even past the input check (0015, D7)", async () => {
    // A forged request that skips the input schema: the server refuses each task.
    const done = { field: "status", value: "done" } as unknown as Parameters<typeof bulkUpdateTasks>[4];
    const r = await as("owner", (tx) => bulkUpdateTasks(tx, actor("owner"), wsA, [T["Owner's"], T["Emp's"]], done));
    expect(r.updated).toEqual([]);
    expect(r.skipped).toEqual([
      { id: T["Owner's"], reason: expect.stringMatching(/approve your own task/) },
      { id: T["Emp's"], reason: expect.stringMatching(/completed by approving them/) },
    ]);
    expect((await task(T["Owner's"])).status).toBe("todo");
    expect((await task(T["Emp's"])).status).not.toBe("done");
  });

  it("only admins and owners can bulk-delete; nothing is touched when a manager tries", async () => {
    await expect(
      as("manager", (tx) => bulkUpdateTasks(tx, actor("manager"), wsA, [T["Manager's"]], { field: "delete" })),
    ).rejects.toBeInstanceOf(PermissionError);
    expect(await task(T["Manager's"])).toBeDefined();
    const r = await as("owner", (tx) => bulkUpdateTasks(tx, actor("owner"), wsA, [T["Manager's"]], { field: "delete" }));
    expect(r.updated).toEqual([T["Manager's"]]);
    expect(await task(T["Manager's"])).toBeUndefined();
  });

  it("refuses more than the limit", async () => {
    const ids = Array.from({ length: BULK_LIMIT + 1 }, () => randomUUID());
    await expect(as("owner", (tx) => bulkUpdateTasks(tx, actor("owner"), wsA, ids, { field: "priority", value: "low" }))).rejects.toBeInstanceOf(UserFacingError);
  });

  it("input validation: limit, duplicates, bad dates and unknown fields are refused", () => {
    const id = randomUUID();
    expect(bulkInputSchema.safeParse({ ids: [id], change: { field: "status", value: "in_review" } }).success).toBe(true);
    expect(bulkInputSchema.safeParse({ ids: [id], change: { field: "status", value: "done" } }).success).toBe(false);
    expect(bulkInputSchema.safeParse({ ids: [], change: { field: "status", value: "in_review" } }).success).toBe(false);
    expect(bulkInputSchema.safeParse({ ids: [id, id], change: { field: "status", value: "in_review" } }).success).toBe(false);
    expect(bulkInputSchema.safeParse({ ids: Array.from({ length: BULK_LIMIT + 1 }, () => randomUUID()), change: { field: "delete" } }).success).toBe(false);
    expect(bulkInputSchema.safeParse({ ids: [id], change: { field: "dueDate", value: "2026-02-30" } }).success).toBe(false);
    expect(bulkInputSchema.safeParse({ ids: [id], change: { field: "dueDate", value: null } }).success).toBe(true);
    expect(bulkInputSchema.safeParse({ ids: [id], change: { field: "title", value: "x" } }).success).toBe(false);
    expect(bulkInputSchema.safeParse({ ids: ["not-a-uuid"], change: { field: "delete" } }).success).toBe(false);
  });
});

describe("calendar query (under RLS)", () => {
  const all = { view: "all", status: "all", priority: undefined, q: "", label: undefined } as const;

  it("holds only the person's workspace's tasks in the range, earliest first", async () => {
    const { rows, capped } = await as("manager", (tx) => listCalendarTasks(tx, wsA, U.manager, all, { start: "2026-11-16", end: "2026-11-30" }));
    expect(capped).toBe(false);
    expect(rows.map((r) => r.title)).toEqual(["Emp2's", "Unassigned"]);
    expect(rows.some((r) => r.title === "B's")).toBe(false);
  });

  it("another workspace's member sees nothing of workspace A", async () => {
    const { rows } = await as("outsider", (tx) => listCalendarTasks(tx, wsA, U.outsider, all, { start: "2026-01-01", end: "2027-12-31" }));
    expect(rows).toEqual([]);
  });

  it("applies the view filter", async () => {
    const { rows } = await as("emp", (tx) =>
      listCalendarTasks(tx, wsA, U.emp, { ...all, view: "mine" }, { start: "2026-11-01", end: "2026-12-31" }));
    expect(rows.every((r) => r.assigneeId === U.emp)).toBe(true);
    // Emp2's was reassigned to the employee by the owner; employees can't take tasks themselves (0013).
    expect(rows.map((r) => r.title).sort()).toEqual(["Emp2's"]);
  });
});
