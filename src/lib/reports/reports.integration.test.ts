// Stage 10: report queries against the development database, as real users
// under RLS. Creates two throwaway workspaces (reports-a/b-<tag>) and users
// (…@itest.workpilot.test) with known tasks, and removes them afterwards.
import { randomUUID } from "node:crypto";

import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { db } from "@/db";
import { withRls } from "@/db/rls";
import { departments, projects, tasks, workspaceMembers, workspaces } from "@/db/schema";
import type { SessionUser } from "@/lib/auth/dal";
import { todayIso } from "@/lib/dashboard/logic";

import { addDays, mondayOf, periodStart, type ReportQuery } from "./logic";
import {
  getCompletionTrend,
  getProjectProgress,
  getReportFilterOptions,
  getReportSummary,
  getWorkloadReport,
  listOverdueTasks,
} from "./queries";

const tag = randomUUID().slice(0, 8);
// "mgr" (Mia) is an admin here: workspace-wide reports. "lead" is the Design department's manager (phase 3).
const U = { mgr: randomUUID(), design: randomUUID(), sales: randomUUID(), idle: randomUUID(), bOwner: randomUUID(), lead: randomUUID() };
type Who = keyof typeof U;
let wsA = "";
let wsB = "";
let deptDesign = "";
let deptSales = "";
let projWeb = "";
let projApp = "";

const today = todayIso();
const from = periodStart(today, "8w");
const all: ReportQuery = { period: "8w" };
const session = (id: string): SessionUser => ({
  id, email: `${id}@itest.workpilot.test`, claims: { sub: id, role: "authenticated", aud: "authenticated" },
});
const as = <T>(k: Who, fn: Parameters<typeof withRls<T>>[1]) => withRls(session(U[k]), fn);
const daysAgo = (d: number) => new Date(Date.now() - d * 86_400_000);

beforeAll(async () => {
  const names: Record<Who, string> = { mgr: "Mia Manager", design: "Dina Design", sales: "Sam Sales", idle: "Ivy Idle", bOwner: "Bo Other", lead: "Dee Designlead" };
  for (const k of Object.keys(U) as Who[]) {
    await db.execute(sql`
      insert into auth.users (instance_id, id, aud, role, email, raw_user_meta_data, created_at, updated_at)
      values ('00000000-0000-0000-0000-000000000000', ${U[k]}, 'authenticated', 'authenticated',
              ${`${U[k]}@itest.workpilot.test`}, ${JSON.stringify({ name: names[k] })}::jsonb, now(), now())`);
  }
  [{ id: wsA }] = await db.insert(workspaces).values({ name: "Reports A", slug: `reports-a-${tag}` }).returning({ id: workspaces.id });
  [{ id: wsB }] = await db.insert(workspaces).values({ name: "Reports B", slug: `reports-b-${tag}` }).returning({ id: workspaces.id });
  [{ id: deptDesign }] = await db.insert(departments).values({ workspaceId: wsA, name: "Design" }).returning({ id: departments.id });
  [{ id: deptSales }] = await db.insert(departments).values({ workspaceId: wsA, name: "Sales" }).returning({ id: departments.id });
  await db.insert(workspaceMembers).values([
    { workspaceId: wsA, userId: U.mgr, role: "admin" },
    { workspaceId: wsA, userId: U.lead, role: "manager", departmentId: deptDesign },
    { workspaceId: wsA, userId: U.design, role: "member", departmentId: deptDesign },
    { workspaceId: wsA, userId: U.sales, role: "member", departmentId: deptSales },
    { workspaceId: wsA, userId: U.idle, role: "member", departmentId: deptDesign },
    { workspaceId: wsB, userId: U.bOwner, role: "owner" },
  ]);
  [{ id: projWeb }] = await db.insert(projects).values({ workspaceId: wsA, key: "WEB", name: "Website", departmentId: deptDesign }).returning({ id: projects.id });
  [{ id: projApp }] = await db.insert(projects).values({ workspaceId: wsA, key: "APP", name: "App", status: "on_hold" }).returning({ id: projects.id });
  const [{ id: projB }] = await db.insert(projects).values({ workspaceId: wsB, key: "B", name: "B project" }).returning({ id: projects.id });

  await db.insert(tasks).values([
    // Website: design has 1 overdue + 1 due soon; sales has 1 done this week, 1 done 3 weeks ago.
    { projectId: projWeb, title: "Late design", assigneeId: U.design, dueDate: addDays(today, -5), priority: "high" },
    { projectId: projWeb, title: "Older late design", assigneeId: U.design, dueDate: addDays(today, -9) },
    { projectId: projWeb, title: "Soon design", assigneeId: U.design, dueDate: addDays(today, 3) },
    { projectId: projWeb, title: "Done now", assigneeId: U.sales, status: "done", completedAt: new Date() },
    { projectId: projWeb, title: "Done earlier", assigneeId: U.sales, status: "done", completedAt: daysAgo(21) },
    { projectId: projWeb, title: "Done long ago", assigneeId: U.sales, status: "done", completedAt: daysAgo(200) },
    { projectId: projWeb, title: "Cancelled", assigneeId: U.sales, status: "cancelled" },
    // App: one unassigned overdue, one sales task far in the future.
    { projectId: projApp, title: "Unassigned late", dueDate: addDays(today, -1) },
    { projectId: projApp, title: "Sales later", assigneeId: U.sales, dueDate: addDays(today, 30) },
    // Workspace B: must never show up in A's reports.
    { projectId: projB, title: "B secret", assigneeId: U.bOwner, dueDate: addDays(today, -2) },
  ]);
});

