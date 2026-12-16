// Stage 12 security review: workspace isolation through the app's OWN read
// functions. A member (even an owner) of workspace B asks for every kind of
// workspace-A id that appears in URLs and forms, both with A's workspace id
// and with B's. Every answer must be empty: never A's data, and nothing that
// reveals whether the id exists. Runs under RLS against the development
// database with throwaway data (iso-a/b-<tag>, ...@itest.workpilot.test).
import { randomUUID } from "node:crypto";

import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { db } from "@/db";
import { withRls } from "@/db/rls";
import { listActivity } from "@/lib/activity/queries";
import { listAttachments } from "@/lib/attachments/attachments";
import type { SessionUser } from "@/lib/auth/dal";
import { listChecklist } from "@/lib/checklists/data";
import { todayIso } from "@/lib/dashboard/logic";
import { listInvites } from "@/lib/invites/queries";
import { labelsForTasks, listLabels } from "@/lib/labels/data";
import { listNotifications, listNotificationTarget } from "@/lib/notifications/queries";
import { getMember, listDepartments, listMembers } from "@/lib/people/queries";
import { directoryQuerySchema } from "@/lib/people/schemas";
import { listProjectWork } from "@/lib/projects/board";
import { getProject } from "@/lib/projects/queries";
import { getReportSummary, getWorkloadReport } from "@/lib/reports/queries";
import { getTask, listComments, listTasks } from "@/lib/tasks/queries";
import { taskListQuerySchema } from "@/lib/tasks/schemas";

const tag = randomUUID().slice(0, 8);
const A = { owner: randomUUID(), emp: randomUUID() };
const B = { owner: randomUUID() };
let wsA = "";
let wsB = "";
const ids = { project: "", task: "", comment: "", label: "", item: "", attachment: "", notification: "", dept: "" };
const today = todayIso();

const session = (id: string): SessionUser => ({
  id, email: `${id}@itest.workpilot.test`, claims: { sub: id, role: "authenticated", aud: "authenticated" },
});
const asB = <T>(fn: Parameters<typeof withRls<T>>[1]) => withRls(session(B.owner), fn);

beforeAll(async () => {
  for (const id of [A.owner, A.emp, B.owner]) {
    await db.execute(sql`
      insert into auth.users (instance_id, id, aud, role, email, raw_user_meta_data, created_at, updated_at)
      values ('00000000-0000-0000-0000-000000000000', ${id}, 'authenticated', 'authenticated',
              ${`${id}@itest.workpilot.test`}, '{"name":"Iso"}'::jsonb, now(), now())`);
  }
  [{ id: wsA }] = await db.execute<{ id: string }>(sql`insert into public.workspaces (name, slug) values ('Iso A', ${`iso-a-${tag}`}) returning id`);
  [{ id: wsB }] = await db.execute<{ id: string }>(sql`insert into public.workspaces (name, slug) values ('Iso B', ${`iso-b-${tag}`}) returning id`);
  await db.execute(sql`insert into public.workspace_members (workspace_id, user_id, role) values
    (${wsA}::uuid, ${A.owner}::uuid, 'owner'), (${wsA}::uuid, ${A.emp}::uuid, 'member'), (${wsB}::uuid, ${B.owner}::uuid, 'owner')`);
  [{ id: ids.dept }] = await db.execute<{ id: string }>(sql`insert into public.departments (workspace_id, name) values (${wsA}::uuid, 'Secret dept') returning id`);
  [{ id: ids.project }] = await db.execute<{ id: string }>(sql`insert into public.projects (workspace_id, key, name) values (${wsA}::uuid, 'SEC', 'Secret project') returning id`);
  [{ id: ids.task }] = await db.execute<{ id: string }>(sql`
    insert into public.tasks (project_id, title, assignee_id, reporter_id, due_date) values (${ids.project}::uuid, 'Secret task', ${A.emp}::uuid, ${A.owner}::uuid, current_date - 1) returning id`);
  [{ id: ids.comment }] = await db.execute<{ id: string }>(sql`insert into public.task_comments (task_id, author_id, body) values (${ids.task}::uuid, ${A.owner}::uuid, 'secret words') returning id`);
  [{ id: ids.item }] = await db.execute<{ id: string }>(sql`insert into public.task_checklist_items (task_id, body) values (${ids.task}::uuid, 'secret step') returning id`);
  [{ id: ids.label }] = await db.execute<{ id: string }>(sql`insert into public.labels (workspace_id, name) values (${wsA}::uuid, 'Secret label') returning id`);
  await db.execute(sql`insert into public.task_labels (task_id, label_id) values (${ids.task}::uuid, ${ids.label}::uuid)`);
  [{ id: ids.attachment }] = await db.execute<{ id: string }>(sql`
    insert into public.task_attachments (task_id, file_name, content_type, size_bytes) values (${ids.task}::uuid, 'secret.pdf', 'application/pdf', 100) returning id`);
  await db.execute(sql`update public.task_attachments set uploaded_at = now() where id = ${ids.attachment}::uuid`);
  await db.execute(sql`insert into public.workspace_invites (workspace_id, email, role, token_hash, invited_by, expires_at)
    values (${wsA}::uuid, 'secret.hire@itest.workpilot.test', 'member', ${randomUUID().replace(/-/g, "").padEnd(64, "0")}, ${A.owner}::uuid, now() + interval '7 days')`);
  // The assignment created a notification for A's employee (trigger).
  [{ id: ids.notification }] = await db.execute<{ id: string }>(sql`select id from public.notifications where workspace_id = ${wsA}::uuid limit 1`);
});

