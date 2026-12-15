import { randomUUID } from "node:crypto";

import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { db } from "@/db";
import { withRls } from "@/db/rls";
import { departments, projectAccess, projects, tasks, workspaceMembers, workspaces } from "@/db/schema";
import type { SessionUser } from "@/lib/auth/dal";
import type { Actor, Role } from "@/lib/auth/permissions";
import { listAssignees } from "@/lib/projects/queries";

import { assignTask, createTask, reviewTask, setTaskStatus, updateTaskDetails } from "./mutations";

// Managers create and assign tasks in their own department (migration 0025),
// through the app's functions and straight against the database rules.
// Invented people only.

const tag = randomUUID().slice(0, 8);
const U = { owner: randomUUID(), mgr: randomUUID(), otherMgr: randomUUID(), emp: randomUUID(), emp2: randomUUID(), legalEmp: randomUUID() };
type Who = keyof typeof U;
const ROLE: Record<Who, Role> = { owner: "owner", mgr: "manager", otherMgr: "manager", emp: "member", emp2: "member", legalEmp: "member" };
const NAME: Record<Who, string> = { owner: "Rita Owner", mgr: "Mona Manager", otherMgr: "Otis Othermanager", emp: "Eli Employee", emp2: "Ada Employee", legalEmp: "Lee Legal" };
let ws = "";
let project = "";
let task = "";

const session = (w: Who): SessionUser => ({ id: U[w], email: `${U[w]}@itest.workpilot.test`, claims: { sub: U[w], role: "authenticated" } });
const actor = (w: Who): Actor => ({ userId: U[w], role: ROLE[w] });
const as = <T>(w: Who, fn: Parameters<typeof withRls<T>>[1]) => withRls(session(w), fn);
const row = async (id = task) => (await db.select().from(tasks).where(eq(tasks.id, id)))[0];
const create = (w: Who, assignee: Who | null) =>
  as(w, (tx) => createTask(tx, actor(w), ws, { projectId: project, title: "New work", description: null, priority: "medium", assigneeId: assignee && U[assignee], dueDate: null }));
const assign = (w: Who, to: Who | null) => as(w, (tx) => assignTask(tx, actor(w), ws, task, to && U[to]));
/** Past the app's checks: what the database itself allows. */
const raw = (w: Who, q: ReturnType<typeof sql>) => as(w, async (tx) => (await tx.execute(q)).length);
const refused = (p: Promise<unknown>) => expect(p.catch((e) => { throw new Error(`${e.cause?.code ?? e.code} ${e.cause?.message ?? e.message}`); })).rejects.toThrow(/^(42501|23514) /); // a policy or trigger, or "not someone you can see"

beforeAll(async () => {
  for (const w of Object.keys(U) as Who[]) {
    await db.execute(sql`insert into auth.users (instance_id, id, aud, role, email, raw_user_meta_data, created_at, updated_at)
      values ('00000000-0000-0000-0000-000000000000', ${U[w]}, 'authenticated', 'authenticated', ${`${U[w]}@itest.workpilot.test`}, ${JSON.stringify({ name: NAME[w] })}::jsonb, now(), now())`);
  }
  [{ id: ws }] = await db.insert(workspaces).values({ name: "Assign itest", slug: `assign-itest-${tag}` }).returning({ id: workspaces.id });
  const [ops] = await db.insert(departments).values({ workspaceId: ws, name: "Operations" }).returning({ id: departments.id });
  const [legal] = await db.insert(departments).values({ workspaceId: ws, name: "Legal" }).returning({ id: departments.id });
  await db.insert(workspaceMembers).values(
    (Object.keys(U) as Who[]).map((w) => ({
      workspaceId: ws, userId: U[w], role: ROLE[w], departmentId: w === "otherMgr" || w === "legalEmp" ? legal.id : w === "mgr" || w === "emp" || w === "emp2" ? ops.id : null,
    })),
  );
  [{ id: project }] = await db.insert(projects).values({ workspaceId: ws, key: "RV", name: "Reviews", departmentId: ops.id }).returning({ id: projects.id });
  // The Legal manager was given access to this Operations project.
  await db.insert(projectAccess).values({ projectId: project, userId: U.otherMgr, workspaceId: ws, grantedBy: U.owner });
});

afterAll(async () => {
  if (ws) await db.delete(workspaces).where(eq(workspaces.id, ws));
  await db.execute(sql`delete from auth.users where id in ${sql.raw(`('${Object.values(U).join("','")}')`)}`);
});

beforeEach(async () => {
  [{ id: task }] = await db.insert(tasks).values({ projectId: project, title: "Prepare the report", assigneeId: U.emp, reporterId: U.owner }).returning({ id: tasks.id });
});

