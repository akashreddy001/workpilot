import { randomUUID } from "node:crypto";

import { and, eq, inArray, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { db } from "@/db";
import { withRls } from "@/db/rls";
import { departments, projects, taskComments, tasks, workspaceMembers, workspaces } from "@/db/schema";
import type { SessionUser } from "@/lib/auth/dal";
import { PermissionError, type Actor, type Role } from "@/lib/auth/permissions";
import { UserFacingError } from "@/lib/people/mutations";

import { FieldError, createProject, deleteProject, updateProject } from "./mutations";
import { getProject, listActiveMemberOptions, listProjects } from "./queries";
import { projectInputSchema, projectListQuerySchema } from "./schemas";

const TODAY = "2026-11-18";
const tag = randomUUID().slice(0, 8);
const U = { admin: randomUUID(), manager: randomUUID(), emp: randomUUID(), gone: randomUUID(), bOwner: randomUUID() };
const ROLE: Record<keyof typeof U, Role> = { admin: "admin", manager: "manager", emp: "member", gone: "member", bOwner: "owner" };
let wsA = "";
let wsB = "";
let projB = "";

const session = (id: string): SessionUser => ({ id, email: `${id}@itest.workpilot.test`, claims: { sub: id, role: "authenticated", aud: "authenticated" } });
const actor = (k: keyof typeof U): Actor => ({ userId: U[k], role: ROLE[k] });
const as = <T>(k: keyof typeof U, fn: Parameters<typeof withRls<T>>[1]) => withRls(session(U[k]), fn);
const input = (o: Record<string, string> = {}) =>
  projectInputSchema.parse({ name: "Website", key: "WEB", description: "", status: "active", ownerId: "", startDate: "", dueDate: "", ...o });
const q = (o: Record<string, string> = {}) => projectListQuerySchema.parse(o);

beforeAll(async () => {
  const names: Record<keyof typeof U, string> = { admin: "Ann Admin", manager: "Max Manager", emp: "Eve Employee", gone: "Sam Suspended", bOwner: "Bob B" };
  for (const k of Object.keys(U) as (keyof typeof U)[]) {
    await db.execute(sql`insert into auth.users (instance_id, id, aud, role, email, raw_user_meta_data, created_at, updated_at)
      values ('00000000-0000-0000-0000-000000000000', ${U[k]}, 'authenticated', 'authenticated', ${`${U[k]}@itest.workpilot.test`}, ${JSON.stringify({ name: names[k] })}::jsonb, now(), now())`);
  }
  [{ id: wsA }] = await db.insert(workspaces).values({ name: "Proj A", slug: `proj-a-${tag}` }).returning({ id: workspaces.id });
  [{ id: wsB }] = await db.insert(workspaces).values({ name: "Proj B", slug: `proj-b-${tag}` }).returning({ id: workspaces.id });
  await db.insert(workspaceMembers).values([
    { workspaceId: wsA, userId: U.admin, role: "admin" },
    { workspaceId: wsA, userId: U.manager, role: "manager" },
    { workspaceId: wsA, userId: U.emp, role: "member" },
    { workspaceId: wsA, userId: U.gone, role: "member", status: "suspended" },
    { workspaceId: wsB, userId: U.bOwner, role: "owner" },
  ]);
  [{ id: projB }] = await db.insert(projects).values({ workspaceId: wsB, key: "SEC", name: "Secret" }).returning({ id: projects.id });
});

afterAll(async () => {
  await db.delete(workspaces).where(inArray(workspaces.id, [wsA, wsB].filter(Boolean)));
  await db.execute(sql`delete from auth.users where id in ${sql.raw(`('${Object.values(U).join("','")}')`)}`);
});

describe("project mutations", () => {
  let web = "";

  it("an admin creates a project with an owner and dates", async () => {
    web = await as("admin", (tx) =>
      createProject(tx, actor("admin"), wsA, input({ ownerId: U.emp, startDate: "2026-11-01", dueDate: "2026-11-10" })),
    );
    const p = await as("admin", (tx) => getProject(tx, wsA, web, TODAY));
    expect(p).toMatchObject({ key: "WEB", name: "Website", ownerName: "Eve Employee", dueDate: "2026-11-10", total: 0 });
  });

  it("managers and employees can't create projects (app rule, and RLS for a forged role) (0013)", async () => {
    await expect(as("emp", (tx) => createProject(tx, actor("emp"), wsA, input({ key: "EMP" })))).rejects.toBeInstanceOf(PermissionError);
    await expect(as("manager", (tx) => createProject(tx, actor("manager"), wsA, input({ key: "MGR" })))).rejects.toBeInstanceOf(PermissionError);
    const forgedManager: Actor = { userId: U.manager, role: "admin" };
    await expect(as("manager", (tx) => createProject(tx, forgedManager, wsA, input({ key: "FRM" })))).rejects.toThrow();
    const forged: Actor = { userId: U.emp, role: "admin" };
    await expect(as("emp", (tx) => createProject(tx, forged, wsA, input({ key: "FRG" })))).rejects.toThrow();
    const [{ n }] = await db.select({ n: sql<number>`count(*)` }).from(projects).where(eq(projects.workspaceId, wsA));
    expect(Number(n)).toBe(1);
  });

  it("duplicate keys and non-member owners are field errors", async () => {
    await expect(as("admin", (tx) => createProject(tx, actor("admin"), wsA, input({ name: "Other" })))).rejects.toMatchObject({ field: "key" });
    await expect(as("admin", (tx) => createProject(tx, actor("admin"), wsA, input({ key: "OUT", ownerId: U.bOwner })))).rejects.toMatchObject({ field: "ownerId" });
    await expect(as("admin", (tx) => createProject(tx, actor("admin"), wsA, input({ key: "SUS", ownerId: U.gone })))).rejects.toBeInstanceOf(FieldError);
  });

  it("the same key is fine in another workspace", async () => {
    const id = await as("bOwner", (tx) => createProject(tx, actor("bOwner"), wsB, input()));
    expect(id).toBeTruthy();
  });

  it("an admin edits status and dates; managers and employees can't (0013)", async () => {
    await as("admin", (tx) => updateProject(tx, actor("admin"), wsA, web, input({ status: "on_hold", ownerId: U.emp, dueDate: "2026-12-24" })));
    expect(await as("admin", (tx) => getProject(tx, wsA, web, TODAY))).toMatchObject({ status: "on_hold", dueDate: "2026-12-24" });
    await expect(as("emp", (tx) => updateProject(tx, actor("emp"), wsA, web, input({ name: "Hacked" })))).rejects.toBeInstanceOf(PermissionError);
    await expect(as("manager", (tx) => updateProject(tx, actor("manager"), wsA, web, input({ name: "Hacked", dueDate: "2030-01-01" })))).rejects.toBeInstanceOf(PermissionError);
    // A forged role reaches the database, which refuses it (RLS: 0 rows or an error).
    const forged: Actor = { userId: U.manager, role: "admin" };
    await expect(as("manager", (tx) => updateProject(tx, forged, wsA, web, input({ name: "Hacked" })))).rejects.toThrow();
    expect(await as("admin", (tx) => getProject(tx, wsA, web, TODAY))).toMatchObject({ name: "Website", dueDate: "2026-12-24" });
  });

  it("can't edit another workspace's project, even as an admin", async () => {
    await expect(as("admin", (tx) => updateProject(tx, actor("admin"), wsA, projB, input({ key: "SEC" })))).rejects.toThrow(UserFacingError);
    await expect(as("admin", (tx) => updateProject(tx, actor("admin"), wsB, projB, input({ key: "SEC" })))).rejects.toThrow(UserFacingError);
    const [p] = await db.select({ name: projects.name }).from(projects).where(eq(projects.id, projB));
    expect(p.name).toBe("Secret");
  });

  it("managers can't delete; admins can, and tasks/comments go with it", async () => {
    await expect(as("manager", (tx) => deleteProject(tx, actor("manager"), wsA, web))).rejects.toBeInstanceOf(PermissionError);
    const [t] = await db.insert(tasks).values({ projectId: web, title: "T", reporterId: U.admin }).returning({ id: tasks.id });
    await db.insert(taskComments).values({ taskId: t.id, authorId: U.admin, body: "c" });
    await as("admin", (tx) => deleteProject(tx, actor("admin"), wsA, web));
    expect(await db.select().from(tasks).where(eq(tasks.id, t.id))).toHaveLength(0);
    expect(await db.select().from(taskComments).where(eq(taskComments.taskId, t.id))).toHaveLength(0);
  });
});

describe("project queries", () => {
  beforeAll(async () => {
    const mk = (o: Partial<typeof projects.$inferInsert>) =>
      db.insert(projects).values({ workspaceId: wsA, key: "X", name: "X", ...o } as typeof projects.$inferInsert).returning({ id: projects.id });
    // Sequential on purpose: the integration pool has a single connection.
    const [late] = await mk({ key: "LATE", name: "Late launch", ownerId: U.manager, dueDate: "2026-11-01" });
    const [ok] = await mk({ key: "OK", name: "On track", ownerId: U.emp, dueDate: "2026-12-31" });
    const [done] = await mk({ key: "DONE", name: "Finished", status: "completed", dueDate: "2026-10-01" });
    await db.insert(tasks).values([
      { projectId: ok.id, title: "Overdue task", dueDate: "2026-11-15" },
      { projectId: ok.id, title: "Done", status: "done" },
      { projectId: ok.id, title: "Cancelled", status: "cancelled" },
      { projectId: late.id, title: "Open" },
      { projectId: done.id, title: "Old", status: "done" },
    ]);
  });

  it("defaults to open projects, active first then by due date", async () => {
    const rows = await as("admin", (tx) => listProjects(tx, wsA, U.admin, q(), TODAY));
    expect(rows.map((r) => r.key)).toEqual(["LATE", "OK"]);
    expect(rows[1]).toMatchObject({ total: 3, done: 1, cancelled: 1, open: 1, overdue: 1, ownerName: "Eve Employee" });
  });

  it("status, owner, search and overdue filters", async () => {
    expect((await as("admin", (tx) => listProjects(tx, wsA, U.admin, q({ status: "completed" }), TODAY))).map((r) => r.key)).toEqual(["DONE"]);
    expect((await as("admin", (tx) => listProjects(tx, wsA, U.admin, q({ owner: U.emp }), TODAY))).map((r) => r.key)).toEqual(["OK"]);
    expect((await as("admin", (tx) => listProjects(tx, wsA, U.admin, q({ owner: U.manager }), TODAY))).map((r) => r.key)).toEqual(["LATE"]);
    expect((await as("admin", (tx) => listProjects(tx, wsA, U.admin, q({ q: "track" }), TODAY))).map((r) => r.key)).toEqual(["OK"]);
    // Overdue = project past its due date, or has overdue open tasks.
    expect((await as("admin", (tx) => listProjects(tx, wsA, U.admin, q({ overdue: "1" }), TODAY))).map((r) => r.key)).toEqual(["LATE", "OK"]);
  });

  it("never lists another workspace's projects", async () => {
    const rows = await as("emp", (tx) => listProjects(tx, wsB, U.emp, q({ status: "all" }), TODAY));
    expect(rows).toEqual([]);
    expect(await as("emp", (tx) => getProject(tx, wsA, projB, TODAY))).toBeNull();
  });

  it("owner picker lists active members only", async () => {
    const opts = await as("admin", (tx) => listActiveMemberOptions(tx, wsA));
    expect(opts.map((o) => o.name)).toEqual(["Ann Admin", "Eve Employee", "Max Manager"]);
  });
});

describe("phase 3: who sees which project", () => {
  it("department managers see their department's projects (with the description); employees only projects holding their tasks (without it)", async () => {
    const [dept] = await db.insert(departments).values({ workspaceId: wsA, name: "Field" }).returning({ id: departments.id });
    await db.update(workspaceMembers).set({ departmentId: dept.id }).where(and(eq(workspaceMembers.workspaceId, wsA), eq(workspaceMembers.userId, U.manager)));
    const id = await as("admin", (tx) =>
      createProject(tx, actor("admin"), wsA, input({ key: "FLD", name: "Field work", description: "Confidential plan", departmentId: dept.id })),
    );
    // The department's manager sees it, description included.
    expect(await as("manager", (tx) => getProject(tx, wsA, id, TODAY))).toMatchObject({ key: "FLD", description: "Confidential plan", departmentName: "Field" });
    // An employee without a task in it doesn't see it at all.
    expect(await as("emp", (tx) => getProject(tx, wsA, id, TODAY))).toBeNull();
    // With a task assigned, they see the project, but not its description.
    await db.insert(tasks).values({ projectId: id, title: "Survey", assigneeId: U.emp, reporterId: U.admin });
    const seen = await as("emp", (tx) => getProject(tx, wsA, id, TODAY));
    expect(seen).toMatchObject({ key: "FLD", name: "Field work", description: null });
    // Only owners/admins set the department.
    await expect(as("manager", (tx) => updateProject(tx, actor("manager"), wsA, id, input({ key: "FLD", name: "Field work", departmentId: "" })))).rejects.toBeInstanceOf(PermissionError);
    expect((await as("admin", (tx) => getProject(tx, wsA, id, TODAY)))?.departmentId).toBe(dept.id);
  });

  it("the projects list filters by department, or by no department (phase 4.1)", async () => {
    const field = (await db.select({ id: departments.id }).from(departments).where(and(eq(departments.workspaceId, wsA), eq(departments.name, "Field"))))[0].id;
    const keys = async (o: Record<string, string>) => (await as("admin", (tx) => listProjects(tx, wsA, U.admin, q({ status: "all", ...o }), TODAY))).map((r) => r.key).sort();
    expect(await keys({ department: field })).toEqual(["FLD"]);
    const none = await keys({ department: "none" });
    expect(none).not.toContain("FLD");
    expect(none).toEqual(expect.arrayContaining(["LATE", "OK", "DONE"]));
    expect(await keys({ department: "not-a-uuid" })).toEqual(await keys({})); // ignored, not an error
    // The filter narrows what you may see; it never widens it.
    expect((await as("emp", (tx) => listProjects(tx, wsA, U.emp, q({ status: "all", department: field }), TODAY))).map((r) => r.key)).toEqual(["FLD"]); // holds Eve's task
  });
});
