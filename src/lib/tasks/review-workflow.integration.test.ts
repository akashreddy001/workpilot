import { randomUUID } from "node:crypto";

import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { db } from "@/db";
import { withRls } from "@/db/rls";
import { departments, projectAccess, projects, taskAttachments, tasks, workspaceMembers, workspaces } from "@/db/schema";
import { listMine, listToReview } from "@/lib/dashboard/today-queries";
import { finishUpload, startUpload } from "@/lib/attachments/attachments";
import type { SessionUser } from "@/lib/auth/dal";
import { PermissionError, canReviewTask, type Actor, type Role } from "@/lib/auth/permissions";
import { addChecklistItem, listChecklist, setChecklistItemDone } from "@/lib/checklists/data";
import { digestItems } from "@/lib/notifications/digest";
import { listNotifications } from "@/lib/notifications/queries";

import { addComment, reviewTask, setTaskStatus } from "./mutations";
import { getTask, listBoardTasks, listTasks } from "./queries";
import { listTaskReviews } from "./reviews";
import { taskListQuerySchema } from "./schemas";

// The review workflow through the app's own functions (migration 0024):
// managers review their department's work, submitted work is locked, and
// changes can go back to In progress or To do. Invented people only.

const tag = randomUUID().slice(0, 8);
const U = { owner: randomUUID(), admin: randomUUID(), mgr: randomUUID(), otherMgr: randomUUID(), emp: randomUUID() };
type Who = keyof typeof U;
const ROLE: Record<Who, Role> = { owner: "owner", admin: "admin", mgr: "manager", otherMgr: "manager", emp: "member" };
const NAME: Record<Who, string> = { owner: "Rita Owner", admin: "Rob Admin", mgr: "Mona Manager", otherMgr: "Otis Othermanager", emp: "Eli Employee" };
let ws = "";
let project = "";
let task = "";
let item = "";

const session = (w: Who): SessionUser => ({ id: U[w], email: `${U[w]}@itest.workpilot.test`, claims: { sub: U[w], role: "authenticated" } });
const actor = (w: Who): Actor => ({ userId: U[w], role: ROLE[w] });
const as = <T>(w: Who, fn: Parameters<typeof withRls<T>>[1]) => withRls(session(w), fn);
const status = async () => (await db.select({ s: tasks.status }).from(tasks).where(eq(tasks.id, task)))[0].s;
const move = (w: Who, to: "todo" | "in_progress" | "in_review" | "done") => as(w, (tx) => setTaskStatus(tx, actor(w), ws, task, to));
const review = (w: Who, decision: "approved" | "rejected" | "reopened", note: string | null = null, to: "in_progress" | "todo" | null = null) =>
  as(w, (tx) => reviewTask(tx, actor(w), ws, task, decision, note, to));
const tick = (w: Who, done: boolean) => as(w, (tx) => setChecklistItemDone(tx, actor(w), ws, item, done));
const upload = (w: Who) => as(w, (tx) => startUpload(tx, actor(w), ws, task, { name: "proof.pdf", size: 100 }));
const submit = async () => {
  await move("emp", "in_progress");
  await move("emp", "in_review");
};

beforeAll(async () => {
  for (const w of Object.keys(U) as Who[]) {
    await db.execute(sql`insert into auth.users (instance_id, id, aud, role, email, raw_user_meta_data, created_at, updated_at)
      values ('00000000-0000-0000-0000-000000000000', ${U[w]}, 'authenticated', 'authenticated', ${`${U[w]}@itest.workpilot.test`}, ${JSON.stringify({ name: NAME[w] })}::jsonb, now(), now())`);
  }
  [{ id: ws }] = await db.insert(workspaces).values({ name: "Review itest", slug: `review-itest-${tag}` }).returning({ id: workspaces.id });
  const [ops] = await db.insert(departments).values({ workspaceId: ws, name: "Operations" }).returning({ id: departments.id });
  const [legal] = await db.insert(departments).values({ workspaceId: ws, name: "Legal" }).returning({ id: departments.id });
  await db.insert(workspaceMembers).values(
    (Object.keys(U) as Who[]).map((w) => ({
      workspaceId: ws, userId: U[w], role: ROLE[w], departmentId: w === "otherMgr" ? legal.id : w === "mgr" || w === "emp" ? ops.id : null,
    })),
  );
  [{ id: project }] = await db.insert(projects).values({ workspaceId: ws, key: "RV", name: "Reviews", departmentId: ops.id }).returning({ id: projects.id });
  // The Legal manager was given access to this Operations project.
  await db.insert(projectAccess).values({ projectId: project, userId: U.otherMgr, workspaceId: ws, grantedBy: U.owner });
});