afterAll(async () => {
  await db.execute(sql`delete from public.workspaces where id in (${wsA}::uuid, ${wsB}::uuid)`);
  for (const id of [A.owner, A.emp, B.owner]) await db.execute(sql`delete from auth.users where id = ${id}::uuid`);
});

describe("workspace isolation (another workspace's owner asks for workspace A's ids)", () => {
  it("the fixture really has data in A (sanity check as A's owner)", async () => {
    const t = await withRls(session(A.owner), (tx) => getTask(tx, wsA, ids.task));
    expect(t?.title).toBe("Secret task");
    expect(ids.notification).toBeTruthy();
  });

  for (const which of ["A's workspace id", "B's own workspace id"] as const) {
    const ws = () => (which === "A's workspace id" ? wsA : wsB);
    it(`with ${which}: tasks, comments, checklist, attachments, activity`, async () => {
      expect(await asB((tx) => getTask(tx, ws(), ids.task))).toBeNull();
      expect(await asB((tx) => listComments(tx, ws(), ids.task))).toEqual([]);
      expect(await asB((tx) => listChecklist(tx, ws(), ids.task))).toEqual([]);
      expect(await asB((tx) => listAttachments(tx, ws(), ids.task))).toEqual([]);
      expect((await asB((tx) => listActivity(tx, ws(), { kind: "task", taskId: ids.task }))).items).toEqual([]);
    });

    it(`with ${which}: projects, labels, people, departments`, async () => {
      expect(await asB((tx) => getProject(tx, ws(), ids.project, today))).toBeNull();
      const { reviewable, ...work } = await asB((tx) => listProjectWork(tx, ws(), ids.project));
      expect(reviewable).toEqual([]);
      for (const g of Object.values(work)) expect(g).toEqual({ tasks: [], total: 0 });
      expect((await asB((tx) => labelsForTasks(tx, ws(), [ids.task]))).size).toBe(0);
      expect(await asB((tx) => getMember(tx, ws(), A.emp))).toBeNull();
      if (which === "A's workspace id") {
        expect(await asB((tx) => listLabels(tx, wsA))).toEqual([]);
        expect(await asB((tx) => listDepartments(tx, wsA))).toEqual([]);
        expect((await asB((tx) => listMembers(tx, wsA, directoryQuerySchema.parse({}), { includeSuspended: true }))).rows).toEqual([]);
        expect(await asB((tx) => listInvites(tx, wsA))).toEqual([]);
      }
    });

    it(`with ${which}: task lists, reports and notifications`, async () => {
      const q = taskListQuerySchema.parse({ view: "all", status: "all" });
      expect((await asB((tx) => listTasks(tx, ws(), B.owner, q))).rows.map((r) => r.title)).not.toContain("Secret task");
      const summary = await asB((tx) => getReportSummary(tx, wsA, today, today, { period: "8w" }));
      expect(summary).toEqual({ open: 0, overdue: 0, dueThisWeek: 0, unassigned: 0, completed: 0 });
      expect(await asB((tx) => getWorkloadReport(tx, wsA, today, today, { period: "8w" }))).toEqual([]);
      expect(await asB((tx) => listNotificationTarget(tx, B.owner, ws(), ids.notification))).toBeNull();
      expect((await asB((tx) => listNotifications(tx, B.owner, ws()))).map((n) => n.id)).not.toContain(ids.notification);
    });
  }
});
