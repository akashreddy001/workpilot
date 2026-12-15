import { randomUUID } from "node:crypto";

import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { db } from "@/db";
import { withRls } from "@/db/rls";
import { projects, tasks, workspaceMembers, workspaces } from "@/db/schema";
import type { SessionUser } from "@/lib/auth/dal";
import type { Actor } from "@/lib/auth/permissions";
import { todayIso } from "@/lib/dashboard/logic";
import { exportMembers } from "@/lib/people/queries";

import { weekOf } from "./board";
import { reviewTask, setTaskStatus } from "./mutations";
import { exportTasks, listBoardTasks, listWeekTasks } from "./queries";

// Board, My week and CSV export queries, under RLS, with a second workspace
// to prove isolation.

type Who = "owner" | "emp" | "emp2" | "outsider";
const ids = { owner: randomUUID(), emp: randomUUID(), emp2: randomUUID(), outsider: randomUUID() } as Record<Who, string>;
let ws = "";
let wsOther = "";
let projectId = "";
const session = (w: Who): SessionUser => ({ id: ids[w], email: null, claims: { sub: ids[w], role: "authenticated" } });
const as = <T>(w: Who, fn: Parameters<typeof withRls<T>>[1]) => withRls(session(w), fn);
const DAY = 86_400_000;
const day = (n: number) => new Date(Date.now() + n * DAY).toISOString().slice(0, 10);

async function task(title: string, o: { status?: string; assignee?: string | null; due?: string | null; completedAt?: Date | null; project?: string } = {}) {
  const [t] = await db
    .insert(tasks)
    .values({
      projectId: o.project ?? projectId,
      title,
      status: (o.status ?? "todo") as "todo",
      assigneeId: o.assignee === undefined ? ids.emp : o.assignee,
      reporterId: ids.owner,
      dueDate: o.due ?? null,
      completedAt: o.completedAt ?? null,
    })
    .returning({ id: tasks.id });
  return t.id;
}

beforeAll(async () => {
  for (const w of Object.keys(ids) as Who[]) {
    await db.execute(sql`insert into auth.users (instance_id, id, aud, role, email, raw_user_meta_data, created_at, updated_at)
      values ('00000000-0000-0000-0000-000000000000', ${ids[w]}, 'authenticated', 'authenticated',
              ${`s5-${w}-${ids[w].slice(0, 8)}@itest.workpilot.test`}, ${JSON.stringify({ name: `=cmd ${w}` })}::jsonb, now(), now())`);
  }
  const suffix = ids.owner.slice(0, 8);
  [{ id: ws }] = await db.insert(workspaces).values({ name: "S5 itest", slug: `s5-itest-${suffix}` }).returning({ id: workspaces.id });
  [{ id: wsOther }] = await db.insert(workspaces).values({ name: "S5 other", slug: `s5-itest-o-${suffix}` }).returning({ id: workspaces.id });
  await db.insert(workspaceMembers).values([
    { workspaceId: ws, userId: ids.owner, role: "owner" },
    { workspaceId: ws, userId: ids.emp, role: "member" },
    { workspaceId: ws, userId: ids.emp2, role: "member" },
    { workspaceId: wsOther, userId: ids.outsider, role: "owner" },
  ]);
  [{ id: projectId }] = await db.insert(projects).values({ workspaceId: ws, key: "BRD", name: "Board" }).returning({ id: projects.id });
  const [{ id: otherProject }] = await db.insert(projects).values({ workspaceId: wsOther, key: "OTH", name: "Other" }).returning({ id: projects.id });
  await db.insert(tasks).values({ projectId: otherProject, title: "Other workspace task", reporterId: ids.outsider, assigneeId: ids.outsider });
});

afterAll(async () => {
  if (ws) await db.delete(workspaces).where(eq(workspaces.id, ws));
  if (wsOther) await db.delete(workspaces).where(eq(workspaces.id, wsOther));
  await db.execute(sql`delete from auth.users where id in (${ids.owner}, ${ids.emp}, ${ids.emp2}, ${ids.outsider})`);
});

