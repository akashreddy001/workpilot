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

import { changeMemberRole, leaveWorkspace, stepDownAsOwner } from "./mutations";
import { getMember, listOtherActiveOwners } from "./queries";

const tag = randomUUID().slice(0, 8);
const U = {
  owner: randomUUID(), admin: randomUUID(), emp: randomUUID(), gone: randomUUID(), susp: randomUUID(),
  o1: randomUUID(), o2: randomUUID(), banned: randomUUID(), sdAdmin: randomUUID(),
};
type Who = keyof typeof U;
const role: Record<Who, Role> = {
  owner: "owner", admin: "admin", emp: "member", gone: "member", susp: "member", o1: "owner", o2: "owner", banned: "owner", sdAdmin: "admin",
};
let ws = "";
let emptyWs = "";
let sdWs = ""; // step-down (0010): owners o1, o2 and banned (account suspended)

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
  for (const k of ["owner", "admin", "emp", "gone", "susp"] as Who[]) {
    await db.insert(workspaceMembers).values({ workspaceId: ws, userId: U[k], role: role[k], status: k === "susp" ? "suspended" : "active" });
  }
  [{ id: sdWs }] = await db.insert(workspaces).values({ name: "Stage 9 step-down", slug: `stage9-s-${tag}` }).returning({ id: workspaces.id });
  for (const k of ["o1", "o2", "banned", "sdAdmin"] as Who[]) {
    await db.insert(workspaceMembers).values({ workspaceId: sdWs, userId: U[k], role: role[k] });
  }
  await db.execute(sql`update public.users set suspended_at = now(), suspended_reason = 'itest' where id = ${U.banned}::uuid`);
});

afterAll(async () => {
  await db.execute(sql`delete from public.workspaces where id in (${ws}::uuid, ${emptyWs}::uuid, ${sdWs}::uuid)`);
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

describe("stepping down as owner (migration 0010)", () => {
  const roleOf = async (k: Who) =>
    (await db.execute<{ role: string }>(sql`select role from public.workspace_members where workspace_id = ${sdWs}::uuid and user_id = ${U[k]}::uuid`))[0]?.role;

  it("the other-owners list leaves out owners whose account is suspended", async () => {
    const others = await as("o1", (tx) => listOtherActiveOwners(tx, sdWs, U.o1));
    expect(others.map((o) => o.userId)).toEqual([U.o2]);
  });

  it("an admin can't step down (app rule and database)", async () => {
    await expect(as("sdAdmin", (tx) => stepDownAsOwner(tx, actor("sdAdmin"), sdWs))).rejects.toThrow(/Only an owner/);
    // A forged role gets past the app rule, but the database function refuses.
    await expect(as("sdAdmin", (tx) => stepDownAsOwner(tx, actor("sdAdmin", "owner"), sdWs))).rejects.toBeInstanceOf(PermissionError);
    expect(await roleOf("sdAdmin")).toBe("admin");
  });

  it("an owner with a fellow owner steps down to admin; only their own row changes", async () => {
    await as("o1", (tx) => stepDownAsOwner(tx, actor("o1"), sdWs));
    expect(await roleOf("o1")).toBe("admin");
    expect(await roleOf("o2")).toBe("owner");
    expect(await roleOf("banned")).toBe("owner");
  });

  it("the last owner who can act can't step down (a suspended account doesn't count)", async () => {
    await expect(as("o2", (tx) => stepDownAsOwner(tx, actor("o2"), sdWs))).rejects.toThrow(/Make another member an owner/);
    expect(await roleOf("o2")).toBe("owner");
  });

  it("after stepping down, there's no way back to owner on your own", async () => {
    await expect(
      as("o1", (tx) => changeMemberRole(tx, actor("o1", "admin"), sdWs, { userId: U.o1, role: "owner" })),
    ).rejects.toThrow(/your own role/);
    expect(await roleOf("o1")).toBe("admin");
  });
});
