import { randomUUID } from "node:crypto";

import { eq, inArray, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { SessionUser } from "@/lib/auth/dal";

import { db } from "./index";
import { withRls } from "./rls";
import { departments, projects, taskComments, tasks, workspaceMembers, workspaces } from "./schema";

// Real-database checks for withRls(): queries run as the user, RLS applies,
// and nothing leaks onto the pooled connection afterwards.

const tag = randomUUID().slice(0, 8);
const ids = { alice: randomUUID(), bob: randomUUID() };
let wsA = "";
let wsB = "";

const asUser = (id: string): SessionUser => ({
  id,
  email: `${id}@itest.workpilot.test`,
  claims: { sub: id, role: "authenticated", aud: "authenticated" },
});

beforeAll(async () => {
  for (const id of Object.values(ids)) {
    await db.execute(sql`
      insert into auth.users (instance_id, id, aud, role, email, created_at, updated_at)
      values ('00000000-0000-0000-0000-000000000000', ${id}, 'authenticated', 'authenticated',
              ${`${id}@itest.workpilot.test`}, now(), now())`);
  }
  const [a] = await db.insert(workspaces).values({ name: "itest A", slug: `itest-a-${tag}` }).returning();
  const [b] = await db.insert(workspaces).values({ name: "itest B", slug: `itest-b-${tag}` }).returning();
  wsA = a.id;
  wsB = b.id;
  await db.insert(workspaceMembers).values([
    { workspaceId: wsA, userId: ids.alice, role: "owner" },
    { workspaceId: wsB, userId: ids.bob, role: "owner" },
  ]);
  await db.insert(projects).values([
    { workspaceId: wsA, key: "A", name: "Alice project" },
    { workspaceId: wsB, key: "B", name: "Bob project" },
  ]);
});

afterAll(async () => {
  // Deleting workspaces cascades to members and projects.
  await db.delete(workspaces).where(inArray(workspaces.id, [wsA, wsB].filter(Boolean)));
  await db.execute(sql`delete from auth.users where id in (${ids.alice}, ${ids.bob})`);
});

describe("withRls", () => {
  it("runs as the authenticated role with the user's id", async () => {
    const [row] = await withRls(asUser(ids.alice), (tx) =>
      tx.execute<{ role: string; uid: string }>(sql`select current_user as role, auth.uid()::text as uid`),
    );
    expect(row.role).toBe("authenticated");
    expect(row.uid).toBe(ids.alice);
  });

  it("has switched before any query runs, however many start together", async () => {
    const rows = await withRls(asUser(ids.alice), (tx) =>
      Promise.all(
        Array.from({ length: 12 }, async (_, i) => {
          // Half carry a value and half don't: the driver sends those differently.
          const q = i % 2 ? sql`select current_user as role, auth.uid()::text as uid, ${"x"}::text as v` : sql`select current_user as role, auth.uid()::text as uid`;
          const [row] = await tx.execute<{ role: string; uid: string }>(q);
          return row;
        }),
      ),
    );
    expect(new Set(rows.map((r) => `${r.role} ${r.uid}`))).toEqual(new Set([`authenticated ${ids.alice}`]));
  });

  it("goes back to the connection's own role, also after an error", async () => {
    await withRls(asUser(ids.alice), (tx) => tx.execute(sql`select 1 / 0`)).catch(() => {});
    const [row] = await db.execute<{ role: string; claims: string | null }>(sql`select current_user as role, current_setting('request.jwt.claims', true) as claims`);
    expect(row.role).not.toBe("authenticated");
    expect(row.claims || "").toBe("");
  });

  it("only returns the user's own workspace data", async () => {
    const seen = await withRls(asUser(ids.alice), (tx) =>
      tx.select({ name: projects.name }).from(projects),
    );
    expect(seen.map((p) => p.name)).toEqual(["Alice project"]);
  });

  it("can't write into another workspace", async () => {
    await expect(
      withRls(asUser(ids.alice), (tx) =>
        tx.insert(projects).values({ workspaceId: wsB, key: "X", name: "Intrusion" }),
      ),
    ).rejects.toThrow();
    const intruded = await db.select().from(projects).where(eq(projects.name, "Intrusion"));
    expect(intruded).toHaveLength(0);
  });

  it("doesn't leak role or identity onto the pooled connection afterwards", async () => {
    // The pool has exactly one connection here (DB_POOL_MAX=1), so this next
    // privileged query runs on the same connection withRls just used.
    const before = await db.execute<{ pid: number }>(sql`select pg_backend_pid() as pid`);
    await withRls(asUser(ids.alice), (tx) => tx.execute(sql`select 1`));
    const [row] = await db.execute<{ role: string; claims: string | null; pid: number }>(
      sql`select current_user as role, current_setting('request.jwt.claims', true) as claims, pg_backend_pid() as pid`,
    );
    expect(row.pid).toBe(before[0].pid);
    expect(row.role).toBe("postgres");
    expect(row.claims ?? "").toBe("");
  });

  it("doesn't leak after an error either", async () => {
    await withRls(asUser(ids.alice), async (tx) => {
      await tx.execute(sql`select 1`);
      throw new Error("boom");
    }).catch(() => {});
    const [row] = await db.execute<{ role: string }>(sql`select current_user as role`);
    expect(row.role).toBe("postgres");
  });

  // Regression for the 0005 amendment: Drizzle's insert() lists every column
  // (DEFAULT for unset ones), which column-level INSERT grants used to reject.
  it("supports real Drizzle inserts and updates under RLS", async () => {
    const result = await withRls(asUser(ids.alice), async (tx) => {
      const [project] = await tx
        .insert(projects)
        .values({ workspaceId: wsA, key: "DZ", name: "Drizzle project", ownerId: ids.alice })
        .returning({ id: projects.id, taskSeq: projects.taskSeq });
      const [t1] = await tx
        .insert(tasks)
        .values({ projectId: project.id, title: "First", reporterId: ids.alice })
        .returning({ id: tasks.id, number: tasks.number, createdAt: tasks.createdAt });
      const [t2] = await tx
        .insert(tasks)
        .values({ projectId: project.id, title: "Second", reporterId: ids.alice, number: 999 })
        .returning({ number: tasks.number });
      await tx.insert(taskComments).values({ taskId: t1.id, authorId: ids.alice, body: "hello" });
      const [dept] = await tx
        .insert(departments)
        .values({ workspaceId: wsA, name: "Engineering" })
        .returning({ id: departments.id });
      await tx
        .update(workspaceMembers)
        .set({ jobTitle: "Founder", departmentId: dept.id })
        .where(eq(workspaceMembers.userId, ids.alice));
      return { project, t1, t2 };
    });
    expect(result.project.taskSeq).toBe(0);
    expect(result.t1.number).toBe(1);
    expect(result.t2.number).toBe(2); // the client's 999 was replaced

    // A later update (new transaction) bumps updated_at via the trigger.
    await new Promise((r) => setTimeout(r, 20));
    const [updated] = await withRls(asUser(ids.alice), (tx) =>
      tx
        .update(tasks)
        .set({ status: "in_progress" })
        .where(eq(tasks.id, result.t1.id))
        .returning({ createdAt: tasks.createdAt, updatedAt: tasks.updatedAt }),
    );
    expect(updated.updatedAt.getTime()).toBeGreaterThan(updated.createdAt.getTime());
  });

  it("refuses claims that don't match the session user", async () => {
    const forged: SessionUser = { ...asUser(ids.alice), claims: { sub: ids.bob, role: "authenticated" } };
    await expect(withRls(forged, async () => 1)).rejects.toThrow(/claims/);
  });
});