describe("board", () => {
  it("groups by status, counts every column, leaves cancelled off", async () => {
    await task("A todo");
    await task("B in progress", { status: "in_progress" });
    await task("C review", { status: "in_review", assignee: ids.emp2 });
    await task("D done", { status: "done", completedAt: new Date() });
    await task("E cancelled", { status: "cancelled" });
    const b = await as("owner", (tx) => listBoardTasks(tx, ws, ids.owner, { view: "all", priority: undefined, q: "" }));
    expect(b.counts).toEqual({ todo: 1, in_progress: 1, in_review: 1, done: 1 });
    // An employee's board holds only their own tasks (phase 3), even on "all".
    const empAll = await as("emp", (tx) => listBoardTasks(tx, ws, ids.emp, { view: "all", priority: undefined, q: "" }));
    expect(Object.values(empAll.columns).flat().some((c) => c.title === "C review")).toBe(false);
    expect(b.columns.in_review[0].title).toBe("C review");
    expect(Object.values(b.columns).flat().some((c) => c.title === "E cancelled")).toBe(false);
    // "mine" view
    const mine = await as("emp", (tx) => listBoardTasks(tx, ws, ids.emp, { view: "mine", priority: undefined, q: "" }));
    expect(mine.counts.in_review).toBe(0);
  });

  it("limits cards per column but reports the full count", async () => {
    for (let i = 0; i < 55; i++) await task(`Bulk ${i}`, { assignee: null });
    const b = await as("owner", (tx) => listBoardTasks(tx, ws, ids.owner, { view: "unassigned", priority: undefined, q: "" }));
    expect(b.columns.todo).toHaveLength(50);
    expect(b.counts.todo).toBe(55);
  });

  it("search applies on the board", async () => {
    const b = await as("owner", (tx) => listBoardTasks(tx, ws, ids.owner, { view: "all", priority: undefined, q: "review" }));
    expect(Object.values(b.columns).flat().map((c) => c.title)).toEqual(["C review"]);
  });

  it("a move is refused for someone who can't change the task (same rule as the task page)", async () => {
    const [{ id }] = await db.select({ id: tasks.id }).from(tasks).where(eq(tasks.title, "C review"));
    const emp: Actor = { userId: ids.emp, role: "member" };
    await expect(as("emp", (tx) => setTaskStatus(tx, emp, ws, id, "in_progress"))).rejects.toThrow();
    // The assignee can't move their own task to Done: submitting is theirs, approving isn't.
    const emp2: Actor = { userId: ids.emp2, role: "member" };
    await expect(as("emp2", (tx) => setTaskStatus(tx, emp2, ws, id, "done"))).rejects.toThrow(/approve your own task/);
    // Nor take it back: submitted work is locked until a reviewer responds (0024).
    await expect(as("emp2", (tx) => setTaskStatus(tx, emp2, ws, id, "in_progress"))).rejects.toThrow(/locked/);
    const owner: Actor = { userId: ids.owner, role: "owner" };
    // Nobody drops it on Done, not even the owner: it's completed by approving it (0015).
    await expect(as("owner", (tx) => setTaskStatus(tx, owner, ws, id, "done"))).rejects.toThrow(/approving/);
    await as("owner", (tx) => reviewTask(tx, owner, ws, id, "approved", null));
    const [row] = await db.select({ status: tasks.status, completedAt: tasks.completedAt }).from(tasks).where(eq(tasks.id, id));
    expect(row.status).toBe("done");
    expect(row.completedAt).not.toBeNull();
  });

  it("another workspace sees nothing of this board", async () => {
    const b = await as("outsider", (tx) => listBoardTasks(tx, ws, ids.outsider, { view: "all", priority: undefined, q: "" }));
    expect(Object.values(b.counts).reduce((a, n) => a + n, 0)).toBe(0);
  });
});

describe("my week", () => {
  it("shows my open tasks by day, overdue separately, and what I finished", async () => {
    const today = todayIso();
    const week = weekOf(today, today);
    const inWeek = week.days.find((d) => d >= today)!;
    await task("Due in week", { due: inWeek });
    await task("Way overdue", { due: day(-30) });
    await task("Someone else's", { due: inWeek, assignee: ids.emp2 });
    await task("Done this week", { status: "done", due: inWeek, completedAt: new Date() });
    await task("Next month", { due: day(40) });

    const w = await as("emp", (tx) => listWeekTasks(tx, ws, ids.emp, week, today));
    const due = Object.values(w.byDay).flat().map((t) => t.title);
    expect(due).toContain("Due in week");
    expect(due).not.toContain("Someone else's");
    expect(due).not.toContain("Done this week");
    expect(due).not.toContain("Next month");
    expect(w.overdue.map((t) => t.title)).toContain("Way overdue");
    expect(w.doneThisWeek).toBeGreaterThanOrEqual(1);

    // A past week shows no "overdue" section.
    const past = weekOf(day(-60), today);
    const p = await as("emp", (tx) => listWeekTasks(tx, ws, ids.emp, past, today));
    expect(p.overdue).toHaveLength(0);
  });
});

describe("csv export queries", () => {
  it("export only includes this workspace's tasks and people", async () => {
    const t = await as("owner", (tx) => exportTasks(tx, ws));
    expect(t.length).toBeGreaterThan(60);
    expect(t.some((r) => r.title === "Other workspace task")).toBe(false);
    expect(t[0].key).toMatch(/^BRD-\d+$/);
    const m = await as("owner", (tx) => exportMembers(tx, ws));
    expect(m).toHaveLength(3);
    // and another workspace's owner gets nothing from ours
    expect(await as("outsider", (tx) => exportTasks(tx, ws))).toHaveLength(0);
    expect(await as("outsider", (tx) => exportMembers(tx, ws))).toHaveLength(0);
  });
});
