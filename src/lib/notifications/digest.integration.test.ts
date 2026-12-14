import { randomUUID } from "node:crypto";

import { eq, inArray, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { db } from "@/db";
import { withRls } from "@/db/rls";
import { notificationDigests, projects, tasks, users, workspaceMembers, workspaces } from "@/db/schema";
import type { SessionUser } from "@/lib/auth/dal";
import type { Actor } from "@/lib/auth/permissions";
import type { EmailMessage, EmailResult, EmailSender } from "@/lib/email";
import { createTask } from "@/lib/tasks/mutations";

import { createTodaysDigests, digestItems, sendPendingDigests } from "./digest";

// Fixtures: one workspace with an owner (who reviews) and two employees. A
// fake sender records what would be emailed; nothing reaches Resend. Every
// call is scoped to these three people, so other data is never touched.
const U = { mgr: randomUUID(), emp: randomUUID(), emp2: randomUUID() };
const ids = Object.values(U);
let ws = "";
let projectId = "";
const ORIGIN = "https://app.itest";
const TODAY = new Date().toISOString().slice(0, 10);
const day = (offset: number) => new Date(Date.now() + offset * 86400000).toISOString().slice(0, 10);

const session = (id: string): SessionUser => ({ id, email: null, claims: { sub: id, role: "authenticated" } });
const owner: Actor = { userId: U.mgr, role: "owner" };

function fakeSender(results: EmailResult[] = []) {
  const sent: EmailMessage[] = [];
  const sender: EmailSender & { sent: EmailMessage[] } = {
    sent,
    send: vi.fn(async (m: EmailMessage): Promise<EmailResult> => {
      sent.push(m);
      return results.shift() ?? { sent: true };
    }),
  };
  return sender;
}
const send = (sender: EmailSender, limit = 100) => sendPendingDigests({ origin: ORIGIN, sender, limit, paceMs: 0, userIds: ids });
const create = (hour = 0) => createTodaysDigests({ userIds: ids, hour });
const digestOn = (id: string, on: boolean) => db.update(users).set({ emailDigest: on }).where(eq(users.id, id));
const digests = () =>
  db.select({ user: notificationDigests.userId, day: notificationDigests.digestDate, status: notificationDigests.status })
    .from(notificationDigests).where(inArray(notificationDigests.userId, ids));
/** Each test starts with no digests and everyone's digest off. */
const reset = async () => {
  await db.delete(notificationDigests).where(inArray(notificationDigests.userId, ids));
  await db.update(users).set({ emailDigest: false }).where(inArray(users.id, ids));
};

/** A task, then status and due date set directly (fixture shortcuts past the app's rules). */
async function task(title: string, assigneeId: string | null, dueDate: string | null, status: "todo" | "in_review" | "done" = "todo") {
  const t = await withRls(session(U.mgr), (tx) =>
    createTask(tx, owner, ws, { projectId, title, description: null, priority: "medium", assigneeId, dueDate: null }));
  await db.update(tasks).set({ dueDate, status }).where(eq(tasks.id, t.id));
  return t;
}

beforeAll(async () => {
  for (const [k, id] of Object.entries(U)) {
    await db.execute(sql`insert into auth.users (instance_id, id, aud, role, email, raw_user_meta_data, created_at, updated_at)
      values ('00000000-0000-0000-0000-000000000000', ${id}, 'authenticated', 'authenticated',
              ${`ndigest-${k}-${id.slice(0, 8)}@itest.workpilot.test`}, ${JSON.stringify({ name: `D ${k}` })}::jsonb, now(), now())`);
  }
  [{ id: ws }] = await db.insert(workspaces).values({ name: "Digest itest", slug: `ndigest-itest-${U.mgr.slice(0, 8)}` }).returning({ id: workspaces.id });
  await db.insert(workspaceMembers).values([
    { workspaceId: ws, userId: U.mgr, role: "owner" },
    { workspaceId: ws, userId: U.emp, role: "member" },
    { workspaceId: ws, userId: U.emp2, role: "member" },
  ]);
  [{ id: projectId }] = await db.insert(projects).values({ workspaceId: ws, key: "DG", name: "Digest project" }).returning({ id: projects.id });

  // Employee's work, and one task the owner must review.
  await task("Late", U.emp, day(-2));
  await task("Now", U.emp, TODAY);
  await task("Soon", U.emp, day(3));
  await task("Week's end", U.emp, day(7)); // the 7th day still counts
  await task("Far off", U.emp, day(10)); // beyond a week: not listed
  await task("Finished", U.emp, day(-1), "done"); // finished: not listed
  await task("Submitted", U.emp, day(-1), "in_review"); // waiting on the reviewer: listed for the owner only
  await task("Owner's own", U.mgr, null, "in_review"); // owners never review their own
});

afterAll(async () => {
  if (ws) await db.delete(workspaces).where(eq(workspaces.id, ws));
  await db.execute(sql`delete from auth.users where id in (${U.mgr}, ${U.emp}, ${U.emp2})`);
});

describe("daily digest", () => {
  it("lists a person's overdue, today and this-week work; owners also get what waits for their review", async () => {
    const mine = await digestItems(U.emp, TODAY);
    expect(mine.map((i) => [i.section, i.taskTitle])).toEqual([
      ["overdue", "Late"],
      ["today", "Now"],
      ["week", "Soon"],
      ["week", "Week's end"],
    ]);
    const owners = await digestItems(U.mgr, TODAY);
    expect(owners.map((i) => [i.section, i.taskTitle])).toEqual([["review", "Submitted"]]);
    expect(await digestItems(U.emp2, TODAY)).toEqual([]);
  });

  it("is created once per day, after the digest hour, only for people who turned it on", async () => {
    await reset();
    await digestOn(U.emp, true);
    await digestOn(U.mgr, true);
    expect(await createTodaysDigests({ userIds: ids, hour: 2, now: new Date(`${TODAY}T01:59:00Z`) })).toBe(0);
    expect(await create()).toBe(2);
    expect(await create()).toBe(0);
    expect((await digests()).map((d) => d.user).sort()).toEqual([U.emp, U.mgr].sort());
    expect((await digests()).every((d) => d.day === TODAY && d.status === "pending")).toBe(true);
  });

  it("is emailed once per person with an idempotency key; nothing to report means no email", async () => {
    await reset();
    await digestOn(U.emp, true);
    await digestOn(U.emp2, true); // has nothing to report
    await digestOn(U.mgr, false);
    await create();
    const sender = fakeSender();
    expect(await send(sender)).toMatchObject({ sent: 1, empty: 1 });
    expect(sender.sent).toHaveLength(1);
    const m = sender.sent[0];
    expect(m.to).toMatch(/^ndigest-emp-/);
    expect(m.subject).toBe("Your WorkPilot day: 1 overdue, 1 due today, 2 due this week");
    expect(m.text).toContain(`${ORIGIN}/tasks/`);
    const [row] = await db.select({ id: notificationDigests.id }).from(notificationDigests).where(eq(notificationDigests.userId, U.emp));
    expect(m.idempotencyKey).toBe(`digest-${row.id}`);
    expect(Object.fromEntries((await digests()).map((d) => [d.user, d.status]))).toEqual({ [U.emp]: "sent", [U.emp2]: "skipped" });

    const again = fakeSender();
    await create();
    await send(again);
    expect(again.sent).toHaveLength(0);
  });

  it("turned off before it went out, or from an earlier day: skipped, not sent", async () => {
    await reset();
    await digestOn(U.emp, true);
    await create();
    await db.insert(notificationDigests).values({ userId: U.mgr, digestDate: day(-1) }); // yesterday's, never sent
    await digestOn(U.emp, false);
    const sender = fakeSender();
    expect(await send(sender)).toMatchObject({ sent: 0, skipped: 2 });
    expect(sender.sent).toHaveLength(0);
  });

  it("a temporary failure is retried; the shared daily cap leaves it pending", async () => {
    await reset();
    await digestOn(U.emp, true);
    await create();
    const quiet = vi.spyOn(console, "info").mockImplementation(() => {});
    expect(await send(fakeSender([{ sent: false, reason: "x", code: "application_error", retryable: true }]))).toMatchObject({ retry: 1 });
    quiet.mockRestore();
    await db.update(notificationDigests).set({ nextAttemptAt: sql`now() - interval '1 second'` }).where(eq(notificationDigests.userId, U.emp));
    expect(await send(fakeSender(), 0)).toMatchObject({ capped: true, sent: 0 });
    expect(await digests()).toMatchObject([{ status: "pending" }]);
    expect(await send(fakeSender())).toMatchObject({ sent: 1 });
    await digestOn(U.emp, false);
  });
});
