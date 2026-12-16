import { randomUUID } from "node:crypto";

import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { db } from "@/db";
import { withRls } from "@/db/rls";
import { projects, tasks, workspaceMembers, workspaces } from "@/db/schema";
import type { SessionUser } from "@/lib/auth/dal";
import type { Actor } from "@/lib/auth/permissions";
import { todayIso } from "@/lib/dashboard/logic";
import { getProjectHealth } from "@/lib/dashboard/queries";
import { listMine, listTeamLate, listToReview, listUnassigned } from "@/lib/dashboard/today-queries";
import { listProjectWork } from "@/lib/projects/board";
import { getProject, listProjects } from "@/lib/projects/queries";
import { projectListQuerySchema } from "@/lib/projects/schemas";
import { reportQuerySchema } from "@/lib/reports/logic";
import { getProjectProgress, listOverdueTasks } from "@/lib/reports/queries";
import { reviewTask } from "@/lib/tasks/mutations";
import { getTask, listBoardTasks, listCalendarTasks, listTasks } from "@/lib/tasks/queries";
import { listTaskReviews } from "@/lib/tasks/reviews";
import { taskListQuerySchema } from "@/lib/tasks/schemas";

// Display names (commit 84ca00d): "Unnamed member" is only for a real person
// without a name. When there's no person at all (no assignee, no project
// owner, a reviewer whose account was deleted), the queries return null, so
// the UI can say "Unassigned" / "No owner" instead.

type Who = "owner" | "admin" | "nameless";
const ids = { owner: randomUUID(), admin: randomUUID(), nameless: randomUUID() } as Record<Who, string>;
const NAMES: Record<Who, string | null> = { owner: "DN Owner", admin: "DN Admin", nameless: null };
const UNNAMED = "Unnamed member";
const session = (w: Who): SessionUser => ({ id: ids[w], email: null, claims: { sub: ids[w], role: "authenticated" } });
const as = <T>(w: Who, fn: Parameters<typeof withRls<T>>[1]) => withRls(session(w), fn);
const DAY = 86_400_000;
const day = (n: number) => new Date(Date.now() + n * DAY).toISOString().slice(0, 10);
const today = todayIso();

let ws = "";
const P = { noOwner: "", namelessOwner: "" };
const T = { unassigned: "", nameless: "", inReview: "", sentBack: "" };
let adminDeleted = false;

beforeAll(async () => {
  for (const w of Object.keys(ids) as Who[]) {
    const meta = NAMES[w] ? { name: NAMES[w] } : {};
    await db.execute(sql`insert into auth.users (instance_id, id, aud, role, email, raw_user_meta_data, created_at, updated_at)
      values ('00000000-0000-0000-0000-000000000000', ${ids[w]}, 'authenticated', 'authenticated',
              ${`dn-${w}-${ids[w].slice(0, 8)}@itest.workpilot.test`}, ${JSON.stringify(meta)}::jsonb, now(), now())`);
  }
  [{ id: ws }] = await db
    .insert(workspaces)
    .values({ name: "Display names itest", slug: `dn-itest-${ids.owner.slice(0, 8)}` })
    .returning({ id: workspaces.id });
  await db.insert(workspaceMembers).values([
    { workspaceId: ws, userId: ids.owner, role: "owner" },
    { workspaceId: ws, userId: ids.admin, role: "admin" },
    { workspaceId: ws, userId: ids.nameless, role: "member" },
  ]);
  [{ id: P.noOwner }] = await db
    .insert(projects)
    .values({ workspaceId: ws, key: "NOO", name: "No owner", dueDate: day(30) })
    .returning({ id: projects.id });
  [{ id: P.namelessOwner }] = await db
    .insert(projects)
    .values({ workspaceId: ws, key: "NAM", name: "Nameless owner", ownerId: ids.nameless, dueDate: day(40) })
    .returning({ id: projects.id });

  const insert = async (v: typeof tasks.$inferInsert) => (await db.insert(tasks).values(v).returning({ id: tasks.id }))[0].id;
  // No assignee and no reporter at all.
  T.unassigned = await insert({ projectId: P.noOwner, title: "Unassigned late", dueDate: day(-3) });
  // Assigned to and reported by a real person without a name.
  T.nameless = await insert({ projectId: P.namelessOwner, title: "Nameless late", assigneeId: ids.nameless, reporterId: ids.nameless, dueDate: day(-2) });
  T.inReview = await insert({ projectId: P.namelessOwner, title: "Nameless in review", status: "in_review", assigneeId: ids.nameless, reporterId: ids.owner, dueDate: day(2) });
  T.sentBack = await insert({ projectId: P.namelessOwner, title: "Nameless sent back", status: "in_review", assigneeId: ids.nameless, reporterId: ids.owner, dueDate: day(3) });

  // The admin requests changes, then their account is deleted: the review
  // keeps its row, with reviewer_id set to null.
  const admin: Actor = { userId: ids.admin, role: "admin" };
  await as("admin", (tx) => reviewTask(tx, admin, ws, T.sentBack, "rejected", "Please add the missing pages."));
  await db.execute(sql`delete from auth.users where id = ${ids.admin}`);
  adminDeleted = true;
});

afterAll(async () => {
  if (ws) await db.delete(workspaces).where(eq(workspaces.id, ws));
  await db.execute(sql`delete from auth.users where id in (${ids.owner}, ${ids.admin}, ${ids.nameless})`);
});