afterAll(async () => {
  await db.execute(sql`delete from public.workspaces where id in (${wsA}::uuid, ${wsB}::uuid)`);
  for (const id of Object.values(U)) await db.execute(sql`delete from auth.users where id = ${id}::uuid`);
});

describe("report queries", () => {
  it("a department manager's reports cover only their department (phase 3)", async () => {
    // Design owns the Website project; the App project has no department.
    expect(await as("lead", (tx) => getReportSummary(tx, wsA, today, from, all))).toEqual({
      open: 3, overdue: 2, dueThisWeek: 1, unassigned: 0, completed: 2,
    });
    const people = (await as("lead", (tx) => getWorkloadReport(tx, wsA, today, from, all))).map((r) => r.name);
    expect(people).toEqual(expect.arrayContaining(["Dina Design", "Ivy Idle", "Dee Designlead"]));
    expect(people).not.toContain("Sam Sales"); // another department
    expect((await as("lead", (tx) => getProjectProgress(tx, wsA, today, all))).map((p) => p.key)).toEqual(["WEB"]);
    expect((await as("lead", (tx) => listOverdueTasks(tx, wsA, today, all))).rows.map((r) => r.title).sort()).toEqual(["Late design", "Older late design"]);
  });

  it("summary counts the whole workspace", async () => {
    expect(await as("mgr", (tx) => getReportSummary(tx, wsA, today, from, all))).toEqual({
      open: 5, overdue: 3, dueThisWeek: 1, unassigned: 1, completed: 2,
    });
  });

  it("workload lists every active member, busiest first, including people with nothing", async () => {
    const rows = await as("mgr", (tx) => getWorkloadReport(tx, wsA, today, from, all));
    expect(rows.map((r) => [r.name, r.open, r.overdue, r.dueThisWeek, r.completed])).toEqual([
      ["Dina Design", 3, 2, 1, 0],
      ["Sam Sales", 1, 0, 0, 2],
      ["Dee Designlead", 0, 0, 0, 0],
      ["Ivy Idle", 0, 0, 0, 0],
      ["Mia Manager", 0, 0, 0, 0],
    ]);
    expect(rows.find((r) => r.name === "Dina Design")?.department).toBe("Design");
  });

  it("department filter limits both the people and the tasks", async () => {
    const q: ReportQuery = { ...all, department: deptDesign };
    const rows = await as("mgr", (tx) => getWorkloadReport(tx, wsA, today, from, q));
    expect(rows.map((r) => r.name)).toEqual(["Dina Design", "Dee Designlead", "Ivy Idle"]);
    // Unassigned and Sales tasks drop out of the summary.
    expect(await as("mgr", (tx) => getReportSummary(tx, wsA, today, from, q))).toEqual({
      open: 3, overdue: 2, dueThisWeek: 1, unassigned: 0, completed: 0,
    });
  });

  it("project filter limits the tasks; the workload still lists everyone", async () => {
    const q: ReportQuery = { ...all, project: projApp };
    expect((await as("mgr", (tx) => getReportSummary(tx, wsA, today, from, q))).open).toBe(2);
    const rows = await as("mgr", (tx) => getWorkloadReport(tx, wsA, today, from, q));
    expect(rows).toHaveLength(5);
    expect(rows.find((r) => r.name === "Sam Sales")?.open).toBe(1);
  });

  it("completions per week, by the Monday of the week they were finished (old ones outside the period left out)", async () => {
    const trend = await as("mgr", (tx) => getCompletionTrend(tx, wsA, from, all));
    const total = trend.reduce((s, w) => s + w.count, 0);
    expect(total).toBe(2);
    expect(trend.map((w) => w.week)).toContain(mondayOf(today));
    expect(trend.every((w) => w.week === mondayOf(w.week))).toBe(true);
  });

  it("project progress: active and on-hold projects with done, cancelled and overdue counts", async () => {
    const rows = await as("mgr", (tx) => getProjectProgress(tx, wsA, today, all));
    const web = rows.find((r) => r.key === "WEB");
    expect(web).toMatchObject({ total: 7, done: 3, cancelled: 1, overdue: 2, status: "active" });
    expect(rows.find((r) => r.key === "APP")).toMatchObject({ total: 2, overdue: 1, status: "on_hold" });
  });

  it("overdue list: oldest due date first, with the total", async () => {
    const { rows, total } = await as("mgr", (tx) => listOverdueTasks(tx, wsA, today, all));
    expect(total).toBe(3);
    expect(rows.map((r) => r.title)).toEqual(["Older late design", "Late design", "Unassigned late"]);
    expect(rows[0]).toMatchObject({ projectKey: "WEB", assigneeName: "Dina Design" });
    const limited = await as("mgr", (tx) => listOverdueTasks(tx, wsA, today, all, 1));
    expect(limited).toMatchObject({ total: 3 });
    expect(limited.rows).toHaveLength(1);
  });

  it("filter options list this workspace's projects and departments only", async () => {
    const opts = await as("mgr", (tx) => getReportFilterOptions(tx, wsA));
    expect(opts.projects.map((p) => p.key).sort()).toEqual(["APP", "WEB"]);
    expect(opts.departments.map((d) => d.name)).toEqual(["Design", "Sales"]);
  });
});