beforeEach(async () => {
  [{ id: task }] = await db.insert(tasks).values({ projectId: project, title: "Prepare the report", assigneeId: U.emp, reporterId: U.admin }).returning({ id: tasks.id });
  item = await as("admin", (tx) => addChecklistItem(tx, actor("admin"), ws, task, "Check the figures"));
});

afterAll(async () => {
  if (ws) await db.delete(workspaces).where(eq(workspaces.id, ws));
  await db.execute(sql`delete from auth.users where id in ${sql.raw(`('${Object.values(U).join("','")}')`)}`);
});

describe("a manager reviews their department's work", () => {
  it("full round: start, submit, changes requested, resume, resubmit, approved", async () => {
    await move("emp", "in_progress");
    expect(await status()).toBe("in_progress");
    await move("emp", "in_review");

    const inbox = await as("mgr", (tx) => listNotifications(tx, U.mgr, ws));
    expect(inbox.find((n) => n.taskId === task && n.type === "task_submitted")).toMatchObject({ actorId: U.emp });
    expect((await as("mgr", (tx) => listToReview(tx, ws))).tasks.map((t) => t.id)).toContain(task);

    await expect(review("mgr", "rejected", " ")).rejects.toMatchObject({ field: "note" });
    await review("mgr", "rejected", "Add the March figures", "in_progress");
    expect(await status()).toBe("in_progress");

    const back = await as("emp", (tx) => listNotifications(tx, U.emp, ws));
    expect(back.find((n) => n.taskId === task && n.type === "task_rejected")).toMatchObject({ actorId: U.mgr, preview: "Add the March figures" });
    expect((await as("emp", (tx) => listMine(tx, ws, U.emp))).tasks.find((t) => t.id === task)?.sentBack).toEqual({ note: "Add the March figures", by: "Mona Manager" });

    await tick("emp", true);
    await move("emp", "in_review");
    await review("mgr", "approved", "Thank you");
    expect(await status()).toBe("done");

    const history = await as("emp", (tx) => listTaskReviews(tx, ws, task));
    expect(history.map((r) => [r.decision, r.note, r.returnTo, r.reviewerName])).toEqual([
      ["approved", "Thank you", null, "Mona Manager"],
      ["rejected", "Add the March figures", "in_progress", "Mona Manager"],
    ]);
    expect((await as("emp", (tx) => listChecklist(tx, ws, task)))[0].isDone).toBe(true);
    await expect(review("mgr", "reopened")).rejects.toBeInstanceOf(PermissionError);
    await review("admin", "reopened");
    expect(await status()).toBe("in_progress");
  });

  it("changes can be returned to To do; without a choice they go to In progress", async () => {
    await submit();
    await review("mgr", "rejected", "Please start again", "todo");
    expect(await status()).toBe("todo");
    await submit();
    await review("admin", "rejected", "One more thing");
    expect(await status()).toBe("in_progress");
  });

  it("a manager with access to another department's project sees the task but can't review it", async () => {
    await submit();
    const seen = await as("otherMgr", (tx) => getTask(tx, ws, task));
    expect(seen).toMatchObject({ id: task, departmentReviewer: false });
    expect(canReviewTask(actor("otherMgr"), seen!)).toBe(false);
    await expect(review("otherMgr", "approved")).rejects.toThrow(/managers of the task's department/);
    await expect(review("otherMgr", "rejected", "Not my department")).rejects.toBeInstanceOf(PermissionError);
    // Past the app's check with a forged role, the database still refuses.
    await expect(as("otherMgr", (tx) => reviewTask(tx, { userId: U.otherMgr, role: "admin" }, ws, task, "approved", null))).rejects.toBeInstanceOf(PermissionError);
    expect((await as("otherMgr", (tx) => listToReview(tx, ws))).tasks.map((t) => t.id)).not.toContain(task);
    expect((await as("otherMgr", (tx) => listNotifications(tx, U.otherMgr, ws))).filter((n) => n.taskId === task)).toEqual([]);
    expect(await status()).toBe("in_review");
  });

  it("a manager never reviews their own submission", async () => {
    await db.update(tasks).set({ assigneeId: U.mgr }).where(eq(tasks.id, task));
    await move("mgr", "in_progress");
    await move("mgr", "in_review");
    await expect(review("mgr", "approved")).rejects.toThrow(/assigned to you/);
    await expect(move("mgr", "in_progress")).rejects.toThrow(/locked/);
    // Reassigned while in review: still the work they submitted.
    await db.update(tasks).set({ assigneeId: U.emp }).where(eq(tasks.id, task));
    await expect(review("mgr", "approved")).rejects.toBeInstanceOf(PermissionError);
    await review("owner", "approved");
    expect(await status()).toBe("done");
  });

  it("a manager never reviews an owner's or admin's task; owners and admins do (0026)", async () => {
    const q = taskListQuerySchema.parse({ view: "review" });
    for (const [who, other] of [["admin", "owner"], ["owner", "admin"]] as const) {
      await db.update(tasks).set({ assigneeId: U[who], status: "in_progress" }).where(eq(tasks.id, task));
      await move(who, "in_review");
      expect(await as("mgr", (tx) => getTask(tx, ws, task))).toMatchObject({ id: task, departmentReviewer: false }); // still visible
      for (const decide of [() => review("mgr", "approved"), () => review("mgr", "rejected", "Please redo this")]) {
        await expect(decide()).rejects.toThrow(/reviewed by owners and admins only/);
      }
      // Past the app's check with a forged role, the database still refuses.
      await expect(as("mgr", (tx) => reviewTask(tx, { userId: U.mgr, role: "admin" }, ws, task, "approved", null))).rejects.toBeInstanceOf(PermissionError);
      await expect(as("mgr", (tx) => reviewTask(tx, { userId: U.mgr, role: "admin" }, ws, task, "rejected", "Please redo this"))).rejects.toBeInstanceOf(PermissionError);
      expect(await status()).toBe("in_review");
      expect((await as("mgr", (tx) => listTasks(tx, ws, U.mgr, q))).rows.some((r) => r.id === task)).toBe(false);
      expect((await digestItems(U.mgr, "2026-12-15")).some((i) => i.taskId === task && i.section === "review")).toBe(false);
      expect((await as("mgr", (tx) => listNotifications(tx, U.mgr, ws))).filter((n) => n.taskId === task && n.type === "task_submitted")).toEqual([]);
      await review(other, "rejected", "Add the source");
      await move(who, "in_review");
      await review(other, "approved");
      expect(await status()).toBe("done");
      await db.update(tasks).set({ status: "todo", completedAt: null }).where(eq(tasks.id, task));
    }
  });

  it("the list, board and daily digest show a reviewer exactly what they can review", async () => {
    await submit();
    const q = taskListQuerySchema.parse({ view: "review" });
    for (const [w, sees] of [["mgr", true], ["admin", true], ["owner", true], ["otherMgr", false], ["emp", false]] as const) {
      expect((await as(w, (tx) => listTasks(tx, ws, U[w], q))).rows.some((r) => r.id === task), `${w} list`).toBe(sees);
      expect((await as(w, (tx) => listBoardTasks(tx, ws, U[w], q))).columns.in_review.some((r) => r.id === task), `${w} board`).toBe(sees);
      expect((await digestItems(U[w], "2026-12-15")).some((i) => i.taskId === task && i.section === "review"), `${w} digest`).toBe(sees);
    }
  });
});

describe("submitted work is locked for the employee", () => {
  it("status, checklist and files are locked in review; comments stay open; returning it unlocks everything", async () => {
    const early = await upload("emp");
    await submit();

    for (const to of ["todo", "in_progress", "done"] as const) await expect(move("emp", to)).rejects.toBeInstanceOf(PermissionError);
    await expect(tick("emp", true)).rejects.toThrow(/checklist is locked/);
    await expect(upload("emp")).rejects.toThrow(/files are locked/);
    expect(await as("emp", (tx) => finishUpload(tx, early.id))).toBe(false);
    // A forged role gets past the app's checks; the database still refuses.
    const forged: Actor = { userId: U.emp, role: "admin" };
    await expect(as("emp", (tx) => setTaskStatus(tx, forged, ws, task, "cancelled"))).rejects.toThrow();
    await expect(as("emp", (tx) => setChecklistItemDone(tx, forged, ws, item, true))).rejects.toBeInstanceOf(PermissionError);
    await expect(as("emp", (tx) => startUpload(tx, forged, ws, task, { name: "late.pdf", size: 100 }))).rejects.toThrow();
    expect((await as("emp", (tx) => listChecklist(tx, ws, task)))[0].isDone).toBe(false);
    expect(await db.select().from(taskAttachments).where(eq(taskAttachments.taskId, task))).toHaveLength(1);
    await as("emp", (tx) => addComment(tx, actor("emp"), ws, task, "Ready when you are"));

    await review("mgr", "rejected", "Attach the source file", "todo");
    await tick("emp", true);
    await upload("emp");
    await move("emp", "in_progress");
    await move("emp", "in_review");
    expect(await status()).toBe("in_review");
  });

  it("owners and admins can still edit the checklist and files, and withdraw their own submission", async () => {
    await submit();
    for (const w of ["owner", "admin"] as const) {
      await tick(w, true);
      await tick(w, false);
      await upload(w);
    }
    await db.update(tasks).set({ assigneeId: U.admin, status: "in_review" }).where(eq(tasks.id, task));
    await move("admin", "in_progress");
    expect(await status()).toBe("in_progress");
  });
});
