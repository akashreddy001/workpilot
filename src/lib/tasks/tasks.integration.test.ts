import { randomUUID } from "node:crypto";

import { and, eq, inArray, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { db } from "@/db";
import { withRls } from "@/db/rls";
import { departments, projects, taskComments, tasks, workspaceMembers, workspaces } from "@/db/schema";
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
  reviewTask,
  setTaskStatus,
  updateTaskDetails,
} from "./mutations";
import { getTask, listComments, listTasks } from "./queries";
import { listTaskReviews } from "./reviews";
import { listNotifications } from "@/lib/notifications/queries";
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
  // Phase 3: the manager and employees work in Operations, and Project A
  // belongs to it, so the manager monitors it (employees see their own tasks).
  const [ops] = await db.insert(departments).values({ workspaceId: wsA, name: "Operations" }).returning({ id: departments.id });
  await db.update(workspaceMembers).set({ departmentId: ops.id }).where(and(eq(workspaceMembers.workspaceId, wsA), inArray(workspaceMembers.userId, [U.manager, U.emp, U.emp2])));
  await db.update(projects).set({ departmentId: ops.id }).where(eq(projects.id, projA));
});

afterAll(async () => {
  await db.delete(workspaces).where(inArray(workspaces.id, [wsA, wsB].filter(Boolean)));
  await db.execute(sql`delete from auth.users where id in ${sql.raw(`('${Object.values(U).join("','")}')`)}`);
});

describe("creating tasks", () => {
  it("an admin creates a task as reporter; numbers come from the project", async () => {
    const a = await as("admin", (tx) => createTask(tx, actor("admin"), wsA, draft({ title: "First" })));
    const b = await as("admin", (tx) => createTask(tx, actor("admin"), wsA, draft({ title: "Second", assigneeId: U.emp })));
    expect([a.number, b.number]).toEqual([1, 2]);
    expect(await row(a.id)).toMatchObject({ reporterId: U.admin, assigneeId: null });
    expect(await row(b.id)).toMatchObject({ assigneeId: U.emp });
  });

  it("managers and employees can't create tasks (app rule, and the database for a forged role) (0013)", async () => {
    await expect(as("emp", (tx) => createTask(tx, actor("emp"), wsA, draft({ title: "Mine" })))).rejects.toBeInstanceOf(PermissionError);
    await expect(as("manager", (tx) => createTask(tx, actor("manager"), wsA, draft({ title: "Managed", assigneeId: U.emp2 })))).rejects.toBeInstanceOf(PermissionError);
    const forged: Actor = { userId: U.manager, role: "admin" };
    await expect(as("manager", (tx) => createTask(tx, forged, wsA, draft({ title: "Forged" })))).rejects.toThrow();
    const titles = (await db.select({ title: tasks.title }).from(tasks)).map((t) => t.title);
    expect(titles).not.toContain("Forged");
  });

  it("assigning to a suspended member or outsider is a field error", async () => {
    await expect(as("admin", (tx) => createTask(tx, actor("admin"), wsA, draft({ assigneeId: U.gone })))).rejects.toBeInstanceOf(FieldError);
    await expect(as("admin", (tx) => createTask(tx, actor("admin"), wsA, draft({ assigneeId: U.bOwner })))).rejects.toMatchObject({ field: "assigneeId" });
  });

  it("can't create a task in another workspace's project", async () => {
    await expect(as("admin", (tx) => createTask(tx, actor("admin"), wsA, draft({ projectId: projB })))).rejects.toThrow(UserFacingError);
    await expect(as("admin", (tx) => createTask(tx, actor("admin"), wsB, draft({ projectId: projB })))).rejects.toThrow(UserFacingError);
  });
});

