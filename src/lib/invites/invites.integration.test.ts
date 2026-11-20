import { randomUUID } from "node:crypto";

import { and, eq, inArray, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { db } from "@/db";
import { withRls } from "@/db/rls";
import { departments, users, workspaceInvites, workspaceMembers, workspaces } from "@/db/schema";
import type { SessionUser } from "@/lib/auth/dal";
import { PermissionError, type Actor, type Role } from "@/lib/auth/permissions";
import { FieldError } from "@/lib/projects/mutations";

import { InviteAcceptError, acceptInvite, createInvite, renewInvite, revokeInvite } from "./mutations";
import { getInviteByToken, listInvites } from "./queries";
import { inviteCreateSchema } from "./schemas";
import { generateInviteToken, hashInviteToken } from "./tokens";

const tag = randomUUID().slice(0, 8);
const U = {
  owner: randomUUID(),
  admin: randomUUID(),
  manager: randomUUID(),
  member: randomUUID(),
  newbie: randomUUID(), // confirmed, no workspace yet
  second: randomUUID(), // confirmed, no workspace yet
  unconfirmed: randomUUID(),
  banned: randomUUID(), // platform-suspended
  bOwner: randomUUID(), // already owns workspace B
};
const ROLES: Partial<Record<keyof typeof U, Role>> = { owner: "owner", admin: "admin", manager: "manager", member: "member" };
const email = (k: keyof typeof U) => `${k}-${tag}@itest.workpilot.test`;
let wsA = "";
let wsB = "";
let deptA = "";
let deptB = "";

const session = (k: keyof typeof U): SessionUser => ({
  id: U[k], email: email(k), claims: { sub: U[k], role: "authenticated", aud: "authenticated" },
});
const actor = (k: keyof typeof U): Actor => ({ userId: U[k], role: ROLES[k] ?? "member" });
const as = <T>(k: keyof typeof U, fn: Parameters<typeof withRls<T>>[1]) => withRls(session(k), fn);
const input = (o: Record<string, unknown>) =>
  inviteCreateSchema.parse({ role: "member", departmentId: "", jobTitle: "", ...o });

async function reason(p: Promise<unknown>) {
  try {
    await p;
    return "ok";
  } catch (e) {
    if (e instanceof InviteAcceptError) return e.reason;
    throw e;
  }
}

beforeAll(async () => {
  for (const k of Object.keys(U) as (keyof typeof U)[]) {
    const confirmed = k !== "unconfirmed";
    await db.execute(sql`
      insert into auth.users (instance_id, id, aud, role, email, raw_user_meta_data, email_confirmed_at, created_at, updated_at)
      values ('00000000-0000-0000-0000-000000000000', ${U[k]}, 'authenticated', 'authenticated',
              ${email(k)}, ${JSON.stringify({ name: `T ${k}` })}::jsonb, ${confirmed ? sql`now()` : sql`null`}, now(), now())`);
  }
  await db.update(users).set({ suspendedAt: new Date() }).where(eq(users.id, U.banned));
  const [a] = await db.insert(workspaces).values({ name: "Invites A", slug: `inv-a-${tag}` }).returning();
  const [b] = await db.insert(workspaces).values({ name: "Invites B", slug: `inv-b-${tag}` }).returning();
  wsA = a.id;
  wsB = b.id;
  [{ id: deptA }] = await db.insert(departments).values({ workspaceId: wsA, name: "Design" }).returning({ id: departments.id });
  [{ id: deptB }] = await db.insert(departments).values({ workspaceId: wsB, name: "B Only" }).returning({ id: departments.id });
  for (const k of ["owner", "admin", "manager", "member"] as const) {
    await db.insert(workspaceMembers).values({ workspaceId: wsA, userId: U[k], role: ROLES[k]! });
  }
  await db.insert(workspaceMembers).values({ workspaceId: wsB, userId: U.bOwner, role: "owner" });
});

afterAll(async () => {
  await db.delete(workspaces).where(inArray(workspaces.id, [wsA, wsB].filter(Boolean)));
  await db.execute(sql`delete from auth.users where id in ${sql.raw(`('${Object.values(U).join("','")}')`)}`);
});

describe("creating invitations", () => {
  it("only admins+ can invite; the app and RLS both refuse others", async () => {
    await expect(as("manager", (tx) => createInvite(tx, actor("manager"), wsA, input({ email: "x@y.co" })))).rejects.toBeInstanceOf(PermissionError);
    // Bypass the app check: RLS still blocks a manager's insert.
    const { tokenHash } = generateInviteToken();
    await expect(
      as("manager", (tx) =>
        tx.insert(workspaceInvites).values({
          workspaceId: wsA, email: `rls-${tag}@x.co`, tokenHash, invitedBy: U.manager, expiresAt: new Date(Date.now() + 1e6),
        }),
      ),
    ).rejects.toThrow();
  });

  it("stores only the token hash, attributed to the admin", async () => {
    const { id, token } = await as("admin", (tx) =>
      createInvite(tx, actor("admin"), wsA, input({ email: `  Mixed-${tag}@Example.com `, role: "manager", departmentId: deptA, jobTitle: "Designer" })),
    );
    const [row] = await db.select().from(workspaceInvites).where(eq(workspaceInvites.id, id));
    expect(row).toMatchObject({ email: `mixed-${tag}@example.com`, role: "manager", departmentId: deptA, jobTitle: "Designer", invitedBy: U.admin });
    expect(row.tokenHash).toBe(hashInviteToken(token));
    expect(row.tokenHash).not.toContain(token);
  });

  it("authenticated users can't read token_hash even as admins", async () => {
    await expect(as("admin", (tx) => tx.select({ h: workspaceInvites.tokenHash }).from(workspaceInvites))).rejects.toThrow();
  });

  it("rejects duplicates, existing members and other workspaces' departments", async () => {
    await expect(as("admin", (tx) => createInvite(tx, actor("admin"), wsA, input({ email: `mixed-${tag}@example.com` })))).rejects.toMatchObject({
      field: "email", message: "This person already has a pending invitation.",
    });
    await expect(as("admin", (tx) => createInvite(tx, actor("admin"), wsA, input({ email: email("member").toUpperCase() })))).rejects.toMatchObject({
      field: "email", message: "This person is already a member of this workspace.",
    });
    await expect(as("admin", (tx) => createInvite(tx, actor("admin"), wsA, input({ email: `dept-${tag}@x.co`, departmentId: deptB })))).rejects.toBeInstanceOf(FieldError);
  });

  it("an expired invite doesn't block a new one", async () => {
    const e = `expired-${tag}@x.co`;
    const { id } = await as("admin", (tx) => createInvite(tx, actor("admin"), wsA, input({ email: e })));
    await db.update(workspaceInvites).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(workspaceInvites.id, id));
    await as("admin", (tx) => createInvite(tx, actor("admin"), wsA, input({ email: e })));
    const rows = await as("admin", (tx) => listInvites(tx, wsA));
    expect(rows.filter((r) => r.email === e).map((r) => r.state).sort()).toEqual(["pending", "revoked"]);
  });
});