const byTitle = <R extends { title: string }>(rows: R[], title: string) => {
  const r = rows.find((x) => x.title === title);
  if (!r) throw new Error(`row "${title}" not found`);
  return r;
};
const byKey = <R extends { key: string }>(rows: R[], key: string) => {
  const r = rows.find((x) => x.key === key);
  if (!r) throw new Error(`project "${key}" not found`);
  return r;
};

describe("display names: null when nobody is there, 'Unnamed member' for a nameless person (84ca00d)", () => {
  it("fixture: the reviewer's account is gone", () => {
    expect(adminDeleted).toBe(true);
  });

  it("dashboard project health: owner", async () => {
    const rows = await as("owner", (tx) => getProjectHealth(tx, ws, today));
    expect(byKey(rows, "NOO").ownerName).toBeNull();
    expect(byKey(rows, "NAM").ownerName).toBe(UNNAMED);
  });

  it("Today's lists: assignee", async () => {
    const free = await as("owner", (tx) => listUnassigned(tx, ws));
    const late = await as("owner", (tx) => listTeamLate(tx, ws, ids.owner, today));
    expect(byTitle(free.tasks, "Unassigned late").assigneeName).toBeNull();
    expect(byTitle(late.tasks, "Nameless late").assigneeName).toBe(UNNAMED);
  });

  it("projects list and project page: owner", async () => {
    const rows = await as("owner", (tx) => listProjects(tx, ws, ids.owner, projectListQuerySchema.parse({}), today));
    expect(byKey(rows, "NOO").ownerName).toBeNull();
    expect(byKey(rows, "NAM").ownerName).toBe(UNNAMED);
    const noOwner = await as("owner", (tx) => getProject(tx, ws, P.noOwner, today));
    const nameless = await as("owner", (tx) => getProject(tx, ws, P.namelessOwner, today));
    expect(noOwner?.ownerName).toBeNull();
    expect(nameless?.ownerName).toBe(UNNAMED);
  });

  it("project's task list: assignee", async () => {
    const noOwner = await as("owner", (tx) => listProjectWork(tx, ws, P.noOwner));
    const nameless = await as("owner", (tx) => listProjectWork(tx, ws, P.namelessOwner));
    expect(byTitle(noOwner.todo.tasks, "Unassigned late").assigneeName).toBeNull();
    expect(byTitle(nameless.todo.tasks, "Nameless late").assigneeName).toBe(UNNAMED);
  });

  it("reports: project progress owner and overdue assignee", async () => {
    const q = reportQuerySchema.parse({});
    const progress = await as("owner", (tx) => getProjectProgress(tx, ws, today, q));
    expect(byKey(progress, "NOO").ownerName).toBeNull();
    expect(byKey(progress, "NAM").ownerName).toBe(UNNAMED);
    const { rows } = await as("owner", (tx) => listOverdueTasks(tx, ws, today, q));
    expect(byTitle(rows, "Unassigned late").assigneeName).toBeNull();
    expect(byTitle(rows, "Nameless late").assigneeName).toBe(UNNAMED);
  });

  it("task page: assignee and reporter", async () => {
    const none = await as("owner", (tx) => getTask(tx, ws, T.unassigned));
    expect(none).toMatchObject({ assigneeName: null, reporterName: null });
    const nameless = await as("owner", (tx) => getTask(tx, ws, T.nameless));
    expect(nameless).toMatchObject({ assigneeName: UNNAMED, reporterName: UNNAMED });
  });

  it("task list, board and calendar: assignee", async () => {
    const { rows } = await as("owner", (tx) => listTasks(tx, ws, ids.owner, taskListQuerySchema.parse({ view: "all" })));
    expect(byTitle(rows, "Unassigned late").assigneeName).toBeNull();
    expect(byTitle(rows, "Nameless late").assigneeName).toBe(UNNAMED);

    const board = await as("owner", (tx) => listBoardTasks(tx, ws, ids.owner, { view: "all", priority: undefined, q: "" }));
    const cards = Object.values(board.columns).flat();
    expect(byTitle(cards, "Unassigned late").assigneeName).toBeNull();
    expect(byTitle(cards, "Nameless late").assigneeName).toBe(UNNAMED);

    const cal = await as("owner", (tx) =>
      listCalendarTasks(tx, ws, ids.owner, { view: "all", status: "open", priority: undefined, q: "", label: undefined }, { start: day(-10), end: day(10) }),
    );
    expect(byTitle(cal.rows, "Unassigned late").assigneeName).toBeNull();
    expect(byTitle(cal.rows, "Nameless late").assigneeName).toBe(UNNAMED);
  });

  it("my tasks: a nameless person's own tasks show 'Unnamed member'", async () => {
    const { tasks: mine } = await as("nameless", (tx) => listMine(tx, ws, ids.nameless));
    expect(mine.length).toBeGreaterThan(0);
    for (const r of mine) expect(r.assigneeName).toBe(UNNAMED);
  });

  it("review history: a deleted reviewer is null, not 'Unnamed member'", async () => {
    const reviews = await as("owner", (tx) => listTaskReviews(tx, ws, T.sentBack));
    expect(reviews).toHaveLength(1);
    expect(reviews[0]).toMatchObject({ decision: "rejected", reviewerId: null, reviewerName: null });
  });

  it("review queues: a nameless assignee shows 'Unnamed member'", async () => {
    const awaiting = await as("owner", (tx) => listToReview(tx, ws));
    expect(byTitle(awaiting.tasks, "Nameless in review").assigneeName).toBe(UNNAMED);
    const mine = await as("nameless", (tx) => listMine(tx, ws, ids.nameless));
    expect(byTitle(mine.tasks, "Nameless sent back")).toMatchObject({ assigneeName: UNNAMED, sentBack: { by: null } });
  });
});
