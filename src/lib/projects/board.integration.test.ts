import { randomUUID } from "node:crypto";

import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { db } from "@/db";
import { withRls } from "@/db/rls";
import { departments, projects, tasks, workspaceMembers, workspaces } from "@/db/schema";
import type { SessionUser } from "@/lib/auth/dal";
import type { Actor, Role } from "@/lib/auth/permissions";
import { todayIso } from "@/lib/dashboard/logic";
import { addDays } from "@/lib/dashboard/today";
import { search } from "@/lib/search/queries";
import { canCreateAnyTask, listCreateOptions } from "@/lib/tasks/create-options";

import { listPersonWork, listProjectWork, listWorkload, projectCardExtras } from "./board";

// Projects, Team, quick create and search, as each person sees them (RLS).
// Invented people only.
const tag = randomUUID().slice(0, 8);
const U = { owner: randomUUID(), mgr: randomUUID(), idleMgr: randomUUID(), emp: randomUUID(), other: randomUUID(), stranger: randomUUID() };
type Who = keyof typeof U;
const ROLE: Record<Who, Role> = { owner: "owner", mgr: "manager", idleMgr: "manager", emp: "member", other: "member", stranger: "owner" };
const today = todayIso();
let ws = "";
let elsewhere = "";
let portal = "";
let records = "";
let shared = "";
const actor = (w: Who): Actor => ({ userId: U[w], role: ROLE[w] });
const as = <T>(w: Who, fn: Parameters<typeof withRls<T>>[1]) =>
  withRls({ id: U[w], email: `${U[w]}@itest.workpilot.test`, claims: { sub: U[w], role: "authenticated" } } satisfies SessionUser, fn);
const titles = (g: { tasks: { title: string }[] }) => g.tasks.map((t) => t.title);

beforeAll(async () => {
  for (const w of Object.keys(U) as Who[]) {
    await db.execute(sql`insert into auth.users (instance_id, id, aud, role, email, raw_user_meta_data, created_at, updated_at)
      values ('00000000-0000-0000-0000-000000000000', ${U[w]}, 'authenticated', 'authenticated', ${`${U[w]}@itest.workpilot.test`}, ${JSON.stringify({ name: `Test ${w}` })}::jsonb, now(), now())`);
  }
  [{ id: ws }] = await db.insert(workspaces).values({ name: "Board itest", slug: `board-itest-${tag}` }).returning({ id: workspaces.id });
  [{ id: elsewhere }] = await db.insert(workspaces).values({ name: "Board itest 2", slug: `board-itest2-${tag}` }).returning({ id: workspaces.id });
  const [clients, scanning, empty] = await db.insert(departments).values(["Clients", "Scanning", "Empty"].map((name) => ({ workspaceId: ws, name }))).returning({ id: departments.id });
  const dept: Partial<Record<Who, string>> = { mgr: clients.id, emp: clients.id, other: scanning.id, idleMgr: empty.id };
  await db.insert(workspaceMembers).values(
    (Object.keys(U) as Who[]).map((w) => ({ workspaceId: w === "stranger" ? elsewhere : ws, userId: U[w], role: ROLE[w], departmentId: dept[w] ?? null })),
  );
  [{ id: portal }, { id: records }, { id: shared }] = await db
    .insert(projects)
    .values([
      { workspaceId: ws, key: "ONB", name: "Client portal", departmentId: clients.id },
      { workspaceId: ws, key: "SCAN", name: "Hospital records", departmentId: scanning.id },
      { workspaceId: ws, key: "SHR", name: "Shared study", departmentId: scanning.id },
    ])
    .returning({ id: projects.id });
  await db.execute(sql`insert into public.project_access (project_id, user_id, workspace_id) values (${shared}, ${U.mgr}, ${ws})`);
  const t = (projectId: string, title: string, assigneeId: string | null, status: "todo" | "in_progress" | "in_review" | "done" | "cancelled", due: number | null = null) => ({
    projectId, title, assigneeId, status, reporterId: U.owner, dueDate: due === null ? null : addDays(today, due), completedAt: status === "done" ? new Date() : null,
  });
  await db.insert(tasks).values([
    t(portal, "Later step", U.emp, "todo", 9),
    t(portal, "Late step", U.emp, "in_progress", -2),
    t(portal, "Submitted late", U.emp, "in_review", -1),
    t(portal, "Manager's own", U.mgr, "in_review", 2),
    t(portal, "Finished", U.emp, "done"),
    t(portal, "Dropped 100%", U.emp, "cancelled"),
    t(records, "Scan the boxes", U.other, "in_review", 1),
    t(shared, "Read the study", U.other, "in_review", 1),
  ]);
});

afterAll(async () => {
  for (const id of [ws, elsewhere]) if (id) await db.delete(workspaces).where(eq(workspaces.id, id));
  await db.execute(sql`delete from auth.users where id in ${sql.raw(`('${Object.values(U).join("','")}')`)}`);
});