describe("creating", () => {
  it("in their own department, for its people or nobody yet", async () => {
    const a = await create("mgr", "emp");
    expect(await row(a.id)).toMatchObject({ assigneeId: U.emp, reporterId: U.mgr, status: "todo" });
    expect((await row((await create("mgr", null)).id)).assigneeId).toBeNull();
    expect((await row((await create("mgr", "mgr")).id)).assigneeId).toBe(U.mgr);
  });
  it("not for people outside the department", async () => {
    for (const who of ["legalEmp", "owner"] as const) await expect(create("mgr", who)).rejects.toMatchObject({ field: "assigneeId" });
  });
  it("not with access to another department's project, nor as an employee", async () => {
    await expect(create("otherMgr", null)).rejects.toThrow(/managers of the project's department/);
    await expect(create("emp", "emp")).rejects.toThrow(/managers of the project's department/);
  });
  it("the database refuses the same, and forged reporters or a later status", async () => {
    const ins = (reporter: string, assignee: string | null, status: string) => sql`insert into public.tasks (project_id, title, reporter_id, assignee_id, status) values (${project}, 'x', ${reporter}, ${assignee}::uuid, ${status}::public.task_status) returning id`;
    expect(await raw("mgr", ins(U.mgr, U.emp, "todo"))).toBe(1);
    await refused(raw("mgr", ins(U.mgr, U.legalEmp, "todo")));
    await refused(raw("mgr", ins(U.mgr, U.owner, "todo")));
    await refused(raw("mgr", ins(U.owner, U.emp, "todo")));
    await refused(raw("mgr", ins(U.mgr, U.emp, "in_review")));
    await refused(raw("otherMgr", ins(U.otherMgr, null, "todo")));
    await refused(raw("emp", ins(U.emp, U.emp, "todo")));
  });
});

describe("assigning", () => {
  it("reassigns and unassigns inside the department", async () => {
    await assign("mgr", "emp2");
    expect((await row()).assigneeId).toBe(U.emp2);
    await assign("mgr", null);
    expect((await row()).assigneeId).toBeNull();
  });
  it("not to other departments, not by other managers or employees", async () => {
    await expect(assign("mgr", "legalEmp")).rejects.toThrow(/their own department/);
    await expect(assign("otherMgr", "legalEmp")).rejects.toThrow(/can assign tasks/);
    await expect(assign("emp", "emp2")).rejects.toThrow(/can assign tasks/);
    expect((await row()).assigneeId).toBe(U.emp);
  });
  it("not while the work is submitted or finished", async () => {
    for (const status of ["in_review", "done", "cancelled"] as const) {
      await db.update(tasks).set({ status, completedAt: status === "done" ? new Date() : null }).where(eq(tasks.id, task));
      await expect(assign("mgr", "emp2"), status).rejects.toThrow(/in review or finished/);
      await refused(raw("mgr", sql`update public.tasks set assignee_id = ${U.emp2} where id = ${task} returning id`));
    }
  });
  it("gives managers nothing else: details, status, project and deletion stay refused", async () => {
    await expect(as("mgr", (tx) => updateTaskDetails(tx, actor("mgr"), ws, task, { title: "Changed", description: null, priority: "low", dueDate: null }))).rejects.toThrow(/Only owners and admins/);
    for (const set of [sql`title = 'x'`, sql`priority = 'low'`, sql`due_date = '2030-01-01'`, sql`status = 'in_progress'`, sql`status = 'cancelled'`, sql`reporter_id = ${U.mgr}`,
      sql`assignee_id = ${U.mgr}, status = 'in_progress'`, sql`assignee_id = ${U.legalEmp}`, sql`assignee_id = ${U.owner}`]) {
      await refused(raw("mgr", sql`update public.tasks set ${set} where id = ${task} returning id`));
    }
    expect(await raw("mgr", sql`delete from public.tasks where id = ${task} returning id`)).toBe(0);
    expect(await raw("otherMgr", sql`update public.tasks set assignee_id = null where id = ${task} returning id`)).toBe(0);
  });
  it("can't be used to approve work they submitted themselves", async () => {
    await assign("mgr", "mgr");
    await as("mgr", (tx) => setTaskStatus(tx, actor("mgr"), ws, task, "in_progress"));
    await as("mgr", (tx) => setTaskStatus(tx, actor("mgr"), ws, task, "in_review"));
    await expect(assign("mgr", "emp")).rejects.toThrow(/in review or finished/);
    await expect(as("mgr", (tx) => reviewTask(tx, actor("mgr"), ws, task, "approved", null))).rejects.toThrow(/assigned to you/);
  });
  it("owners still assign anyone; each person's picker shows who they may choose", async () => {
    await assign("owner", "legalEmp");
    expect((await row()).assigneeId).toBe(U.legalEmp);
    const names = async (w: Who, admin: boolean) => (await as(w, (tx) => listAssignees(tx, ws, project, admin))).map((m) => m.name);
    expect(await names("mgr", false)).toEqual(["Ada Employee", "Eli Employee", "Mona Manager"]);
    expect(await names("otherMgr", false)).toEqual([]);
    expect(await names("owner", true)).toHaveLength(6);
  });
});