describe("listing, revoking and renewing", () => {
  it("admins see the list; employees and other workspaces see nothing", async () => {
    expect((await as("owner", (tx) => listInvites(tx, wsA))).length).toBeGreaterThan(0);
    expect(await as("member", (tx) => listInvites(tx, wsA))).toEqual([]);
    expect(await as("bOwner", (tx) => listInvites(tx, wsA))).toEqual([]);
  });

  it("revoke kills the link; renew issues a new one and kills the old", async () => {
    const e = `renew-${tag}@x.co`;
    const first = await as("admin", (tx) => createInvite(tx, actor("admin"), wsA, input({ email: e, role: "manager" })));
    const renewed = await as("admin", (tx) => renewInvite(tx, actor("admin"), wsA, first.id));
    expect(renewed.email).toBe(e);
    expect((await getInviteByToken(first.token))?.state).toBe("revoked");
    expect(await getInviteByToken(renewed.token)).toMatchObject({ state: "pending", role: "manager", workspaceName: "Invites A" });

    await as("admin", (tx) => revokeInvite(tx, actor("admin"), wsA, renewed.id));
    expect((await getInviteByToken(renewed.token))?.state).toBe("revoked");
    await expect(as("admin", (tx) => revokeInvite(tx, actor("admin"), wsA, renewed.id))).rejects.toThrow(/no longer pending/);
    await expect(as("member", (tx) => revokeInvite(tx, actor("member"), wsA, renewed.id))).rejects.toBeInstanceOf(PermissionError);
  });

  it("only the owner invites admins, and manages admin invitations (0013)", async () => {
    const e = `future-admin-${tag}@x.co`;
    await expect(as("admin", (tx) => createInvite(tx, actor("admin"), wsA, input({ email: e, role: "admin" })))).rejects.toThrow(/Only the owner can invite admins/);
    const inv = await as("owner", (tx) => createInvite(tx, actor("owner"), wsA, input({ email: e, role: "admin" })));
    expect(await getInviteByToken(inv.token)).toMatchObject({ state: "pending", role: "admin" });
    await expect(as("admin", (tx) => revokeInvite(tx, actor("admin"), wsA, inv.id))).rejects.toThrow(/Only the owner can manage admin invitations/);
    await expect(as("admin", (tx) => renewInvite(tx, actor("admin"), wsA, inv.id))).rejects.toBeInstanceOf(PermissionError);
    expect((await getInviteByToken(inv.token))?.state).toBe("pending");
    await as("owner", (tx) => revokeInvite(tx, actor("owner"), wsA, inv.id));
    expect((await getInviteByToken(inv.token))?.state).toBe("revoked");
  });

  it("an admin of another workspace can't revoke", async () => {
    const { id } = await as("admin", (tx) => createInvite(tx, actor("admin"), wsA, input({ email: `cross-${tag}@x.co` })));
    await expect(as("bOwner", (tx) => revokeInvite(tx, { userId: U.bOwner, role: "owner" }, wsA, id))).rejects.toThrow(/no longer pending/);
  });

  it("lookup returns null for unknown or malformed tokens", async () => {
    expect(await getInviteByToken(generateInviteToken().token)).toBeNull();
    expect(await getInviteByToken("not a token")).toBeNull();
  });
});