describe("updating tasks", () => {
  let mine = "";
  let eds = "";
  let adminOwn = "";
  beforeAll(async () => {
    ({ id: mine } = await as("admin", (tx) => createTask(tx, actor("admin"), wsA, draft({ title: "Eve's", assigneeId: U.emp }))));
    ({ id: eds } = await as("admin", (tx) => createTask(tx, actor("admin"), wsA, draft({ title: "Ed's", assigneeId: U.emp2 }))));
    ({ id: adminOwn } = await as("admin", (tx) => createTask(tx, actor("admin"), wsA, draft({ title: "Admin's own", assigneeId: U.admin }))));
  });

  it("the assignee submits; only an owner or admin approves or sends it back, with feedback (0015)", async () => {
    await as("emp", (tx) => setTaskStatus(tx, actor("emp"), wsA, mine, "in_progress"));
    await as("emp", (tx) => setTaskStatus(tx, actor("emp"), wsA, mine, "in_review"));
    expect((await row(mine)).status).toBe("in_review");
    // Submitting notifies the reporter (an admin).
    const adminInbox = await as("admin", (tx) => listNotifications(tx, U.admin, wsA));
    expect(adminInbox.find((n) => n.taskId === mine && n.type === "task_submitted")).toMatchObject({ actorId: U.emp });

    // Nobody completes it by setting the status, and only owners and admins review.
    await expect(as("emp", (tx) => setTaskStatus(tx, actor("emp"), wsA, mine, "done"))).rejects.toThrow(/approve your own task/);
    await expect(as("emp", (tx) => reviewTask(tx, actor("emp"), wsA, mine, "approved", null))).rejects.toBeInstanceOf(PermissionError);
    await expect(as("manager", (tx) => reviewTask(tx, actor("manager"), wsA, mine, "approved", null))).rejects.toBeInstanceOf(PermissionError);
    // A forged role gets past the app check; the database still refuses.
    await expect(as("emp", (tx) => reviewTask(tx, { userId: U.emp, role: "admin" }, wsA, mine, "approved", null))).rejects.toBeInstanceOf(PermissionError);
    await expect(as("admin", (tx) => setTaskStatus(tx, actor("admin"), wsA, mine, "done"))).rejects.toThrow(/approving/);
    await expect(as("admin", (tx) => setTaskStatus(tx, actor("admin"), wsA, mine, "in_progress"))).rejects.toThrow(/Request changes/);
    expect((await row(mine)).status).toBe("in_review");

    // Sending it back needs feedback; then it's back In progress.
    await expect(as("admin", (tx) => reviewTask(tx, actor("admin"), wsA, mine, "rejected", null))).rejects.toMatchObject({ field: "note" });
    await expect(as("admin", (tx) => reviewTask(tx, actor("admin"), wsA, mine, "rejected", "  "))).rejects.toMatchObject({ field: "note" });
    await as("admin", (tx) => reviewTask(tx, actor("admin"), wsA, mine, "rejected", "Please attach the summary"));
    expect(await row(mine)).toMatchObject({ status: "in_progress", completedAt: null });
    const empInbox = await as("emp", (tx) => listNotifications(tx, U.emp, wsA));
    expect(empInbox.find((n) => n.taskId === mine && n.type === "task_rejected")).toMatchObject({ actorId: U.admin, preview: "Please attach the summary" });

    // Resubmitted and approved: Done, with the completion time.
    await as("emp", (tx) => setTaskStatus(tx, actor("emp"), wsA, mine, "in_review"));
    await as("admin", (tx) => reviewTask(tx, actor("admin"), wsA, mine, "approved", "Thanks"));
    const done = await row(mine);
    expect(done).toMatchObject({ title: "Eve's", status: "done" });
    expect(done.completedAt).toBeInstanceOf(Date);
    expect(done.updatedAt.getTime()).toBeGreaterThan(done.createdAt.getTime());
    // A second approval (e.g. another reviewer a moment later) is refused.
    await expect(as("admin", (tx) => reviewTask(tx, actor("admin"), wsA, mine, "approved", null))).rejects.toThrow(/no longer waiting/);

    // Reopening goes through a review too.
    await expect(as("admin", (tx) => setTaskStatus(tx, actor("admin"), wsA, mine, "todo"))).rejects.toThrow(/Reopen/);
    await expect(as("emp", (tx) => reviewTask(tx, actor("emp"), wsA, mine, "reopened", null))).rejects.toBeInstanceOf(PermissionError);
    await as("admin", (tx) => reviewTask(tx, actor("admin"), wsA, mine, "reopened", null));
    expect(await row(mine)).toMatchObject({ status: "in_progress", completedAt: null });

    // The assignee sees every decision and its feedback, newest first.
    const history = await as("emp", (tx) => listTaskReviews(tx, wsA, mine));
    expect(history.map((r) => [r.decision, r.note, r.reviewerId])).toEqual([
      ["reopened", null, U.admin],
      ["approved", "Thanks", U.admin],
      ["rejected", "Please attach the summary", U.admin],
    ]);
    await as("emp", (tx) => setTaskStatus(tx, actor("emp"), wsA, mine, "todo"));
  });

  it("the assignee can't change the task's details (app rule, and the database for a forged role) (0013)", async () => {
    await expect(as("emp", (tx) => updateTaskDetails(tx, actor("emp"), wsA, mine, { title: "Edited", description: "x", priority: "urgent", dueDate: "2030-01-01" }))).rejects.toBeInstanceOf(PermissionError);
    const forged: Actor = { userId: U.emp, role: "admin" };
    await expect(as("emp", (tx) => updateTaskDetails(tx, forged, wsA, mine, { title: "Edited", description: "x", priority: "urgent", dueDate: "2030-01-01" }))).rejects.toBeInstanceOf(PermissionError);
    await expect(as("emp", (tx) => setTaskStatus(tx, forged, wsA, mine, "done"))).rejects.toBeInstanceOf(PermissionError);
    expect(await row(mine)).toMatchObject({ title: "Eve's", status: "todo" });
  });

  it("employees can't even see a colleague's task (phase 3), let alone change it", async () => {
    expect(await as("emp", (tx) => getTask(tx, wsA, eds))).toBeNull();
    await expect(as("emp", (tx) => setTaskStatus(tx, actor("emp"), wsA, eds, "in_progress"))).rejects.toThrow(/can't see it/);
    await expect(as("emp", (tx) => updateTaskDetails(tx, actor("emp"), wsA, eds, { title: "x", description: null, priority: "low", dueDate: null }))).rejects.toThrow(/can't see it/);
    expect((await row(eds)).title).toBe("Ed's");
  });

  it("managers can't edit or move someone else's task (0013)", async () => {
    await expect(as("manager", (tx) => setTaskStatus(tx, actor("manager"), wsA, eds, "in_review"))).rejects.toBeInstanceOf(PermissionError);
    await expect(as("manager", (tx) => updateTaskDetails(tx, actor("manager"), wsA, eds, { title: "Managed", description: null, priority: "low", dueDate: null }))).rejects.toBeInstanceOf(PermissionError);
    expect(await row(eds)).toMatchObject({ title: "Ed's", status: "todo" });
  });

  it("an admin edits any task's details, but nobody completes a task assigned to themselves", async () => {
    await as("admin", (tx) => updateTaskDetails(tx, actor("admin"), wsA, eds, { title: "Ed's (edited)", description: "Notes", priority: "high", dueDate: "2026-12-01" }));
    expect(await row(eds)).toMatchObject({ title: "Ed's (edited)", priority: "high", dueDate: "2026-12-01" });
    await expect(as("admin", (tx) => setTaskStatus(tx, actor("admin"), wsA, adminOwn, "done"))).rejects.toThrow(/approve your own task/);
    // Even past the app rule (forged), the database refuses self-approval.
    await as("admin", (tx) => setTaskStatus(tx, actor("admin"), wsA, adminOwn, "in_review"));
    const sneaky: Actor = { userId: U.admin, role: "owner" };
    await expect(as("admin", (tx) => setTaskStatus(tx, { ...sneaky, userId: U.admin }, wsA, adminOwn, "done"))).rejects.toThrow();
    // Nor through a review: nobody reviews their own task.
    await expect(as("admin", (tx) => reviewTask(tx, actor("admin"), wsA, adminOwn, "approved", null))).rejects.toThrow(/assigned to you/);
    await expect(as("admin", (tx) => reviewTask(tx, actor("admin"), wsA, adminOwn, "rejected", "Not good enough"))).rejects.toThrow(/assigned to you/);
    expect((await row(adminOwn)).status).toBe("in_review");
  });
});

describe("assigning", () => {
  let open = "";
  beforeAll(async () => {
    ({ id: open } = await as("admin", (tx) => createTask(tx, actor("admin"), wsA, draft({ title: "Unassigned task" }))));
  });

  it("employees can't take or hand off tasks (0013); unassigned tasks aren't even visible to them (phase 3)", async () => {
    await expect(as("emp", (tx) => assignTask(tx, actor("emp"), wsA, open, U.emp))).rejects.toThrow(/can't see it/);
    await expect(as("emp2", (tx) => assignTask(tx, actor("emp2"), wsA, open, U.emp2))).rejects.toThrow(/can't see it/);
    expect((await row(open)).assigneeId).toBeNull();
  });

  it("managers can't assign (0013)", async () => {
    await expect(as("manager", (tx) => assignTask(tx, actor("manager"), wsA, open, U.emp))).rejects.toBeInstanceOf(PermissionError);
    expect((await row(open)).assigneeId).toBeNull();
  });

  it("a forged admin role is still stopped by the database", async () => {
    const forged: Actor = { userId: U.emp, role: "admin" };
    await expect(as("emp", (tx) => assignTask(tx, forged, wsA, open, U.emp))).rejects.toThrow();
    // ...also on a task they can see: the database refuses the assignment.
    const own = await as("admin", (tx) => createTask(tx, actor("admin"), wsA, draft({ title: "Emp's to keep", assigneeId: U.emp })));
    await expect(as("emp", (tx) => assignTask(tx, forged, wsA, own.id, U.emp2))).rejects.toThrow();
    expect((await row(own.id)).assigneeId).toBe(U.emp);
    expect((await row(open)).assigneeId).toBeNull();
  });

  it("an admin assigns, reassigns and unassigns", async () => {
    await as("admin", (tx) => assignTask(tx, actor("admin"), wsA, open, U.emp));
    expect((await row(open)).assigneeId).toBe(U.emp);
    await as("admin", (tx) => assignTask(tx, actor("admin"), wsA, open, U.emp2));
    expect((await row(open)).assigneeId).toBe(U.emp2);
    await as("admin", (tx) => assignTask(tx, actor("admin"), wsA, open, null));
    expect((await row(open)).assigneeId).toBeNull();
  });

  it("can't touch another workspace's task", async () => {
    await expect(as("admin", (tx) => assignTask(tx, actor("admin"), wsA, taskB, U.manager))).rejects.toThrow(UserFacingError);
    expect(await as("admin", (tx) => getTask(tx, wsA, taskB))).toBeNull();
  });
});

describe("deleting tasks", () => {
  it("managers can't, admins can (comments go too)", async () => {
    const t = await as("admin", (tx) => createTask(tx, actor("admin"), wsA, draft({ title: "To delete" })));
    await as("admin", (tx) => addComment(tx, actor("admin"), wsA, t.id, "bye"));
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
    ({ id: task } = await as("admin", (tx) => createTask(tx, actor("admin"), wsA, draft({ title: "Discuss", assigneeId: U.emp }))));
  });

  it("the assignee and the department's manager comment; list is oldest first with author names", async () => {
    eveComment = (await as("emp", (tx) => addComment(tx, actor("emp"), wsA, task, "On it")))!;
    await as("manager", (tx) => addComment(tx, actor("manager"), wsA, task, "Need help?"));
    // A colleague can't see the task, so can't comment on it (phase 3).
    await expect(as("emp2", (tx) => addComment(tx, actor("emp2"), wsA, task, "Me too"))).rejects.toThrow(/can't see it/);
    const list = await as("manager", (tx) => listComments(tx, wsA, task));
    expect(list.map((c) => [c.authorName, c.body])).toEqual([["Eve Employee", "On it"], ["Max Manager", "Need help?"]]);
    expect(await as("emp2", (tx) => listComments(tx, wsA, task))).toEqual([]);
  });

  it("authors edit their own; others can't edit or delete", async () => {
    await as("emp", (tx) => editComment(tx, actor("emp"), wsA, eveComment, "On it, done by Friday"));
    await expect(as("emp2", (tx) => editComment(tx, actor("emp2"), wsA, eveComment, "hijack"))).rejects.toThrow();
    await expect(as("emp2", (tx) => deleteComment(tx, actor("emp2"), wsA, eveComment))).rejects.toThrow();
    await expect(as("manager", (tx) => editComment(tx, actor("manager"), wsA, eveComment, "manager edit"))).rejects.toBeInstanceOf(PermissionError);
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
    expect(await titles("emp", {})).toEqual(["Discuss", "Emp's to keep", "Eve's", "Second"]);
    expect(await titles("emp", { view: "reported" })).toEqual([]);
    expect(await titles("admin", { view: "reported" })).toEqual(expect.arrayContaining(["First", "Second", "Discuss"]));
    // Employees don't see unassigned tasks (phase 3); the department's manager does.
    expect(await titles("emp", { view: "unassigned" })).toEqual([]);
    expect(await titles("manager", { view: "unassigned" })).toEqual(expect.arrayContaining(["First", "Unassigned task"]));
    expect(await titles("manager", { view: "all", status: "open", q: "PA-1" })).toEqual(expect.arrayContaining(["First"]));
    const all = await as("emp", (tx) => listTasks(tx, wsA, U.emp, q({ view: "all", status: "all" })));
    expect(all.rows.every((r) => r.projectKey === "PA")).toBe(true); // never workspace B's task
  });
});
