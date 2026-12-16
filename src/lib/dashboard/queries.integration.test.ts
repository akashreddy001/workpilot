import { randomUUID } from "node:crypto";

import { and, eq, inArray, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { db } from "@/db";
import { withRls } from "@/db/rls";
import {
  departments,
  projects,
  taskComments,
  tasks,
  workspaceInvites,
  workspaceMembers,
  workspaces,
} from "@/db/schema";
import type { SessionUser } from "@/lib/auth/dal";

import {
  countPendingInvites,
  getProjectHealth,
  getWorkspaceOverview,
} from "./queries";
import { getProgress, lastComments, listMine, listOpenWork, listTeamLate, listUnassigned } from "./today-queries";

// Dashboard queries against the real database, run as each user via withRls.

const TODAY = "2026-11-18";
const tag = randomUUID().slice(0, 8);
const U = {
  owner: randomUUID(),
  manager: randomUUID(),
  employee: randomUUID(),
  employee2: randomUUID(),
  outsider: randomUUID(), // owner of workspace B
};
let wsA = "";
let wsB = "";

const asUser = (id: string): SessionUser => ({
  id,
  email: `${id}@itest.workpilot.test`,
  claims: { sub: id, role: "authenticated", aud: "authenticated" },
});

beforeAll(async () => {
  for (const [name, id] of Object.entries(U)) {
    await db.execute(sql`
      insert into auth.users (instance_id, id, aud, role, email, raw_user_meta_data, created_at, updated_at)
      values ('00000000-0000-0000-0000-000000000000', ${id}, 'authenticated', 'authenticated',
              ${`${id}@itest.workpilot.test`}, ${JSON.stringify({ name: `Itest ${name}` })}::jsonb, now(), now())`);
  }
  const [a] = await db.insert(workspaces).values({ name: "Dash A", slug: `dash-a-${tag}` }).returning();
  const [b] = await db.insert(workspaces).values({ name: "Dash B", slug: `dash-b-${tag}` }).returning();
  wsA = a.id;
  wsB = b.id;
  await db.insert(workspaceMembers).values([
    { workspaceId: wsA, userId: U.owner, role: "owner" },
    { workspaceId: wsA, userId: U.manager, role: "manager" },
    { workspaceId: wsA, userId: U.employee, role: "member" },
    { workspaceId: wsA, userId: U.employee2, role: "member", status: "suspended" },
    { workspaceId: wsB, userId: U.outsider, role: "owner" },
  ]);

  // Phase 3: the manager and the employee work in Delivery, which owns WEB and OPS.
  const [dept] = await db.insert(departments).values({ workspaceId: wsA, name: "Delivery" }).returning({ id: departments.id });
  await db.update(workspaceMembers).set({ departmentId: dept.id }).where(and(eq(workspaceMembers.workspaceId, wsA), inArray(workspaceMembers.userId, [U.manager, U.employee])));
  const [web] = await db
    .insert(projects)
    .values({ workspaceId: wsA, key: "WEB", name: "Website", ownerId: U.manager, dueDate: "2026-12-01", departmentId: dept.id })
    .returning();
  const [ops] = await db
    .insert(projects)
    .values({ workspaceId: wsA, key: "OPS", name: "Ops", status: "on_hold", departmentId: dept.id })
    .returning();
  await db.insert(projects).values({ workspaceId: wsA, key: "OLD", name: "Old", status: "completed" });
  const [secret] = await db
    .insert(projects)
    .values({ workspaceId: wsB, key: "SEC", name: "Secret B" })
    .returning();

  const [mine] = await db
    .insert(tasks)
    .values([
      { projectId: web.id, title: "Mine overdue", assigneeId: U.employee, reporterId: U.manager, dueDate: "2026-11-10", priority: "high" },
      { projectId: web.id, title: "Mine this week", assigneeId: U.employee, reporterId: U.manager, dueDate: "2026-11-20" },
      { projectId: web.id, title: "Mine done", assigneeId: U.employee, status: "done", dueDate: "2026-11-01" },
      { projectId: web.id, title: "Unassigned", reporterId: U.manager, dueDate: "2026-11-30" },
      { projectId: web.id, title: "Cancelled", status: "cancelled" },
      { projectId: ops.id, title: "Manager's", assigneeId: U.manager, status: "in_progress" },
      { projectId: secret.id, title: "B overdue", assigneeId: U.outsider, dueDate: "2026-01-01" },
    ])
    .returning({ id: tasks.id });

  await db.insert(taskComments).values([
    { taskId: mine.id, authorId: U.manager, body: "How's it going?" },
    { taskId: mine.id, authorId: U.employee, body: "My own note" },
  ]);
  // On its own, so it's the newest.
  await db.insert(taskComments).values({ taskId: mine.id, authorId: U.owner, body: `Thanks <@${U.employee}>, nearly there` });
  await db.insert(workspaceInvites).values({
    workspaceId: wsA,
    email: `invitee-${tag}@workpilot.test`,
    tokenHash: "a".repeat(63) + "1",
    invitedBy: U.owner,
    expiresAt: new Date(Date.now() + 7 * 86_400_000),
  });
});

afterAll(async () => {
  await db.delete(workspaces).where(inArray(workspaces.id, [wsA, wsB].filter(Boolean)));
  await db.execute(sql`delete from auth.users where id in ${sql.raw(`('${Object.values(U).join("','")}')`)}`);
});

describe("dashboard queries (as each role, under RLS)", () => {
  it("workspace overview counts only workspace A", async () => {
    const o = await withRls(asUser(U.owner), (tx) => getWorkspaceOverview(tx, wsA, TODAY));
    expect(o.members).toEqual({ active: 3, suspended: 1 });
    expect(o.projects).toEqual({ active: 1, onHold: 1, completed: 1 });
    expect(o.tasks.open).toBe(4); // B's task is never counted
    expect(o.tasks.done).toBe(1);
    expect(o.tasks.overdue).toBe(1);
    expect(o.tasks.unassigned).toBe(1);
    expect(o.tasks.byStatus.cancelled).toBe(1);
  });

  it("asking for workspace B as a member of A returns nothing", async () => {
    const o = await withRls(asUser(U.owner), (tx) => getWorkspaceOverview(tx, wsB, TODAY));
    expect(o.tasks.open).toBe(0);
    expect(o.projects.active).toBe(0);
    expect(o.members.active).toBe(0);
  });

  it("pending invites: admins see them, employees get 0 from RLS", async () => {
    expect(await withRls(asUser(U.owner), (tx) => countPendingInvites(tx, wsA))).toBe(1);
    expect(await withRls(asUser(U.employee), (tx) => countPendingInvites(tx, wsA))).toBe(0);
  });

  it("project health, active and on-hold only, with progress counts", async () => {
    const rows = await withRls(asUser(U.manager), (tx) => getProjectHealth(tx, wsA, TODAY));
    expect(rows.map((r) => r.key)).toEqual(["WEB", "OPS"]); // due date first, completed excluded
    const web = rows[0];
    expect(web).toMatchObject({ total: 5, done: 1, cancelled: 1, overdue: 1, ownerName: "Itest manager" });
  });

  it("project health filtered to the manager's own projects", async () => {
    const rows = await withRls(asUser(U.manager), (tx) => getProjectHealth(tx, wsA, TODAY, { ownerId: U.manager }));
    expect(rows.map((r) => r.key)).toEqual(["WEB"]);
  });

  it("my tasks and unassigned work on Today", async () => {
    const mine = await withRls(asUser(U.employee), (tx) => listMine(tx, wsA, U.employee));
    expect(mine.tasks.map((t) => t.title)).toEqual(["Mine overdue", "Mine this week"]); // done excluded, due date order
    expect(mine.total).toBe(2);
    // Employees don't see unassigned tasks (phase 3); the department's manager does.
    expect((await withRls(asUser(U.employee), (tx) => listUnassigned(tx, wsA))).tasks).toEqual([]);
    expect((await withRls(asUser(U.manager), (tx) => listUnassigned(tx, wsA))).tasks.map((t) => t.title)).toEqual(["Unassigned"]);
  });

  it("the team's late work never includes another workspace's tasks", async () => {
    const late = await withRls(asUser(U.owner), (tx) => listTeamLate(tx, wsA, U.owner, TODAY));
    expect(late.tasks.map((t) => t.title)).toEqual(["Mine overdue"]);
    expect((await withRls(asUser(U.owner), (tx) => listTeamLate(tx, wsB, U.owner, TODAY))).tasks).toEqual([]);
  });

  it("an employee's progress counts only their own tasks", async () => {
    const p = await withRls(asUser(U.employee), (tx) => getProgress(tx, wsA, U.employee));
    expect(p.byStatus).toEqual({ todo: 2, in_progress: 0, in_review: 0, done: 1, cancelled: 0 });
    expect(p.days.map((d) => [d.day, d.open]).sort()).toEqual([["2026-11-10", 1], ["2026-11-20", 1]]);
  });

  it("open work by person: active members only, busiest first", async () => {
    const all = await withRls(asUser(U.owner), (tx) => listOpenWork(tx, wsA, U.owner, false));
    expect(all.map((r) => [r.name, r.open])).toEqual([["Itest employee", 2], ["Itest manager", 1]]);
    const dept = await withRls(asUser(U.manager), (tx) => listOpenWork(tx, wsA, U.manager, true));
    expect(dept.map((r) => [r.name, r.open])).toEqual([["Itest employee", 2], ["Itest manager", 1]]);
  });

  it("the last comment on a task, with mentions as names", async () => {
    const { tasks: [task] } = await withRls(asUser(U.employee), (tx) => listMine(tx, wsA, U.employee));
    const last = await withRls(asUser(U.employee), (tx) => lastComments(tx, [task.id]));
    // Mentions are shown as "@Name", never as the stored <@id> token.
    expect(last[task.id]).toEqual({ authorId: U.owner, author: "Itest owner", text: "Thanks @Itest employee, nearly there" });
    expect(await withRls(asUser(U.outsider), (tx) => lastComments(tx, [task.id]))).toEqual({});
  });

  it("a suspended member's queries see nothing", async () => {
    const o = await withRls(asUser(U.employee2), (tx) => getWorkspaceOverview(tx, wsA, TODAY));
    expect(o.tasks.open).toBe(0);
    expect(o.members.active).toBe(0);
  });
});
