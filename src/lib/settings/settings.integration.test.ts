import { randomUUID } from "node:crypto";

import { eq, inArray, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { db } from "@/db";
import { withRls } from "@/db/rls";
import { departments, projects, taskComments, tasks, workspaceMembers, workspaces } from "@/db/schema";
import type { SessionUser } from "@/lib/auth/dal";
import { PermissionError, type Actor, type Role } from "@/lib/auth/permissions";
import { FieldError } from "@/lib/projects/mutations";

import { deleteWorkspace, updateWorkspaceSettings } from "./mutations";

const tag = randomUUID().slice(0, 8);
const U = { owner: randomUUID(), admin: randomUUID(), manager: randomUUID(), emp: randomUUID(), bOwner: randomUUID() };
const ROLE: Record<keyof typeof U, Role> = { owner: "owner", admin: "admin", manager: "manager", emp: "member", bOwner: "owner" };
let wsA = "";
let wsB = "";

const session = (id: string): SessionUser => ({ id, email: `${id}@itest.workpilot.test`, claims: { sub: id, role: "authenticated", aud: "authenticated" } });
const actor = (k: keyof typeof U): Actor => ({ userId: U[k], role: ROLE[k] });
const as = <T>(k: keyof typeof U, fn: Parameters<typeof withRls<T>>[1]) => withRls(session(U[k]), fn);
const ws = async (id: string) => (await db.select().from(workspaces).where(eq(workspaces.id, id)))[0];

beforeAll(async () => {
  for (const k of Object.keys(U) as (keyof typeof U)[]) {
    await db.execute(sql`insert into auth.users (instance_id, id, aud, role, email, created_at, updated_at)
      values ('00000000-0000-0000-0000-000000000000', ${U[k]}, 'authenticated', 'authenticated', ${`${U[k]}@itest.workpilot.test`}, now(), now())`);
  }
  [{ id: wsA }] = await db.insert(workspaces).values({ name: "Settings A", slug: `settings-a-${tag}` }).returning({ id: workspaces.id });
  [{ id: wsB }] = await db.insert(workspaces).values({ name: "Settings B", slug: `settings-b-${tag}` }).returning({ id: workspaces.id });
  await db.insert(workspaceMembers).values([
    { workspaceId: wsA, userId: U.owner, role: "owner" },
    { workspaceId: wsA, userId: U.admin, role: "admin" },
    { workspaceId: wsA, userId: U.manager, role: "manager" },
    { workspaceId: wsA, userId: U.emp, role: "member" },
    { workspaceId: wsB, userId: U.bOwner, role: "owner" },
  ]);
});

afterAll(async () => {
  await db.delete(workspaces).where(inArray(workspaces.id, [wsA, wsB].filter(Boolean)));
  await db.execute(sql`delete from auth.users where id in ${sql.raw(`('${Object.values(U).join("','")}')`)}`);
});

describe("workspace settings", () => {
  it("an admin renames the workspace and changes its URL", async () => {
    await as("admin", (tx) => updateWorkspaceSettings(tx, actor("admin"), wsA, { name: "Renamed A", slug: `renamed-a-${tag}` }));
    expect(await ws(wsA)).toMatchObject({ name: "Renamed A", slug: `renamed-a-${tag}` });
  });

  it("managers and employees can't (app rule, and RLS for a forged role)", async () => {
    await expect(as("manager", (tx) => updateWorkspaceSettings(tx, actor("manager"), wsA, { name: "Nope", slug: `nope-${tag}` }))).rejects.toBeInstanceOf(PermissionError);
    const forged: Actor = { userId: U.emp, role: "admin" };
    await expect(as("emp", (tx) => updateWorkspaceSettings(tx, forged, wsA, { name: "Hacked", slug: `hacked-${tag}` }))).rejects.toBeInstanceOf(PermissionError);
    expect((await ws(wsA)).name).toBe("Renamed A");
  });

  it("a URL already used by another workspace is a field error", async () => {
    await expect(
      as("admin", (tx) => updateWorkspaceSettings(tx, actor("admin"), wsA, { name: "Renamed A", slug: `settings-b-${tag}` })),
    ).rejects.toMatchObject({ field: "slug" });
    await expect(
      as("admin", (tx) => updateWorkspaceSettings(tx, actor("admin"), wsA, { name: "Renamed A", slug: `settings-b-${tag}` })),
    ).rejects.toBeInstanceOf(FieldError);
  });

  it("can't change another workspace's settings, even as its-own-workspace owner", async () => {
    await expect(as("owner", (tx) => updateWorkspaceSettings(tx, actor("owner"), wsB, { name: "Taken over", slug: `taken-${tag}` }))).rejects.toBeInstanceOf(PermissionError);
    expect((await ws(wsB)).name).toBe("Settings B");
  });
});

describe("deleting a workspace", () => {
  it("admins can't delete; owners of another workspace can't either", async () => {
    await expect(as("admin", (tx) => deleteWorkspace(tx, actor("admin"), wsA))).rejects.toBeInstanceOf(PermissionError);
    const forged: Actor = { userId: U.admin, role: "owner" };
    await expect(as("admin", (tx) => deleteWorkspace(tx, forged, wsA))).rejects.toBeInstanceOf(PermissionError);
    await expect(as("bOwner", (tx) => deleteWorkspace(tx, actor("bOwner"), wsA))).rejects.toBeInstanceOf(PermissionError);
    expect(await ws(wsA)).toBeDefined();
  });

  it("the owner deletes it, and everything inside goes with it", async () => {
    const [p] = await db.insert(projects).values({ workspaceId: wsA, key: "DEL", name: "Doomed" }).returning({ id: projects.id });
    const [t] = await db.insert(tasks).values({ projectId: p.id, title: "Doomed task", reporterId: U.owner }).returning({ id: tasks.id });
    await db.insert(taskComments).values({ taskId: t.id, authorId: U.owner, body: "bye" });
    await db.insert(departments).values({ workspaceId: wsA, name: "Doomed dept" });

    await as("owner", (tx) => deleteWorkspace(tx, actor("owner"), wsA));

    expect(await ws(wsA)).toBeUndefined();
    expect(await db.select().from(workspaceMembers).where(eq(workspaceMembers.workspaceId, wsA))).toHaveLength(0);
    expect(await db.select().from(projects).where(eq(projects.id, p.id))).toHaveLength(0);
    expect(await db.select().from(tasks).where(eq(tasks.id, t.id))).toHaveLength(0);
    expect(await db.select().from(taskComments).where(eq(taskComments.taskId, t.id))).toHaveLength(0);
    expect(await db.select().from(departments).where(eq(departments.workspaceId, wsA))).toHaveLength(0);
    // Other workspaces and the people themselves are untouched.
    expect(await ws(wsB)).toBeDefined();
    const [{ n }] = await db.select({ n: sql<number>`count(*)` }).from(sql`auth.users`).where(sql`id = ${U.admin}`);
    expect(Number(n)).toBe(1);
  });
});