describe("workspace isolation", () => {
  it("a member of another workspace gets nothing back, even when asking for this workspace's id", async () => {
    expect(await as("bOwner", (tx) => getReportSummary(tx, wsA, today, from, all))).toEqual({
      open: 0, overdue: 0, dueThisWeek: 0, unassigned: 0, completed: 0,
    });
    expect(await as("bOwner", (tx) => getWorkloadReport(tx, wsA, today, from, all))).toEqual([]);
    expect(await as("bOwner", (tx) => getProjectProgress(tx, wsA, today, all))).toEqual([]);
    expect((await as("bOwner", (tx) => listOverdueTasks(tx, wsA, today, all))).total).toBe(0);
    expect(await as("bOwner", (tx) => getReportFilterOptions(tx, wsA))).toEqual({ projects: [], departments: [] });
  });

  it("this workspace's reports never include the other workspace's tasks", async () => {
    const { rows } = await as("mgr", (tx) => listOverdueTasks(tx, wsA, today, all));
    expect(rows.map((r) => r.title)).not.toContain("B secret");
    // Even a filter pointing at a project in another workspace finds nothing.
    const [{ id: projB }] = await db.execute<{ id: string }>(sql`select id from public.projects where workspace_id = ${wsB}::uuid`);
    expect((await as("mgr", (tx) => getReportSummary(tx, wsA, today, from, { ...all, project: projB }))).open).toBe(0);
  });
});
