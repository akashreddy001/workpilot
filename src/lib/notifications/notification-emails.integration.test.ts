import { randomUUID } from "node:crypto";

import { and, eq, inArray, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { db } from "@/db";
import { withRls } from "@/db/rls";
import { notifications, projects, users, workspaceMembers, workspaces } from "@/db/schema";
import { getOwnEmailNotifications, setOwnEmailNotifications } from "@/lib/account/account";
import type { SessionUser } from "@/lib/auth/dal";
import type { Actor } from "@/lib/auth/permissions";
import type { EmailMessage, EmailResult, EmailSender } from "@/lib/email";
import { addComment, assignTask, createTask } from "@/lib/tasks/mutations";

import { sendPendingNotificationEmails } from "./email";
import { mentionToken } from "./mentions";

// Fixtures: one workspace with an owner and two employees. A fake sender
// records what would be emailed; nothing reaches Resend. Every pass is scoped
// to this workspace, so other data in the database is never touched.
const U = { mgr: randomUUID(), emp: randomUUID(), emp2: randomUUID() };
let ws = "";
let projectId = "";
const ORIGIN = "https://app.itest";

const session = (id: string): SessionUser => ({ id, email: null, claims: { sub: id, role: "authenticated" } });
const owner: Actor = { userId: U.mgr, role: "owner" };
const asMgr = <T>(fn: Parameters<typeof withRls<T>>[1]) => withRls(session(U.mgr), fn);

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
const pass = (sender: EmailSender, limit = 100) =>
  sendPendingNotificationEmails({ origin: ORIGIN, sender, limit, paceMs: 0, workspaceId: ws });

const newTask = async (title: string, assigneeId: string | null) =>
  asMgr((tx) => createTask(tx, owner, ws, { projectId, title, description: null, priority: "medium", assigneeId, dueDate: null }));
const stateOf = async (taskId: string) =>
  db
    .select({ type: notifications.type, status: notifications.emailStatus, attempts: notifications.emailAttempts, error: notifications.emailLastError, sentAt: notifications.emailSentAt })
    .from(notifications)
    .where(eq(notifications.taskId, taskId));
/** Pretend the retry time has passed. */
const makeDue = (taskId: string) =>
  db.update(notifications).set({ emailNextAttemptAt: sql`now() - interval '1 second'` }).where(and(eq(notifications.taskId, taskId), eq(notifications.emailStatus, "pending")));
/** Settle anything left from an earlier test, so each test sees only its own rows. */
const settleAll = () =>
  db.update(notifications).set({ emailStatus: "skipped", emailNextAttemptAt: null }).where(and(eq(notifications.workspaceId, ws), eq(notifications.emailStatus, "pending")));

beforeAll(async () => {
  for (const [k, id] of Object.entries(U)) {
    await db.execute(sql`insert into auth.users (instance_id, id, aud, role, email, raw_user_meta_data, created_at, updated_at)
      values ('00000000-0000-0000-0000-000000000000', ${id}, 'authenticated', 'authenticated',
              ${`nemail-${k}-${id.slice(0, 8)}@itest.workpilot.test`}, ${JSON.stringify({ name: `N ${k}` })}::jsonb, now(), now())`);
  }
  [{ id: ws }] = await db.insert(workspaces).values({ name: "Email itest", slug: `nemail-itest-${U.mgr.slice(0, 8)}` }).returning({ id: workspaces.id });
  await db.insert(workspaceMembers).values([
    { workspaceId: ws, userId: U.mgr, role: "owner" },
    { workspaceId: ws, userId: U.emp, role: "member" },
    { workspaceId: ws, userId: U.emp2, role: "member" },
  ]);
  [{ id: projectId }] = await db.insert(projects).values({ workspaceId: ws, key: "NE", name: "Email project" }).returning({ id: projects.id });
});

afterAll(async () => {
  if (ws) await db.delete(workspaces).where(eq(workspaces.id, ws));
  await db.execute(sql`delete from auth.users where id in (${U.mgr}, ${U.emp}, ${U.emp2})`);
});

describe("notification emails", () => {
  it("an assignment is emailed once, with the task link and an idempotency key", async () => {
    await settleAll();
    const t = await newTask("Write the brief", U.emp);
    const sender = fakeSender();
    expect(await pass(sender)).toMatchObject({ sent: 1 });
    expect(sender.sent).toHaveLength(1);
    const [n] = await db.select({ id: notifications.id }).from(notifications).where(eq(notifications.taskId, t.id));
    expect(sender.sent[0]).toMatchObject({ idempotencyKey: `notification-${n.id}` });
    expect(sender.sent[0].to).toMatch(/^nemail-emp-/);
    expect(sender.sent[0].text).toContain(`${ORIGIN}/tasks/${t.id}`);
    expect(await stateOf(t.id)).toMatchObject([{ status: "sent", attempts: 1, error: null }]);

    const again = fakeSender();
    await pass(again);
    expect(again.sent).toHaveLength(0);
  });

  it("a temporary failure is retried once due, then sent", async () => {
    await settleAll();
    const t = await newTask("Retry me", U.emp);
    const quiet = vi.spyOn(console, "info").mockImplementation(() => {});
    await pass(fakeSender([{ sent: false, reason: "x", code: "application_error", retryable: true }]));
    expect(await stateOf(t.id)).toMatchObject([{ status: "pending", attempts: 1, error: "application_error" }]);

    const early = fakeSender();
    await pass(early);
    expect(early.sent).toHaveLength(0); // not due yet

    await makeDue(t.id);
    const later = fakeSender();
    await pass(later);
    expect(later.sent).toHaveLength(1);
    expect(await stateOf(t.id)).toMatchObject([{ status: "sent", attempts: 2, error: null }]);
    quiet.mockRestore();
  });

  it("a rate limit stops the pass and uses up no attempts", async () => {
    await settleAll();
    const a = await newTask("Limited A", U.emp);
    const b = await newTask("Limited B", U.emp2);
    const sender = fakeSender([{ sent: false, reason: "x", code: "rate_limit_exceeded", retryable: true, retryAfterSeconds: 2 }]);
    const quiet = vi.spyOn(console, "info").mockImplementation(() => {});
    expect(await pass(sender)).toMatchObject({ sent: 0, retry: 2 });
    expect(sender.sent).toHaveLength(1); // stopped after the first
    for (const id of [a.id, b.id]) expect(await stateOf(id)).toMatchObject([{ status: "pending", attempts: 0, error: "rate_limit_exceeded" }]);
    quiet.mockRestore();
  });

  it("a permanent error, or the 5th failure, marks it failed", async () => {
    await settleAll();
    const t = await newTask("Bad domain", U.emp);
    const quiet = vi.spyOn(console, "info").mockImplementation(() => {});
    await pass(fakeSender([{ sent: false, reason: "x", code: "validation_error", retryable: false }]));
    expect(await stateOf(t.id)).toMatchObject([{ status: "failed", attempts: 1, error: "validation_error", sentAt: null }]);

    const u = await newTask("Flaky", U.emp);
    await db.update(notifications).set({ emailAttempts: 4 }).where(eq(notifications.taskId, u.id));
    await pass(fakeSender([{ sent: false, reason: "x", code: "application_error", retryable: true }]));
    expect(await stateOf(u.id)).toMatchObject([{ status: "failed", attempts: 5 }]);
    quiet.mockRestore();
  });

  it("people with emails off, and comment notifications, are skipped without sending", async () => {
    await settleAll();
    await withRls(session(U.emp2), (tx) => setOwnEmailNotifications(tx, U.emp2, false));
    expect(await getOwnEmailNotifications(U.emp2)).toBe(false);
    const off = await newTask("Quiet please", U.emp2);
    const commented = await newTask("Discuss", U.emp);
    await settleAll(); // only the comments' notifications below
    await asMgr((tx) => addComment(tx, owner, ws, commented.id, "Starting soon"));
    await withRls(session(U.emp), (tx) => addComment(tx, { userId: U.emp, role: "member" }, ws, commented.id, `Thoughts, ${mentionToken(U.mgr)}?`));
    await db.update(notifications).set({ emailStatus: "pending" }).where(eq(notifications.taskId, off.id));

    const sender = fakeSender();
    await pass(sender);
    expect(sender.sent.map((m) => m.subject)).toEqual([expect.stringContaining("mentioned you on")]);
    expect(await stateOf(off.id)).toMatchObject([{ status: "skipped" }]);
    const types = Object.fromEntries((await stateOf(commented.id)).map((r) => [r.type, r.status]));
    expect(types).toMatchObject({ mention: "sent", task_comment: "skipped" });

    await withRls(session(U.emp2), (tx) => setOwnEmailNotifications(tx, U.emp2, true));
    expect(await getOwnEmailNotifications(U.emp2)).toBe(true);
  });

  it("someone who can no longer see the task isn't emailed about it", async () => {
    await settleAll();
    // Assigned to Eli, then (before any email went out) reassigned to Ivy.
    // Employees only see their own tasks, so Eli's notice is now hidden in
    // the app, and the email must not reveal the task either.
    const t = await newTask("Moved on", U.emp);
    await asMgr((tx) => assignTask(tx, owner, ws, t.id, U.emp2));
    const sender = fakeSender();
    await pass(sender);
    expect(sender.sent.map((m) => m.to)).toEqual([expect.stringMatching(/^nemail-emp2-/)]);
    const rows = await db.select({ to: notifications.recipientId, status: notifications.emailStatus })
      .from(notifications).where(eq(notifications.taskId, t.id));
    expect(Object.fromEntries(rows.map((r) => [r.to, r.status]))).toEqual({ [U.emp]: "skipped", [U.emp2]: "sent" });
  });

  it("a person can't change someone else's preference", async () => {
    await expect(withRls(session(U.emp), (tx) => setOwnEmailNotifications(tx, U.emp2, false))).rejects.toThrow(/not found/);
    const [row] = await db.select({ on: users.emailNotifications }).from(users).where(eq(users.id, U.emp2));
    expect(row.on).toBe(true);
  });

  it("two passes at once send each email exactly once", async () => {
    await settleAll();
    const tasks = await Promise.all(["P1", "P2", "P3"].map((t) => newTask(t, U.emp)));
    const s1 = fakeSender();
    const s2 = fakeSender();
    const quiet = vi.spyOn(console, "info").mockImplementation(() => {});
    await Promise.all([pass(s1), pass(s2)]);
    quiet.mockRestore();
    const keys = [...s1.sent, ...s2.sent].map((m) => m.idempotencyKey);
    expect(keys).toHaveLength(3);
    expect(new Set(keys).size).toBe(3);
    const rows = await db.select({ status: notifications.emailStatus }).from(notifications).where(inArray(notifications.taskId, tasks.map((t) => t.id)));
    expect(rows.every((r) => r.status === "sent")).toBe(true);
  });

  it("the daily cap leaves emails pending", async () => {
    await settleAll();
    const t = await newTask("Over the cap", U.emp);
    const sender = fakeSender();
    expect(await pass(sender, 0)).toMatchObject({ capped: true, sent: 0 });
    expect(sender.sent).toHaveLength(0);
    expect(await stateOf(t.id)).toMatchObject([{ status: "pending", attempts: 0 }]);
  });
});
