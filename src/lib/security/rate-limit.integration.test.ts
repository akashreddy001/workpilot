import { randomUUID } from "node:crypto";

import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { db } from "@/db";
import { withRls } from "@/db/rls";
import { projects, tasks, workspaceMembers, workspaces } from "@/db/schema";
import type { SessionUser } from "@/lib/auth/dal";
import type { Actor } from "@/lib/auth/permissions";
import { addComment } from "@/lib/tasks/mutations";

import { recentCounts } from "./rate-limit";

// Rate limits counted from the caller's own rows, through the app's own
// comment code, against the real database.

const me = randomUUID();
const other = randomUUID();
let ws = "";
let taskId = "";
let otherTask = "";
const session = (id: string): SessionUser => ({ id, email: null, claims: { sub: id, role: "authenticated" } });

beforeAll(async () => {
  for (const id of [me, other]) {
    await db.execute(sql`insert into auth.users (instance_id, id, aud, role, email, raw_user_meta_data, created_at, updated_at)
      values ('00000000-0000-0000-0000-000000000000', ${id}, 'authenticated', 'authenticated',
              ${`rl-${id.slice(0, 8)}@itest.workpilot.test`}, ${JSON.stringify({ name: "RL" })}::jsonb, now(), now())`);
  }
  [{ id: ws }] = await db.insert(workspaces).values({ name: "RL itest", slug: `rl-itest-${me.slice(0, 8)}` }).returning({ id: workspaces.id });
  await db.insert(workspaceMembers).values([
    { workspaceId: ws, userId: me, role: "member" },
    { workspaceId: ws, userId: other, role: "member" },
  ]);
  const [p] = await db.insert(projects).values({ workspaceId: ws, key: "RL", name: "Rate limits" }).returning({ id: projects.id });
  // Employees comment on tasks assigned to them (phase 3).
  [{ id: taskId }] = await db.insert(tasks).values({ projectId: p.id, title: "Chatty", reporterId: me, assigneeId: me }).returning({ id: tasks.id });
  [{ id: otherTask }] = await db.insert(tasks).values({ projectId: p.id, title: "Quiet", reporterId: me, assigneeId: other }).returning({ id: tasks.id });
});

afterAll(async () => {
  if (ws) await db.delete(workspaces).where(eq(workspaces.id, ws));
  await db.execute(sql`delete from auth.users where id in (${me}, ${other})`);
});

describe("rate limits", () => {
  it("counts the caller's rows in every window, not just the last", async () => {
    const actor: Actor = { userId: me, role: "member" };
    for (let i = 0; i < 3; i++) await withRls(session(me), (tx) => addComment(tx, actor, ws, taskId, `hello ${i}`));
    expect(await withRls(session(me), (tx) => recentCounts(tx, "comment", me))).toEqual([3, 3]);
    expect(await withRls(session(other), (tx) => recentCounts(tx, "comment", other))).toEqual([0, 0]);
  });

  it("the 11th comment within a minute is refused with a friendly message; others are unaffected", async () => {
    const actor: Actor = { userId: me, role: "member" };
    for (let i = 3; i < 10; i++) await withRls(session(me), (tx) => addComment(tx, actor, ws, taskId, `hello ${i}`));
    await expect(withRls(session(me), (tx) => addComment(tx, actor, ws, taskId, "one too many"))).rejects.toThrow(/commenting very quickly/);
    const otherActor: Actor = { userId: other, role: "member" };
    await expect(withRls(session(other), (tx) => addComment(tx, otherActor, ws, otherTask, "still fine"))).resolves.toBeTruthy();
  });
});
