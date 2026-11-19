// Stage 9: leaving a workspace, ownership handover, first-run checklist data.
// Runs as real users under RLS against the development database; creates its
// own users (…@itest.workpilot.test) and workspace (stage9-<tag>), removed
// afterwards.
import { randomUUID } from "node:crypto";

import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { db } from "@/db";
import { withRls } from "@/db/rls";
import { departments, projects, tasks, workspaceMembers, workspaces } from "@/db/schema";
import type { SessionUser } from "@/lib/auth/dal";
import { PermissionError, type Actor, type Role } from "@/lib/auth/permissions";
import { getSetupProgress } from "@/lib/dashboard/queries";

import { changeMemberRole, leaveWorkspace } from "./mutations";
import { getMember, listOtherActiveOwners } from "./queries";

const tag = randomUUID().slice(0, 8);
const U = { owner: randomUUID(), admin: randomUUID(), emp: randomUUID(), gone: randomUUID(), susp: randomUUID() };
type Who = keyof typeof U;
const role: Record<Who, Role> = { owner: "owner", admin: "admin", emp: "member", gone: "member", susp: "member" };
let ws = "";
let emptyWs = "";

const session = (id: string): SessionUser => ({
  id, email: `${id}@itest.workpilot.test`, claims: { sub: id, role: "authenticated", aud: "authenticated" },
});
const actor = (k: Who, r: Role = role[k]): Actor => ({ userId: U[k], role: r });
const as = <T>(k: Who, fn: Parameters<typeof withRls<T>>[1]) => withRls(session(U[k]), fn);

beforeAll(async () => {
  for (const id of Object.values(U)) {
    await db.execute(sql`
      insert into auth.users (instance_id, id, aud, role, email, raw_user_meta_data, created_at, updated_at)
      values ('00000000-0000-0000-0000-000000000000', ${id}, 'authenticated', 'authenticated',
              ${`${id}@itest.workpilot.test`}, '{}'::jsonb, now(), now())`);
  }
  [{ id: ws }] = await db.insert(workspaces).values({ name: "Stage 9", slug: `stage9-${tag}` }).returning({ id: workspaces.id });
  [{ id: emptyWs }] = await db.insert(workspaces).values({ name: "Stage 9 empty", slug: `stage9-e-${tag}` }).returning({ id: workspaces.id });
  for (const k of Object.keys(U) as Who[]) {
    await db.insert(workspaceMembers).values({ workspaceId: ws, userId: U[k], role: role[k], status: k === "susp" ? "suspended" : "active" });
  }
});

afterAll(async () => {
  await db.execute(sql`delete from public.workspaces where id in (${ws}::uuid, ${emptyWs}::uuid)`);
  for (const id of Object.values(U)) await db.execute(sql`delete from auth.users where id = ${id}::uuid`);
});

describe("leaving a workspace", () => {
  it("an employee leaves and immediately loses access", async () => {
    await as("gone", (tx) => leaveWorkspace(tx, actor("gone"), ws));
    const [row] = await db.execute(sql`select 1 from public.workspace_members where workspace_id = ${ws}::uuid and user_id = ${U.gone}::uuid`);
    expect(row).toBeUndefined();
    // No longer a member: RLS hides the workspace's people from them.
    expect(await as("gone", (tx) => getMember(tx, ws, U.owner))).toBeNull();
  });

  it("the owner can't leave", async () => {
    await expect(as("owner", (tx) => leaveWorkspace(tx, actor("owner"), ws))).rejects.toThrow(/Owners can't leave/);
  });

  it("a forged role doesn't help an owner leave: RLS refuses the delete", async () => {
    await expect(as("owner", (tx) => leaveWorkspace(tx, actor("owner", "member"), ws))).rejects.toBeInstanceOf(PermissionError);
    expect(await as("owner", (tx) => getMember(tx, ws, U.owner))).not.toBeNull();
  });
});

describe("ownership handover", () => {
  it("a suspended member can't be made owner", async () => {
    await expect(
      as("owner", (tx) => changeMemberRole(tx, actor("owner"), ws, { userId: U.susp, role: "owner" })),
    ).rejects.toThrow(/Reactivate them/);
  });

  it("an admin can't grant ownership", async () => {
    await expect(
      as("admin", (tx) => changeMemberRole(tx, actor("admin"), ws, { userId: U.emp, role: "owner" })),
    ).rejects.toThrow(/Only an owner/);
  });

  it("hand over: owner promotes admin, new owner changes the old owner's role, who can then leave", async () => {
    expect(await as("owner", (tx) => listOtherActiveOwners(tx, ws, U.owner))).toEqual([]);

    await as("owner", (tx) => changeMemberRole(tx, actor("owner"), ws, { userId: U.admin, role: "owner" }));
    const others = await as("owner", (tx) => listOtherActiveOwners(tx, ws, U.owner));
    expect(others.map((o) => o.userId)).toEqual([U.admin]);

    // Still no self step-down: an owner can't change their own role.
    await expect(
      as("owner", (tx) => changeMemberRole(tx, actor("owner"), ws, { userId: U.owner, role: "admin" })),
    ).rejects.toThrow(/your own role/);

    await as("admin", (tx) => changeMemberRole(tx, actor("admin", "owner"), ws, { userId: U.owner, role: "admin" }));
    expect((await as("admin", (tx) => getMember(tx, ws, U.owner)))?.role).toBe("admin");

    await as("owner", (tx) => leaveWorkspace(tx, actor("owner", "admin"), ws));
    expect(await as("admin", (tx) => getMember(tx, ws, U.owner))).toBeNull();
  });

  it("the last owner stays protected", async () => {
    // U.admin is now the only owner; nobody can remove or demote them.
    await expect(
      as("admin", (tx) => leaveWorkspace(tx, actor("admin", "owner"), ws)),
    ).rejects.toThrow(/Owners can't leave/);
    const [{ n }] = await db.execute<{ n: number }>(sql`
      select count(*)::int as n from public.workspace_members
      where workspace_id = ${ws}::uuid and role = 'owner' and status = 'active'`);
    expect(n).toBe(1);
  });
});

describe("first-run checklist data", () => {
  it("an empty workspace has nothing done; each step ticks off from real rows", async () => {
    await db.insert(workspaceMembers).values({ workspaceId: emptyWs, userId: U.emp, role: "admin" });
    const empty = await as("emp", (tx) => getSetupProgress(tx, emptyWs));
    expect(empty).toEqual({ invited: false, department: false, project: false, task: false });

    await db.insert(workspaceMembers).values({ workspaceId: emptyWs, userId: U.susp, role: "member" });
    await db.insert(departments).values({ workspaceId: emptyWs, name: "Design" });
    const [p] = await db.insert(projects).values({ workspaceId: emptyWs, key: "S9", name: "Stage 9" }).returning({ id: projects.id });
    expect(await as("emp", (tx) => getSetupProgress(tx, emptyWs))).toEqual({ invited: true, department: true, project: true, task: false });

    await db.insert(tasks).values({ projectId: p.id, title: "First task" });
    expect((await as("emp", (tx) => getSetupProgress(tx, emptyWs))).task).toBe(true);
  });

  it("a non-member sees nothing, so another workspace's data never counts", async () => {
    // U.gone belongs to no workspace now; RLS hides emptyWs's rows from them.
    expect(await as("gone", (tx) => getSetupProgress(tx, emptyWs))).toEqual({
      invited: false, department: false, project: false, task: false,
    });
  });
});
