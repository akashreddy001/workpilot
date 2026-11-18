import { randomUUID } from "node:crypto";

import { and, eq, inArray, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { db } from "@/db";
import { adminAuditLog, platformAdmins, users, workspaceMembers, workspaces } from "@/db/schema";
import type { SessionUser } from "@/lib/auth/dal";
import { PermissionError } from "@/lib/auth/permissions";
import { UserFacingError } from "@/lib/people/mutations";

import { recordWorkspaceView, recoverOwnership, setUserSuspended, setWorkspaceSuspended } from "./mutations";
import { getPlatformStats, getWorkspaceForAdmin, listUsersForAdmin, listWorkspacesForAdmin } from "./queries";
import { adminListQuerySchema } from "./schemas";

const tag = randomUUID().slice(0, 8);
const ROLLBACK = new Error("rollback");
const session = (id: string): SessionUser => ({ id, email: `${id}@itest.workpilot.test`, claims: { sub: id, role: "authenticated" } });
const mkUser = (id: string, name: string) =>
  sql`insert into auth.users (instance_id, id, aud, role, email, raw_user_meta_data, created_at, updated_at)
      values ('00000000-0000-0000-0000-000000000000', ${id}, 'authenticated', 'authenticated', ${`${id}@itest.workpilot.test`}, ${JSON.stringify({ name })}::jsonb, now(), now())`;

// ---------- Read queries (committed fixtures; reads write no audit rows) ----------

describe("admin queries", () => {
  const owner = randomUUID();
  const member = randomUUID();
  let ws = "";

  beforeAll(async () => {
    await db.execute(mkUser(owner, `Query Owner ${tag}`));
    await db.execute(mkUser(member, `Query Member ${tag}`));
    [{ id: ws }] = await db.insert(workspaces).values({ name: `Admin Query ${tag}`, slug: `admin-q-${tag}` }).returning({ id: workspaces.id });
    await db.insert(workspaceMembers).values([
      { workspaceId: ws, userId: owner, role: "owner" },
      { workspaceId: ws, userId: member, role: "member", status: "suspended" },
    ]);
  });
  afterAll(async () => {
    await db.delete(workspaces).where(eq(workspaces.id, ws));
    await db.execute(sql`delete from auth.users where id in (${owner}, ${member})`);
  });

  it("lists and searches workspaces across the platform with owners and counts", async () => {
    const { rows, total } = await listWorkspacesForAdmin(adminListQuerySchema.parse({ q: tag }));
    expect(total).toBe(1);
    expect(rows[0]).toMatchObject({ name: `Admin Query ${tag}`, members: 2, projects: 0, owners: `Query Owner ${tag}`, suspendedAt: null });
  });

  it("lists and searches users", async () => {
    const { rows } = await listUsersForAdmin(adminListQuerySchema.parse({ q: `Query Member ${tag}` }));
    expect(rows.map((r) => [r.name, r.workspaces, r.isPlatformAdmin])).toEqual([[`Query Member ${tag}`, 1, false]]);
  });

  it("workspace detail shows members (incl. suspended) and counts", async () => {
    const d = await getWorkspaceForAdmin(ws);
    expect(d?.members.map((m) => [m.role, m.status])).toEqual([["owner", "active"], ["member", "suspended"]]);
    expect(d?.counts).toEqual({ projects: 0, tasks: 0, openTasks: 0 });
    expect(await getWorkspaceForAdmin(randomUUID())).toBeNull();
  });

  it("platform stats include the fixture", async () => {
    const s = await getPlatformStats();
    expect(s.workspaces).toBeGreaterThanOrEqual(1);
    expect(s.users).toBeGreaterThanOrEqual(2);
  });
});

// ---------- Actions: everything inside ONE transaction that is rolled back ----------
// Audit rows can never be deleted once committed, so these tests must not commit.

describe("admin actions (rolled back, nothing persists)", () => {
  it("suspend/unsuspend, ownership recovery, audit entries, and refusals", async () => {
    const admin = randomUUID();
    const owner = randomUUID();
    const member = randomUUID();
    const outsider = randomUUID();
    const before = await db.select({ n: sql<number>`count(*)` }).from(adminAuditLog);

    await db
      .transaction(async (tx) => {
        for (const [id, name] of [[admin, "Platform Admin"], [owner, "Owner"], [member, "Member"], [outsider, "Outsider"]]) {
          await tx.execute(mkUser(id, name));
        }
        await tx.insert(platformAdmins).values({ userId: admin, grantedBy: "integration test" });
        const [{ id: ws }] = await tx.insert(workspaces).values({ name: "Act", slug: `admin-act-${tag}` }).returning({ id: workspaces.id });
        await tx.insert(workspaceMembers).values([
          { workspaceId: ws, userId: owner, role: "owner" },
          { workspaceId: ws, userId: member, role: "member", status: "suspended" },
        ]);
        const audit = () =>
          tx.select({ action: adminAuditLog.action, reason: adminAuditLog.reason, ws: adminAuditLog.workspaceId, target: adminAuditLog.targetUserId })
            .from(adminAuditLog).where(eq(adminAuditLog.actorId, admin)).orderBy(adminAuditLog.id);
        const A = session(admin);

        // Viewing is audited.
        await recordWorkspaceView(A, ws, tx);

        // Suspend + unsuspend a workspace, with reasons.
        await setWorkspaceSuspended(A, ws, true, "Abuse report #12", tx);
        expect((await tx.select({ s: workspaces.suspendedReason }).from(workspaces).where(eq(workspaces.id, ws)))[0].s).toBe("Abuse report #12");
        await setWorkspaceSuspended(A, ws, false, "Resolved with customer", tx);
        expect((await tx.select({ s: workspaces.suspendedAt }).from(workspaces).where(eq(workspaces.id, ws)))[0].s).toBeNull();

        // Suspend + unsuspend a user. Suspending signs them out everywhere.
        const sessionsOf = async (id: string) =>
          Number((await tx.execute<{ n: number }>(sql`select count(*)::int as n from auth.sessions where user_id = ${id}`))[0].n);
        await tx.execute(sql`insert into auth.sessions (id, user_id, created_at, updated_at) values (gen_random_uuid(), ${owner}, now(), now()), (gen_random_uuid(), ${owner}, now(), now())`);
        expect(await sessionsOf(owner)).toBe(2);
        await setUserSuspended(A, owner, true, "Chargeback fraud", tx);
        expect((await tx.select({ s: users.suspendedAt }).from(users).where(eq(users.id, owner)))[0].s).toBeInstanceOf(Date);
        expect(await sessionsOf(owner)).toBe(0);
        await setUserSuspended(A, owner, false, "Cleared after review", tx);

        // Ownership recovery: a suspended member becomes an active owner.
        await recoverOwnership(A, ws, member, "Original owner left the company", tx);
        const [m] = await tx.select().from(workspaceMembers).where(and(eq(workspaceMembers.workspaceId, ws), eq(workspaceMembers.userId, member)));
        expect([m.role, m.status]).toEqual(["owner", "active"]);

        // Refusals: each failed action leaves NO audit entry (savepoint rolled back).
        const count = async () => (await audit()).length;
        const n0 = await count();
        await expect(recoverOwnership(A, ws, outsider, "Not a member at all", tx)).rejects.toThrow(UserFacingError);
        await expect(setUserSuspended(A, admin, true, "Suspend myself", tx)).rejects.toThrow(/your own account/);
        await expect(setWorkspaceSuspended(A, randomUUID(), true, "No such workspace", tx)).rejects.toThrow(UserFacingError);
        // A non-admin calling the function directly is refused.
        await expect(setWorkspaceSuspended(session(owner), ws, true, "Not an admin", tx)).rejects.toBeInstanceOf(PermissionError);
        expect(await count()).toBe(n0);

        // The audit trail, in order, with reasons and targets.
        expect(await audit()).toEqual([
          { action: "workspace.view", reason: null, ws, target: null },
          { action: "workspace.suspend", reason: "Abuse report #12", ws, target: null },
          { action: "workspace.unsuspend", reason: "Resolved with customer", ws, target: null },
          { action: "user.suspend", reason: "Chargeback fraud", ws: null, target: owner },
          { action: "user.unsuspend", reason: "Cleared after review", ws: null, target: owner },
          { action: "ownership.recover", reason: "Original owner left the company", ws, target: member },
        ]);

        // A suspended account loses Super Admin powers even with its platform_admins row.
        await tx.update(users).set({ suspendedAt: new Date() }).where(eq(users.id, admin));
        await expect(setWorkspaceSuspended(A, ws, true, "Admin is suspended", tx)).rejects.toBeInstanceOf(PermissionError);
        await tx.update(users).set({ suspendedAt: null }).where(eq(users.id, admin));

        // The audit log stays append-only, even inside this transaction.
        await tx.execute(sql`savepoint try_edit`);
        await expect(tx.execute(sql`update public.admin_audit_log set reason = 'x' where actor_id = ${admin}`)).rejects.toThrow();
        await tx.execute(sql`rollback to savepoint try_edit`);

        throw ROLLBACK;
      })
      .catch((e) => {
        if (e !== ROLLBACK) throw e;
      });

    // Nothing persisted: no new audit rows, no fixtures.
    const after = await db.select({ n: sql<number>`count(*)` }).from(adminAuditLog);
    expect(Number(after[0].n)).toBe(Number(before[0].n));
    expect(await db.select().from(users).where(inArray(users.id, [admin, owner, member, outsider]))).toHaveLength(0);
  });
});