describe("accepting", () => {
  it("joins with the invited role, department and title, exactly once", async () => {
    const { token } = await as("admin", (tx) =>
      createInvite(tx, actor("admin"), wsA, input({ email: email("newbie"), role: "manager", departmentId: deptA, jobTitle: "Lead" })),
    );
    expect(await acceptInvite(session("newbie"), token)).toBe(wsA);
    const [m] = await db.select().from(workspaceMembers).where(and(eq(workspaceMembers.workspaceId, wsA), eq(workspaceMembers.userId, U.newbie)));
    expect(m).toMatchObject({ role: "manager", departmentId: deptA, jobTitle: "Lead", status: "active" });
    expect(await getInviteByToken(token)).toMatchObject({ state: "accepted" });
    expect(await reason(acceptInvite(session("newbie"), token))).toBe("accepted");
  });

  it("two concurrent accepts: one wins, one is told it was used", async () => {
    const { token } = await as("admin", (tx) => createInvite(tx, actor("admin"), wsA, input({ email: email("second") })));
    const results = await Promise.all([reason(acceptInvite(session("second"), token)), reason(acceptInvite(session("second"), token))]);
    expect(results.sort()).toEqual(["accepted", "ok"]);
    const rows = await db.select().from(workspaceMembers).where(eq(workspaceMembers.userId, U.second));
    expect(rows).toHaveLength(1);
  });

  it("refuses the wrong account, unconfirmed emails, suspended accounts and existing workspaces", async () => {
    const mk = async (k: keyof typeof U) =>
      (await as("admin", (tx) => createInvite(tx, actor("admin"), wsA, input({ email: email(k) })))).token;

    const forUnconfirmed = await mk("unconfirmed");
    expect(await reason(acceptInvite(session("bOwner"), forUnconfirmed))).toBe("wrong_email");
    // A forged session email doesn't help: the address comes from auth.users.
    expect(await reason(acceptInvite({ ...session("bOwner"), email: email("unconfirmed") }, forUnconfirmed))).toBe("wrong_email");
    expect(await reason(acceptInvite(session("unconfirmed"), forUnconfirmed))).toBe("unverified");

    expect(await reason(acceptInvite(session("banned"), await mk("banned")))).toBe("account_suspended");
    expect(await reason(acceptInvite(session("bOwner"), await mk("bOwner")))).toBe("has_workspace");
    expect(await reason(acceptInvite(session("bOwner"), "garbage"))).toBe("invalid");
    expect(await reason(acceptInvite(session("bOwner"), generateInviteToken().token))).toBe("invalid");
  });

  it("refuses expired and revoked invites, and suspended workspaces", async () => {
    const e = email("unconfirmed");
    await db.execute(sql`update auth.users set email_confirmed_at = now() where id = ${U.unconfirmed}`);
    const [pending] = await db
      .select({ id: workspaceInvites.id })
      .from(workspaceInvites)
      .where(and(eq(workspaceInvites.email, e), sql`${workspaceInvites.revokedAt} is null`));
    const renewed = await as("admin", (tx) => renewInvite(tx, actor("admin"), wsA, pending.id));

    await db.update(workspaces).set({ suspendedAt: new Date(), suspendedReason: "test" }).where(eq(workspaces.id, wsA));
    expect(await reason(acceptInvite(session("unconfirmed"), renewed.token))).toBe("workspace_suspended");
    await db.update(workspaces).set({ suspendedAt: null, suspendedReason: null }).where(eq(workspaces.id, wsA));

    await db.update(workspaceInvites).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(workspaceInvites.id, renewed.id));
    expect(await reason(acceptInvite(session("unconfirmed"), renewed.token))).toBe("expired");

    const again = await as("admin", (tx) => renewInvite(tx, actor("admin"), wsA, renewed.id));
    await as("admin", (tx) => revokeInvite(tx, actor("admin"), wsA, again.id));
    expect(await reason(acceptInvite(session("unconfirmed"), again.token))).toBe("revoked");
    expect(await db.select().from(workspaceMembers).where(eq(workspaceMembers.userId, U.unconfirmed))).toHaveLength(0);
  });

  it("an accepted invite can't be revoked or renewed through the API", async () => {
    const [used] = await db
      .select({ id: workspaceInvites.id })
      .from(workspaceInvites)
      .where(eq(workspaceInvites.acceptedBy, U.newbie));
    await expect(as("admin", (tx) => revokeInvite(tx, actor("admin"), wsA, used.id))).rejects.toThrow(/no longer pending/);
    await expect(as("admin", (tx) => renewInvite(tx, actor("admin"), wsA, used.id))).rejects.toThrow(/no longer pending/);
  });
});
