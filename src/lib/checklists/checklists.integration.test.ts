// Stage 11: checklists and labels through the app's own data functions, as
// real users under RLS, against the development database (migration 0011).
// Creates throwaway users (…@itest.workpilot.test) and workspaces
// (cl-a/b-<tag>) and removes them afterwards.
import { randomUUID } from "node:crypto";

import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { db } from "@/db";
import { withRls } from "@/db/rls";
import { departments, projects, tasks, workspaceMembers, workspaces } from "@/db/schema";
import type { SessionUser } from "@/lib/auth/dal";
import { PermissionError, type Actor, type Role } from "@/lib/auth/permissions";
import { createLabel, deleteLabel, labelsForTasks, listLabels, setTaskLabel, updateLabel } from "@/lib/labels/data";
import { exportTasks, listBoardTasks, listTasks } from "@/lib/tasks/queries";
import { taskListQuerySchema } from "@/lib/tasks/schemas";

import {
  addChecklistItem,
  checklistSummaries,
  deleteChecklistItem,
  listChecklist,
  moveChecklistItem,
  renameChecklistItem,
  setChecklistItemDone,
} from "./data";

const tag = randomUUID().slice(0, 8);
const U = { adm: randomUUID(), mgr: randomUUID(), emp: randomUUID(), emp2: randomUUID(), bOwner: randomUUID() };
type Who = keyof typeof U;
const role: Record<Who, Role> = { adm: "admin", mgr: "manager", emp: "member", emp2: "member", bOwner: "owner" };
let wsA = "";
let wsB = "";
let taskMine = ""; // assigned to emp
let taskOther = ""; // assigned to emp2
let taskOpen = ""; // unassigned
let taskB = "";

const session = (id: string): SessionUser => ({
  id, email: `${id}@itest.workpilot.test`, claims: { sub: id, role: "authenticated", aud: "authenticated" },
});
const actor = (k: Who, r: Role = role[k]): Actor => ({ userId: U[k], role: r });
const as = <T>(k: Who, fn: Parameters<typeof withRls<T>>[1]) => withRls(session(U[k]), fn);
const q = (input: Record<string, string> = {}) => taskListQuerySchema.parse({ view: "all", status: "all", ...input });

beforeAll(async () => {
  const names: Record<Who, string> = { adm: "Ada Admin", mgr: "Max Manager", emp: "Eve Employee", emp2: "Emil Other", bOwner: "Bea B" };
  for (const k of Object.keys(U) as Who[]) {
    await db.execute(sql`
      insert into auth.users (instance_id, id, aud, role, email, raw_user_meta_data, created_at, updated_at)
      values ('00000000-0000-0000-0000-000000000000', ${U[k]}, 'authenticated', 'authenticated',
              ${`${U[k]}@itest.workpilot.test`}, ${JSON.stringify({ name: names[k] })}::jsonb, now(), now())`);
  }
  [{ id: wsA }] = await db.insert(workspaces).values({ name: "CL A", slug: `cl-a-${tag}` }).returning({ id: workspaces.id });
  [{ id: wsB }] = await db.insert(workspaces).values({ name: "CL B", slug: `cl-b-${tag}` }).returning({ id: workspaces.id });
  await db.insert(workspaceMembers).values([
    { workspaceId: wsA, userId: U.adm, role: "admin" },
    { workspaceId: wsA, userId: U.mgr, role: "manager" },
    { workspaceId: wsA, userId: U.emp, role: "member" },
    { workspaceId: wsA, userId: U.emp2, role: "member" },
    { workspaceId: wsB, userId: U.bOwner, role: "owner" },
  ]);
  // Phase 3: one department holds the project and its people, so the manager monitors it.
  const [dept] = await db.insert(departments).values({ workspaceId: wsA, name: "Records" }).returning({ id: departments.id });
  for (const u of [U.mgr, U.emp, U.emp2]) {
    await db.execute(sql`update public.workspace_members set department_id = ${dept.id}::uuid where workspace_id = ${wsA}::uuid and user_id = ${u}::uuid`);
  }
  const [p] = await db.insert(projects).values({ workspaceId: wsA, key: "CL", name: "Checklists", departmentId: dept.id }).returning({ id: projects.id });
  const [pb] = await db.insert(projects).values({ workspaceId: wsB, key: "B", name: "B" }).returning({ id: projects.id });
  [{ id: taskMine }] = await db.insert(tasks).values({ projectId: p.id, title: "Mine", assigneeId: U.emp, reporterId: U.mgr }).returning({ id: tasks.id });
  [{ id: taskOther }] = await db.insert(tasks).values({ projectId: p.id, title: "Other", assigneeId: U.emp2, reporterId: U.mgr }).returning({ id: tasks.id });
  [{ id: taskOpen }] = await db.insert(tasks).values({ projectId: p.id, title: "Open", reporterId: U.mgr }).returning({ id: tasks.id });
  [{ id: taskB }] = await db.insert(tasks).values({ projectId: pb.id, title: "B task", assigneeId: U.bOwner }).returning({ id: tasks.id });
});