describe("a project's work", () => {
  it("is grouped by status; only work you may decide on is reviewable", async () => {
    const own = await as("owner", (tx) => listProjectWork(tx, ws, portal));
    expect([own.todo.total, own.in_progress.total, own.in_review.total, own.done.total, own.cancelled.total]).toEqual([1, 1, 2, 1, 1]);
    expect(own.reviewable).toHaveLength(2);
    const mgr = await as("mgr", (tx) => listProjectWork(tx, ws, portal));
    expect(mgr.in_review.total).toBe(2);
    expect(mgr.in_review.tasks.filter((t) => mgr.reviewable.includes(t.id)).map((t) => t.title)).toEqual(["Submitted late"]); // never their own
    // Shared with them by another department: they see it, but don't review it.
    const seen = await as("mgr", (tx) => listProjectWork(tx, ws, shared));
    expect(titles(seen.in_review)).toEqual(["Read the study"]);
    expect(seen.reviewable).toEqual([]);
  });

  it("employees get only their own tasks; other workspaces get nothing", async () => {
    const emp = await as("emp", (tx) => listProjectWork(tx, ws, portal));
    expect(titles(emp.in_review)).toEqual(["Submitted late"]);
    expect(emp.reviewable).toEqual([]);
    expect((await as("emp", (tx) => listProjectWork(tx, ws, records))).in_review.total).toBe(0);
    expect((await as("stranger", (tx) => listProjectWork(tx, ws, portal))).todo.total).toBe(0);
  });

  it("cards name who works on it and what comes next", async () => {
    const own = (await as("owner", (tx) => projectCardExtras(tx, [portal, records])));
    expect(own[portal].people.map((p) => p.name)).toEqual(["Test emp", "Test mgr"]);
    expect(own[portal].next).toBe("Late step");
    expect(own[records].next).toBeNull(); // only submitted work left
    const emp = await as("emp", (tx) => projectCardExtras(tx, [portal, records]));
    expect(Object.keys(emp)).toEqual([portal]);
    expect(await as("owner", (tx) => projectCardExtras(tx, []))).toEqual({});
  });
});

describe("a person's work and the team's load", () => {
  it("counts open and late work; submitted work isn't late", async () => {
    const own = await as("owner", (tx) => listWorkload(tx, ws, today));
    expect(own.byUser[U.emp]).toEqual({ open: 3, late: 1 });
    expect(own.busiest).toBe(3);
    const mgr = await as("mgr", (tx) => listWorkload(tx, ws, today));
    expect(mgr.byUser[U.other]).toEqual({ open: 1, late: 0 }); // only the shared project's
  });

  it("splits open and finished", async () => {
    const work = await as("mgr", (tx) => listPersonWork(tx, ws, U.emp));
    expect(titles(work.open)).toEqual(["Late step", "Submitted late", "Later step"]);
    expect(work.done.total).toBe(2);
  });
});

describe("quick create", () => {
  const options = (w: Who) => as(w, (tx) => listCreateOptions(tx, actor(w), ws));
  const offered = (w: Who) => as(w, (tx) => canCreateAnyTask(tx, actor(w), ws));

  it("offers managers only their own department's projects and people", async () => {
    const mgr = await options("mgr");
    expect(mgr.projects.map((p) => p.name)).toEqual(["Client portal"]); // not the one shared with them
    expect(mgr.people.map((p) => p.name)).toEqual(["Test emp", "Test mgr"]);
    const own = await options("owner");
    expect(own.projects).toHaveLength(3);
    expect(own.people).toHaveLength(5);
  });

  it("isn't offered to employees, or to a manager without a project", async () => {
    expect(await options("emp")).toEqual({ me: U.emp, projects: [], people: [] });
    expect([await offered("owner"), await offered("mgr"), await offered("idleMgr"), await offered("emp")]).toEqual([true, true, false, false]);
  });
});

describe("search", () => {
  const find = async (w: Who, q: string) => {
    const r = await as(w, (tx) => search(tx, ws, q));
    return [r.tasks.map((t) => t.title), r.projects.map((p) => p.name)];
  };

  it("finds tasks and projects by name or key, whatever the case", async () => {
    expect(await find("owner", "STUDY")).toEqual([["Read the study"], ["Shared study"]]);
    expect((await find("owner", "scan-1"))[0]).toEqual(["Scan the boxes"]);
    expect((await find("owner", "onb"))[1]).toEqual(["Client portal"]);
    expect((await find("owner", ""))[0]).toHaveLength(6);
  });

  it("takes % and _ literally", async () => {
    expect((await find("owner", "100%"))[0]).toEqual(["Dropped 100%"]);
    expect(await find("owner", "_")).toEqual([[], []]);
  });

  it("finds only what the person may open", async () => {
    expect(await find("emp", "scan")).toEqual([[], []]);
    expect(await find("emp", "manager's")).toEqual([[], []]);
    expect(await find("mgr", "hospital")).toEqual([[], []]);
    expect(await find("stranger", "")).toEqual([[], []]);
  });
});
