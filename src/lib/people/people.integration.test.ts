import { randomUUID } from "node:crypto";

import { and, eq, inArray, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { db } from "@/db";
import { withRls } from "@/db/rls";
import { departments, workspaceMembers, workspaces } from "@/db/schema";
import type { SessionUser } from "@/lib/auth/dal";
import { PermissionError, type Actor, type Role } from "@/lib/auth/permissions";

import {
  UserFacingError,
  changeMemberRole,
  createDepartment,
  deleteDepartment,
  removeMember,
  renameDepartment,
  setMemberStatus,
  updateMemberProfile,
} from "./mutations";
import { countActiveOwners, getMember, listDepartments, listMembers } from "./queries";
import { directoryQuerySchema } from "./schemas";

const tag = randomUUID().slice(0, 8);
const U = {
  owner: randomUUID(),
  admin: randomUUID(),
  manager: randomUUID(),
  ada: randomUUID(),
  grace: randomUUID(),
  ex: randomUUID(), // suspended
  bOwner: randomUUID(),
};
const ROLES: Record<keyof typeof U, Role> = {
  owner: "owner", admin: "admin", manager: "manager", ada: "member", grace: "member", ex: "member", bOwner: "owner",
};
const NAMES: Record<keyof typeof U, string> = {
  owner: "Olivia Owner", admin: "Adam Admin", manager: "Mona Manager", ada: "Ada Lovelace",
  grace: "Grace Hopper", ex: "Eddie Former", bOwner: "Bea Other",
};
let wsA = "";
let wsB = "";
let deptEng = "";
let deptB = "";

const session = (id: string): SessionUser => ({
  id, email: `${id}@itest.workpilot.test`, claims: { sub: id, role: "authenticated", aud: "authenticated" },
});
const actor = (k: keyof typeof U): Actor => ({ userId: U[k], role: ROLES[k] });
const as = <T>(k: keyof typeof U, fn: Parameters<typeof withRls<T>>[1]) => withRls(session(U[k]), fn);
const q = (input: Record<string, unknown> = {}) => directoryQuerySchema.parse(input);

beforeAll(async () => {
  for (const k of Object.keys(U) as (keyof typeof U)[]) {
    await db.execute(sql`
      insert into auth.users (instance_id, id, aud, role, email, raw_user_meta_data, created_at, updated_at)
      values ('00000000-0000-0000-0000-000000000000', ${U[k]}, 'authenticated', 'authenticated',
              ${`${U[k]}@itest.workpilot.test`}, ${JSON.stringify({ name: NAMES[k] })}::jsonb, now(), now())`);
  }
  const [a] = await db.insert(workspaces).values({ name: "People A", slug: `people-a-${tag}` }).returning();
  const [b] = await db.insert(workspaces).values({ name: "People B", slug: `people-b-${tag}` }).returning();
  wsA = a.id;
  wsB = b.id;
  [{ id: deptEng }] = await db.insert(departments).values({ workspaceId: wsA, name: "Engineering" }).returning({ id: departments.id });
  [{ id: deptB }] = await db.insert(departments).values({ workspaceId: wsB, name: "B Sales" }).returning({ id: departments.id });
  for (const k of ["owner", "admin", "manager", "ada", "grace", "ex"] as const) {
    await db.insert(workspaceMembers).values({
      workspaceId: wsA, userId: U[k], role: ROLES[k],
      status: k === "ex" ? "suspended" : "active",
      departmentId: k === "ada" ? deptEng : null,
      jobTitle: k === "ada" ? "Staff Engineer" : null,
    });
  }
  await db.insert(workspaceMembers).values({ workspaceId: wsB, userId: U.bOwner, role: "owner" });
});

afterAll(async () => {
  await db.delete(workspaces).where(inArray(workspaces.id, [wsA, wsB].filter(Boolean)));
  await db.execute(sql`delete from auth.users where id in ${sql.raw(`('${Object.values(U).join("','")}')`)}`);
});

describe("directory queries", () => {
  it("lists active members A-Z; suspended ones only when asked for", async () => {
    const { rows, total } = await as("owner", (tx) => listMembers(tx, wsA, q({ status: "all" }), { includeSuspended: false }));
    expect(total).toBe(5);
    expect(rows.map((r) => r.name)).toEqual(["Ada Lovelace", "Adam Admin", "Grace Hopper", "Mona Manager", "Olivia Owner"]);
  });

  it("admins can include suspended members", async () => {
    const { rows } = await as("admin", (tx) => listMembers(tx, wsA, q({ status: "suspended" }), { includeSuspended: true }));
    expect(rows.map((r) => r.name)).toEqual(["Eddie Former"]);
  });

  it("searches name, email and job title, case-insensitively", async () => {
    const byName = await as("owner", (tx) => listMembers(tx, wsA, q({ q: "hopper" }), { includeSuspended: false }));
    expect(byName.rows.map((r) => r.name)).toEqual(["Grace Hopper"]);
    const byTitle = await as("owner", (tx) => listMembers(tx, wsA, q({ q: "staff eng" }), { includeSuspended: false }));
    expect(byTitle.rows.map((r) => r.name)).toEqual(["Ada Lovelace"]);
    const byEmail = await as("owner", (tx) => listMembers(tx, wsA, q({ q: U.grace.slice(0, 8) }), { includeSuspended: false }));
    expect(byEmail.rows.map((r) => r.name)).toEqual(["Grace Hopper"]);
  });

  it("treats LIKE wildcards literally", async () => {
    const { total } = await as("owner", (tx) => listMembers(tx, wsA, q({ q: "%" }), { includeSuspended: false }));
    expect(total).toBe(0);
  });

  it("filters by department and role", async () => {
    const eng = await as("owner", (tx) => listMembers(tx, wsA, q({ department: deptEng }), { includeSuspended: false }));
    expect(eng.rows.map((r) => r.name)).toEqual(["Ada Lovelace"]);
    expect(eng.rows[0]).toMatchObject({ departmentName: "Engineering", jobTitle: "Staff Engineer" });
    const none = await as("owner", (tx) => listMembers(tx, wsA, q({ department: "none" }), { includeSuspended: false }));
    expect(none.total).toBe(4);
    const managers = await as("owner", (tx) => listMembers(tx, wsA, q({ role: "manager" }), { includeSuspended: false }));
    expect(managers.rows.map((r) => r.name)).toEqual(["Mona Manager"]);
  });

  it("phase 3: employees see only themselves; managers their department and the owners/admins; emails only for owners/admins", async () => {
    const ada = await as("ada", (tx) => listMembers(tx, wsA, q({ status: "all" }), { includeSuspended: false }));
    expect(ada.rows.map((r) => r.name)).toEqual(["Ada Lovelace"]);
    expect(ada.rows[0].email).toBe(`${U.ada}@itest.workpilot.test`); // your own email
    expect(await as("ada", (tx) => getMember(tx, wsA, U.grace))).toBeNull();
    // Put the manager in Engineering (Ada's department).
    await db.update(workspaceMembers).set({ departmentId: deptEng }).where(and(eq(workspaceMembers.workspaceId, wsA), eq(workspaceMembers.userId, U.manager)));
    try {
      const mona = await as("manager", (tx) => listMembers(tx, wsA, q({ status: "all" }), { includeSuspended: false }));
      expect(mona.rows.map((r) => r.name)).toEqual(["Ada Lovelace", "Adam Admin", "Mona Manager", "Olivia Owner"]); // not Grace (no department)
      expect(mona.rows.find((r) => r.name === "Ada Lovelace")?.email).toBeNull(); // managers don't get emails
      const byEmail = await as("manager", (tx) => listMembers(tx, wsA, q({ q: U.ada.slice(0, 8) }), { includeSuspended: false }));
      expect(byEmail.total).toBe(0); // and can't search by them
      const owner = await as("owner", (tx) => listMembers(tx, wsA, q({ q: "lovelace" }), { includeSuspended: false }));
      expect(owner.rows[0].email).toBe(`${U.ada}@itest.workpilot.test`);
    } finally {
      await db.update(workspaceMembers).set({ departmentId: null }).where(and(eq(workspaceMembers.workspaceId, wsA), eq(workspaceMembers.userId, U.manager)));
    }
  });

  it("never returns another workspace's people", async () => {
    const { total } = await as("ada", (tx) => listMembers(tx, wsB, q({ status: "all" }), { includeSuspended: true }));
    expect(total).toBe(0);
    expect(await as("ada", (tx) => getMember(tx, wsA, U.bOwner))).toBeNull();
  });

  it("department list with active member counts", async () => {
    const list = await as("owner", (tx) => listDepartments(tx, wsA));
    expect(list).toEqual([{ id: deptEng, name: "Engineering", memberCount: 1 }]);
  });

  it("counts active owners", async () => {
    expect(await as("owner", (tx) => countActiveOwners(tx, wsA))).toBe(1);
  });
});

describe("member mutations", () => {
  it("admin sets department and title; manager can't", async () => {
    await as("admin", (tx) => updateMemberProfile(tx, actor("admin"), wsA, { userId: U.grace, departmentId: deptEng, jobTitle: "Rear Admiral" }));
    const m = await as("owner", (tx) => getMember(tx, wsA, U.grace));
    expect(m).toMatchObject({ departmentName: "Engineering", jobTitle: "Rear Admiral" });
    await expect(
      as("manager", (tx) => updateMemberProfile(tx, actor("manager"), wsA, { userId: U.grace, departmentId: null, jobTitle: null })),
    ).rejects.toThrow(); // outside their department: not even visible (phase 3)
    await expect(
      as("manager", (tx) => updateMemberProfile(tx, actor("manager"), wsA, { userId: U.owner, departmentId: null, jobTitle: null })),
    ).rejects.toBeInstanceOf(PermissionError); // visible (an owner), still not theirs to edit
  });

  it("another workspace's department is rejected with a clear message", async () => {
    await expect(
      as("admin", (tx) => updateMemberProfile(tx, actor("admin"), wsA, { userId: U.grace, departmentId: deptB, jobTitle: null })),
    ).rejects.toThrow(UserFacingError);
  });

  it("admin promotes an employee to manager", async () => {
    await as("admin", (tx) => changeMemberRole(tx, actor("admin"), wsA, { userId: U.grace, role: "manager" }));
    expect((await as("owner", (tx) => getMember(tx, wsA, U.grace)))?.role).toBe("manager");
  });

  it("blocks escalation: admin -> owner, self-changes, employee changing roles", async () => {
    await expect(as("admin", (tx) => changeMemberRole(tx, actor("admin"), wsA, { userId: U.ada, role: "owner" }))).rejects.toThrow(/Only an owner/);
    await expect(as("admin", (tx) => changeMemberRole(tx, actor("admin"), wsA, { userId: U.admin, role: "owner" }))).rejects.toThrow(/your own role/);
    // An employee can't even see Grace's membership (phase 3), let alone change it.
    await expect(as("ada", (tx) => changeMemberRole(tx, actor("ada"), wsA, { userId: U.grace, role: "admin" }))).rejects.toThrow();
    await expect(as("owner", (tx) => changeMemberRole(tx, actor("owner"), wsA, { userId: U.owner, role: "member" }))).rejects.toThrow(/your own role/);
  });

  it("a forged actor role is still stopped by RLS", async () => {
    // Pretend the app thought Ada was an admin: the database still refuses.
    const forged: Actor = { userId: U.ada, role: "admin" };
    await expect(as("ada", (tx) => changeMemberRole(tx, forged, wsA, { userId: U.grace, role: "admin" }))).rejects.toThrow();
    const [m] = await db.select({ role: workspaceMembers.role }).from(workspaceMembers).where(and(eq(workspaceMembers.workspaceId, wsA), eq(workspaceMembers.userId, U.grace)));
    expect(m.role).not.toBe("admin");
  });

  it("suspend and reactivate; suspended people lose access", async () => {
    await as("admin", (tx) => setMemberStatus(tx, actor("admin"), wsA, { userId: U.ada, status: "suspended" }));
    const seen = await as("ada", (tx) => listMembers(tx, wsA, q(), { includeSuspended: false }));
    expect(seen.total).toBe(0);
    await as("admin", (tx) => setMemberStatus(tx, actor("admin"), wsA, { userId: U.ada, status: "active" }));
    expect((await as("ada", (tx) => listMembers(tx, wsA, q(), { includeSuspended: false }))).total).toBeGreaterThan(0);
  });

  it("can't suspend yourself or (as admin) an owner", async () => {
    await expect(as("admin", (tx) => setMemberStatus(tx, actor("admin"), wsA, { userId: U.admin, status: "suspended" }))).rejects.toThrow(/yourself/);
    await expect(as("admin", (tx) => setMemberStatus(tx, actor("admin"), wsA, { userId: U.owner, status: "suspended" }))).rejects.toThrow(/owner/);
  });

  it("admin removes an employee but not the owner; owners can't leave", async () => {
    await as("admin", (tx) => removeMember(tx, actor("admin"), wsA, U.ex));
    expect(await as("admin", (tx) => getMember(tx, wsA, U.ex))).toBeNull();
    await expect(as("admin", (tx) => removeMember(tx, actor("admin"), wsA, U.owner))).rejects.toThrow(/Only an owner/);
    await expect(as("owner", (tx) => removeMember(tx, actor("owner"), wsA, U.owner))).rejects.toThrow(/Owners can't leave/);
  });
});

describe("department mutations", () => {
  it("create, rename, duplicate check, delete (members kept)", async () => {
    const id = await as("admin", (tx) => createDepartment(tx, actor("admin"), wsA, "Design"));
    expect(id).toBeTruthy();
    await expect(as("admin", (tx) => createDepartment(tx, actor("admin"), wsA, "design"))).rejects.toThrow(/already exists/);
    await as("admin", (tx) => renameDepartment(tx, actor("admin"), wsA, { id: id!, name: "Product Design" }));
    await as("admin", (tx) => updateMemberProfile(tx, actor("admin"), wsA, { userId: U.manager, departmentId: id!, jobTitle: null }));
    await as("admin", (tx) => deleteDepartment(tx, actor("admin"), wsA, id!));
    const m = await as("admin", (tx) => getMember(tx, wsA, U.manager));
    expect(m).toMatchObject({ role: "manager", departmentId: null });
  });

  it("managers and other workspaces can't manage departments", async () => {
    await expect(as("manager", (tx) => createDepartment(tx, actor("manager"), wsA, "Nope"))).rejects.toBeInstanceOf(PermissionError);
    await expect(as("bOwner", (tx) => deleteDepartment(tx, actor("bOwner"), wsA, deptEng))).rejects.toThrow(UserFacingError);
    expect((await as("admin", (tx) => listDepartments(tx, wsA))).map((d) => d.name)).toContain("Engineering");
  });
});