afterAll(async () => {
  await db.execute(sql`delete from public.workspaces where id in (${wsA}::uuid, ${wsB}::uuid)`);
  for (const id of Object.values(U)) await db.execute(sql`delete from auth.users where id = ${id}::uuid`);
});

describe("checklists", () => {
  it("an admin builds a checklist; items come back in order (0013)", async () => {
    for (const body of ["Outline", "Draft", "Review"]) await as("adm", (tx) => addChecklistItem(tx, actor("adm"), wsA, taskMine, body));
    const items = await as("mgr", (tx) => listChecklist(tx, wsA, taskMine)); // the department's manager can see
    expect(items.map((i) => i.body)).toEqual(["Outline", "Draft", "Review"]);
    expect(await as("emp2", (tx) => listChecklist(tx, wsA, taskMine))).toEqual([]); // a colleague can't (phase 3)
  });

  it("the assignee, colleagues and managers can't add items (app rule); a forged role is refused by the database (0013)", async () => {
    await expect(as("emp", (tx) => addChecklistItem(tx, actor("emp"), wsA, taskMine, "x"))).rejects.toThrow(/Only owners and admins can add/);
    await expect(as("emp2", (tx) => addChecklistItem(tx, actor("emp2"), wsA, taskMine, "x"))).rejects.toThrow(/can't see it/);
    await expect(as("mgr", (tx) => addChecklistItem(tx, actor("mgr"), wsA, taskOpen, "x"))).rejects.toThrow(/Only owners and admins can add/);
    await expect(as("emp", (tx) => addChecklistItem(tx, actor("emp", "admin"), wsA, taskMine, "x"))).rejects.toBeInstanceOf(PermissionError);
  });

  it("another workspace can't see or add", async () => {
    expect(await as("bOwner", (tx) => listChecklist(tx, wsA, taskMine))).toEqual([]);
    await expect(as("bOwner", (tx) => addChecklistItem(tx, actor("bOwner"), wsA, taskMine, "x"))).rejects.toThrow(/doesn't exist/);
  });

  it("ticking records who and when; summaries count it", async () => {
    const [first] = await as("emp", (tx) => listChecklist(tx, wsA, taskMine));
    await as("emp", (tx) => setChecklistItemDone(tx, actor("emp"), wsA, first.id, true));
    await as("emp", (tx) => setChecklistItemDone(tx, actor("emp"), wsA, first.id, true)); // setting again changes nothing
    const [after] = await as("emp", (tx) => listChecklist(tx, wsA, taskMine));
    expect(after).toMatchObject({ isDone: true, completedByName: "Eve Employee" });
    expect(after.completedAt).toBeInstanceOf(Date);
    const summary = await as("mgr", (tx) => checklistSummaries(tx, wsA, [taskMine, taskOther]));
    expect(summary.get(taskMine)).toEqual({ done: 1, total: 3 });
    expect(summary.has(taskOther)).toBe(false);
    // A colleague can't even see the item (phase 3); the manager sees it but can't tick it.
    await expect(as("emp2", (tx) => setChecklistItemDone(tx, actor("emp2"), wsA, first.id, false))).rejects.toThrow(/no longer exists/);
    await expect(as("mgr", (tx) => setChecklistItemDone(tx, actor("mgr"), wsA, first.id, false))).rejects.toThrow(/Only the person assigned to this task/);
  });

  it("the assignee can't rename, reorder or delete items, even with a forged role (0013)", async () => {
    const items = await as("emp", (tx) => listChecklist(tx, wsA, taskMine));
    await expect(as("emp", (tx) => renameChecklistItem(tx, actor("emp"), wsA, items[1].id, "Renamed"))).rejects.toThrow(/Only owners and admins/);
    await expect(as("emp", (tx) => moveChecklistItem(tx, actor("emp"), wsA, items[2].id, "up"))).rejects.toThrow(/Only owners and admins/);
    await expect(as("emp", (tx) => deleteChecklistItem(tx, actor("emp"), wsA, items[0].id))).rejects.toThrow(/Only owners and admins/);
    await expect(as("emp", (tx) => renameChecklistItem(tx, actor("emp", "admin"), wsA, items[1].id, "Forged"))).rejects.toBeInstanceOf(PermissionError);
    expect((await as("emp", (tx) => listChecklist(tx, wsA, taskMine))).map((i) => i.body)).toEqual(["Outline", "Draft", "Review"]);
  });

  it("an admin renames, moves up/down (swapping neighbours), and deletes", async () => {
    const items = await as("adm", (tx) => listChecklist(tx, wsA, taskMine));
    await as("adm", (tx) => renameChecklistItem(tx, actor("adm"), wsA, items[1].id, "First draft"));
    expect(await as("adm", (tx) => moveChecklistItem(tx, actor("adm"), wsA, items[2].id, "up"))).toBe(true);
    expect((await as("emp", (tx) => listChecklist(tx, wsA, taskMine))).map((i) => i.body)).toEqual(["Outline", "Review", "First draft"]);
    expect(await as("adm", (tx) => moveChecklistItem(tx, actor("adm"), wsA, items[0].id, "up"))).toBe(false); // already first
    await expect(as("mgr", (tx) => deleteChecklistItem(tx, actor("mgr"), wsA, items[0].id))).rejects.toThrow(/Only owners and admins/);
    await as("adm", (tx) => deleteChecklistItem(tx, actor("adm"), wsA, items[0].id));
    expect((await as("emp", (tx) => listChecklist(tx, wsA, taskMine))).map((i) => i.body)).toEqual(["Review", "First draft"]);
  });
});

describe("labels", () => {
  let bug = "";
  let design = "";
  let bLabel = "";

  it("admins create labels; managers and employees can't; names are unique ignoring capitals (0013)", async () => {
    bug = await as("adm", (tx) => createLabel(tx, actor("adm"), wsA, { name: "Bug", color: "red" }));
    design = await as("adm", (tx) => createLabel(tx, actor("adm"), wsA, { name: "Design", color: "blue" }));
    await expect(as("mgr", (tx) => createLabel(tx, actor("mgr"), wsA, { name: "Mgr", color: "gray" }))).rejects.toThrow(/Only owners and admins can manage labels/);
    bLabel = await as("bOwner", (tx) => createLabel(tx, actor("bOwner"), wsB, { name: "B only", color: "green" }));
    await expect(as("emp", (tx) => createLabel(tx, actor("emp"), wsA, { name: "Mine", color: "gray" }))).rejects.toThrow(/Only owners and admins can manage labels/);
    await expect(as("adm", (tx) => createLabel(tx, actor("adm"), wsA, { name: "BUG", color: "gray" }))).rejects.toThrow(/already exists/);
    expect((await as("emp", (tx) => listLabels(tx, wsA))).map((l) => l.name)).toEqual(["Bug", "Design"]);
  });

  it("admins label tasks; assignees, colleagues and managers can't; labels from another workspace are refused (0013)", async () => {
    await as("adm", (tx) => setTaskLabel(tx, actor("adm"), wsA, taskMine, bug, true));
    await as("adm", (tx) => setTaskLabel(tx, actor("adm"), wsA, taskMine, bug, true)); // adding twice is fine
    await as("adm", (tx) => setTaskLabel(tx, actor("adm"), wsA, taskOther, design, true));
    await expect(as("emp", (tx) => setTaskLabel(tx, actor("emp"), wsA, taskMine, design, true))).rejects.toThrow(/Only owners and admins can change a task's labels/);
    await expect(as("emp2", (tx) => setTaskLabel(tx, actor("emp2"), wsA, taskMine, design, true))).rejects.toThrow(/can't see it|Only owners and admins can change a task's labels/);
    await expect(as("mgr", (tx) => setTaskLabel(tx, actor("mgr"), wsA, taskMine, design, true))).rejects.toThrow(/Only owners and admins can change a task's labels/);
    await expect(as("adm", (tx) => setTaskLabel(tx, actor("adm"), wsA, taskMine, bLabel, true))).rejects.toThrow(/no longer exists/);
    const map = await as("mgr", (tx) => labelsForTasks(tx, wsA, [taskMine, taskOther, taskB]));
    expect(map.get(taskMine)?.map((l) => l.name)).toEqual(["Bug"]);
    expect(map.get(taskOther)?.map((l) => l.name)).toEqual(["Design"]);
    expect(map.has(taskB)).toBe(false);
  });

  it("the task list and board filter by label", async () => {
    const { rows } = await as("emp", (tx) => listTasks(tx, wsA, U.emp, q({ label: bug })));
    expect(rows.map((r) => r.title)).toEqual(["Mine"]);
    const board = await as("mgr", (tx) => listBoardTasks(tx, wsA, U.mgr, q({ label: design })));
    expect(board.columns.todo.map((c) => c.title)).toEqual(["Other"]);
    // A label from another workspace finds nothing.
    expect((await as("emp", (tx) => listTasks(tx, wsA, U.emp, q({ label: bLabel })))).total).toBe(0);
  });

  it("the CSV export adds Labels and Checklist (\"1 of 2\", not a date-like 1/2)", async () => {
    const rows = await as("mgr", (tx) => exportTasks(tx, wsA));
    const mine = rows.find((r) => r.title === "Mine");
    expect(mine).toMatchObject({ labels: "Bug", checklist: "0 of 2" });
    expect(rows.find((r) => r.title === "Open")).toMatchObject({ labels: null, checklist: null });
  });

  it("rename and recolour; deleting a label removes it from tasks", async () => {
    await expect(as("mgr", (tx) => updateLabel(tx, actor("mgr"), wsA, bug, { name: "Nope", color: "gray" }))).rejects.toThrow(/Only owners and admins/);
    await as("adm", (tx) => updateLabel(tx, actor("adm"), wsA, bug, { name: "Defect", color: "orange" }));
    expect((await as("emp", (tx) => labelsForTasks(tx, wsA, [taskMine]))).get(taskMine)).toEqual([{ id: bug, name: "Defect", color: "orange" }]);
    await expect(as("emp", (tx) => deleteLabel(tx, actor("emp"), wsA, bug))).rejects.toThrow(/Only owners and admins/);
    await as("adm", (tx) => deleteLabel(tx, actor("adm"), wsA, bug));
    expect((await as("emp", (tx) => labelsForTasks(tx, wsA, [taskMine]))).has(taskMine)).toBe(false);
    expect((await as("mgr", (tx) => listLabels(tx, wsA))).map((l) => l.name)).toEqual(["Design"]);
  });
});
