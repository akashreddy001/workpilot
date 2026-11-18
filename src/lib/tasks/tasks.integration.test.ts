import { randomUUID } from "node:crypto";

import { eq, inArray, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { db } from "@/db";
import { withRls } from "@/db/rls";
import { projects, taskComments, tasks, workspaceMembers, workspaces } from "@/db/schema";
import type { SessionUser } from "@/lib/auth/dal";
import { PermissionError, type Actor, type Role } from "@/lib/auth/permissions";
import { UserFacingError } from "@/lib/people/mutations";
import { FieldError } from "@/lib/projects/mutations";

import {
  addComment,
  assignTask,
  createTask,
  deleteComment,
  deleteTask,
  editComment,
  setTaskStatus,
  updateTaskDetails,
} from "./mutations";
import { getTask, listComments, listTasks } from "./queries";
import { taskCreateSchema, taskListQuerySchema } from "./schemas";

const tag = randomUUID().slice(0, 8);
const U = { admin: randomUUID(), manager: randomUUID(), emp: randomUUID(), emp2: randomUUID(), gone: randomUUID(), bOwner: randomUUID() };
const ROLE: Record<keyof typeof U, Role> = { admin: "admin", manager: "manager", emp: "member", emp2: "member", gone: "member", bOwner: "owner" };
let wsA = "";
let wsB = "";
let projA = "";
let projB = "";
let taskB = "";

const session = (id: string): SessionUser => ({ id, email: `${id}@itest.workpilot.test`, claims: { sub: id, role: "authenticated", aud: "authenticated" } });
const actor = (k: keyof typeof U): Actor => ({ userId: U[k], role: ROLE[k] });
const as = <T>(k: keyof typeof U, fn: Parameters<typeof withRls<T>>[1]) => withRls(session(U[k]), fn);
const draft = (o: Record<string, string> = {}) =>
  taskCreateSchema.parse({ projectId: projA, title: "Task", description: "", priority: "medium", assigneeId: "", dueDate: "", ...o });
const row = async (id: string) => (await db.select().from(tasks).where(eq(tasks.id, id)))[0];

beforeAll(async () => {
  const names: Record<keyof typeof U, string> = { admin: "Ann Admin", manager: "Max Manager", emp: "Eve Employee", emp2: "Ed Employee", gone: "Sam Suspended", bOwner: "Bob B" };
  for (const k of Object.keys(U) as (keyof typeof U)[]) {
    await db.execute(sql`insert into auth.users (instance_id, id, aud, role, email, raw_user_meta_data, created_at, updated_at)
      values ('00000000-0000-0000-0000-000000000000', ${U[k]}, 'authenticated', 'authenticated', ${`${U[k]}@itest.workpilot.test`}, ${JSON.stringify({ name: names[k] })}::jsonb, now(), now())`);
  }
  [{ id: wsA }] = await db.insert(workspaces).values({ name: "Tasks A", slug: `tasks-a-${tag}` }).returning({ id: workspaces.id });
  [{ id: wsB }] = await db.insert(workspaces).values({ name: "Tasks B", slug: `tasks-b-${tag}` }).returning({ id: workspaces.id });
  await db.insert(workspaceMembers).values([
    { workspaceId: wsA, userId: U.admin, role: "admin" },
    { workspaceId: wsA, userId: U.manager, role: "manager" },
    { workspaceId: wsA, userId: U.emp, role: "member" },
    { workspaceId: wsA, userId: U.emp2, role: "member" },
    { workspaceId: wsA, userId: U.gone, role: "member", status: "suspended" },
    { workspaceId: wsB, userId: U.bOwner, role: "owner" },
  ]);
  [{ id: projA }] = await db.insert(projects).values({ workspaceId: wsA, key: "PA", name: "Project A" }).returning({ id: projects.id });
  [{ id: projB }] = await db.insert(projects).values({ workspaceId: wsB, key: "PB", name: "Project B" }).returning({ id: projects.id });
  [{ id: taskB }] = await db.insert(tasks).values({ projectId: projB, title: "B secret", reporterId: U.bOwner }).returning({ id: tasks.id });
});

afterAll(async () => {
  await db.delete(workspaces).where(inArray(workspaces.id, [wsA, wsB].filter(Boolean)));
  await db.execute(sql`delete from auth.users where id in ${sql.raw(`('${Object.values(U).join("','")}')`)}`);
});

describe("creating tasks", () => {
  it("an employee creates a task as reporter; numbers come from the project", async () => {
    const a = await as("emp", (tx) => createTask(tx, actor("emp"), wsA, draft({ title: "First" })));
    const b = await as("emp", (tx) => createTask(tx, actor("emp"), wsA, draft({ title: "Second", assigneeId: U.emp })));
    expect([a.number, b.number]).toEqual([1, 2]);
    expect(await row(a.id)).toMatchObject({ reporterId: U.emp, assigneeId: null });
    expect(await row(b.id)).toMatchObject({ assigneeId: U.emp });
  });

  it("employees can't assign new tasks to someone else; managers can", async () => {
    await expect(as("emp", (tx) => createTask(tx, actor("emp"), wsA, draft({ assigneeId: U.emp2 })))).rejects.toBeInstanceOf(PermissionError);
    const t = await as("manager", (tx) => createTask(tx, actor("manager"), wsA, draft({ title: "For Ed", assigneeId: U.emp2 })));
    expect((await row(t.id)).assigneeId).toBe(U.emp2);
  });

  it("assigning to a suspended member or outsider is a field error", async () => {
    await expect(as("manager", (tx) => createTask(tx, actor("manager"), wsA, draft({ assigneeId: U.gone })))).rejects.toBeInstanceOf(FieldError);
    await expect(as("manager", (tx) => createTask(tx, actor("manager"), wsA, draft({ assigneeId: U.bOwner })))).rejects.toMatchObject({ field: "assigneeId" });
  });

  it("can't create a task in another workspace's project", async () => {
    await expect(as("manager", (tx) => createTask(tx, actor("manager"), wsA, draft({ projectId: projB })))).rejects.toThrow(UserFacingError);
    await expect(as("manager", (tx) => createTask(tx, actor("manager"), wsB, draft({ projectId: projB })))).rejects.toThrow(UserFacingError);
  });
});

describe("updating tasks", () => {
  let mine = "";
  let eds = "";
  beforeAll(async () => {
    ({ id: mine } = await as("manager", (tx) => createTask(tx, actor("manager"), wsA, draft({ title: "Eve's", assigneeId: U.emp }))));
    ({ id: eds } = await as("manager", (tx) => createTask(tx, actor("manager"), wsA, draft({ title: "Ed's", assigneeId: U.emp2 }))));
  });

  it("assignee edits details and moves status; completed_at follows done", async () => {
    await as("emp", (tx) => updateTaskDetails(tx, actor("emp"), wsA, mine, { title: "Eve's (edited)", description: "Notes", priority: "high", dueDate: "2026-12-01" }));
    await as("emp", (tx) => setTaskStatus(tx, actor("emp"), wsA, mine, "done"));
    const done = await row(mine);
    expect(done).toMatchObject({ title: "Eve's (edited)", priority: "high", status: "done", dueDate: "2026-12-01" });
    expect(done.completedAt).toBeInstanceOf(Date);
    expect(done.updatedAt.getTime()).toBeGreaterThan(done.createdAt.getTime());
    await as("emp", (tx) => setTaskStatus(tx, actor("emp"), wsA, mine, "todo"));
    expect((await row(mine)).completedAt).toBeNull();
  });

  it("employees can't edit a colleague's task", async () => {
    await expect(as("emp", (tx) => setTaskStatus(tx, actor("emp"), wsA, eds, "done"))).rejects.toBeInstanceOf(PermissionError);
    await expect(as("emp", (tx) => updateTaskDetails(tx, actor("emp"), wsA, eds, { title: "x", description: null, priority: "low", dueDate: null }))).rejects.toBeInstanceOf(PermissionError);
    expect((await row(eds)).title).toBe("Ed's");
  });

  it("managers edit any task", async () => {
    await as("manager", (tx) => setTaskStatus(tx, actor("manager"), wsA, eds, "in_review"));
    expect((await row(eds)).status).toBe("in_review");
  });
});

describe("assigning and claiming", () => {
  let open = "";
  beforeAll(async () => {
    ({ id: open } = await as("manager", (tx) => createTask(tx, actor("manager"), wsA, draft({ title: "Up for grabs" }))));
  });

  it("an employee claims an unassigned task", async () => {
    await as("emp", (tx) => assignTask(tx, actor("emp"), wsA, open, U.emp));
    expect((await row(open)).assigneeId).toBe(U.emp);
  });

  it("a colleague can't take it over, and the claimer can't hand it off", async () => {
    await expect(as("emp2", (tx) => assignTask(tx, actor("emp2"), wsA, open, U.emp2))).rejects.toBeInstanceOf(PermissionError);
    await expect(as("emp", (tx) => assignTask(tx, actor("emp"), wsA, open, U.emp2))).rejects.toBeInstanceOf(PermissionError);
    await expect(as("emp", (tx) => assignTask(tx, actor("emp"), wsA, open, null))).rejects.toBeInstanceOf(PermissionError);
    expect((await row(open)).assigneeId).toBe(U.emp);
  });

  it("a forged manager role is still stopped by the database", async () => {
    const forged: Actor = { userId: U.emp, role: "manager" };
    await expect(as("emp", (tx) => assignTask(tx, forged, wsA, open, U.emp2))).rejects.toBeInstanceOf(PermissionError);
    expect((await row(open)).assigneeId).toBe(U.emp);
  });

  it("a manager reassigns and unassigns", async () => {
    await as("manager", (tx) => assignTask(tx, actor("manager"), wsA, open, U.emp2));
    expect((await row(open)).assigneeId).toBe(U.emp2);
    await as("manager", (tx) => assignTask(tx, actor("manager"), wsA, open, null));
    expect((await row(open)).assigneeId).toBeNull();
  });

  it("can't touch another workspace's task", async () => {
    await expect(as("manager", (tx) => assignTask(tx, actor("manager"), wsA, taskB, U.manager))).rejects.toThrow(UserFacingError);
    expect(await as("manager", (tx) => getTask(tx, wsA, taskB))).toBeNull();
  });
});

describe("deleting tasks", () => {
  it("managers can't, admins can (comments go too)", async () => {
    const t = await as("emp", (tx) => createTask(tx, actor("emp"), wsA, draft({ title: "To delete" })));
    await as("emp", (tx) => addComment(tx, actor("emp"), wsA, t.id, "bye"));
    await expect(as("manager", (tx) => deleteTask(tx, actor("manager"), wsA, t.id))).rejects.toBeInstanceOf(PermissionError);
    await as("admin", (tx) => deleteTask(tx, actor("admin"), wsA, t.id));
    expect(await row(t.id)).toBeUndefined();
    expect(await db.select().from(taskComments).where(eq(taskComments.taskId, t.id))).toHaveLength(0);
  });
});

describe("comments", () => {
  let task = "";
  let eveComment = "";
  beforeAll(async () => {
    ({ id: task } = await as("manager", (tx) => createTask(tx, actor("manager"), wsA, draft({ title: "Discuss", assigneeId: U.emp }))));
  });

  it("members comment; list is oldest first with author names", async () => {
    eveComment = (await as("emp", (tx) => addComment(tx, actor("emp"), wsA, task, "On it")))!;
    await as("emp2", (tx) => addComment(tx, actor("emp2"), wsA, task, "Need help?"));
    const list = await as("manager", (tx) => listComments(tx, wsA, task));
    expect(list.map((c) => [c.authorName, c.body])).toEqual([["Eve Employee", "On it"], ["Ed Employee", "Need help?"]]);
  });

  it("authors edit their own; others can't edit or delete", async () => {
    await as("emp", (tx) => editComment(tx, actor("emp"), wsA, eveComment, "On it, done by Friday"));
    await expect(as("emp2", (tx) => editComment(tx, actor("emp2"), wsA, eveComment, "hijack"))).rejects.toBeInstanceOf(PermissionError);
    await expect(as("emp2", (tx) => deleteComment(tx, actor("emp2"), wsA, eveComment))).rejects.toBeInstanceOf(PermissionError);
    await expect(as("admin", (tx) => editComment(tx, actor("admin"), wsA, eveComment, "admin edit"))).rejects.toBeInstanceOf(PermissionError);
    const [c] = await db.select({ body: taskComments.body }).from(taskComments).where(eq(taskComments.id, eveComment));
    expect(c.body).toBe("On it, done by Friday");
  });

  it("admins can delete any comment", async () => {
    await as("admin", (tx) => deleteComment(tx, actor("admin"), wsA, eveComment));
    expect(await db.select().from(taskComments).where(eq(taskComments.id, eveComment))).toHaveLength(0);
  });

  it("can't comment on another workspace's task", async () => {
    await expect(as("emp", (tx) => addComment(tx, actor("emp"), wsA, taskB, "hi"))).rejects.toThrow(UserFacingError);
  });
});

describe("task list views", () => {
  const q = (o: Record<string, string> = {}) => taskListQuerySchema.parse(o);
  it("mine / reported / unassigned / done / search", async () => {
    const titles = async (k: keyof typeof U, o: Record<string, string>) =>
      (await as(k, (tx) => listTasks(tx, wsA, U[k], q(o)))).rows.map((r) => r.title).sort();
    expect(await titles("emp", {})).toEqual(["Discuss", "Eve's (edited)", "Second"]);
    expect(await titles("emp", { view: "reported" })).toEqual(["First", "Second"]);
    expect(await titles("emp", { view: "unassigned" })).toEqual(["First", "Up for grabs"]);
    expect(await titles("manager", { view: "all", status: "open", q: "PA-1" })).toEqual(expect.arrayContaining(["First"]));
    const all = await as("emp", (tx) => listTasks(tx, wsA, U.emp, q({ view: "all", status: "all" })));
    expect(all.rows.every((r) => r.projectKey === "PA")).toBe(true); // never workspace B's task
  });
});
