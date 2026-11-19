import { randomUUID } from "node:crypto";

import { eq, inArray, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { db } from "@/db";
import { workspaces } from "@/db/schema";
import type { SessionUser } from "@/lib/auth/dal";

import { WorkspaceCreationClosedError, createWorkspaceWithOwner, isWorkspaceCreationOpen } from "./workspaces";

// Finding F1: once a workspace exists, new ones can't be created (unless
// NEW_WORKSPACES=open). The dev database always holds at least one workspace
// (the owner's, plus this test's own), so "first-only" must refuse here.

const userId = randomUUID();
const user: SessionUser = { id: userId, email: `wsgate-${userId.slice(0, 8)}@itest.workpilot.test`, claims: { sub: userId, role: "authenticated" } };
const slugs = [`wsgate-a-${userId.slice(0, 8)}`, `wsgate-b-${userId.slice(0, 8)}`];

beforeAll(async () => {
  await db.execute(sql`insert into auth.users (instance_id, id, aud, role, email, raw_user_meta_data, created_at, updated_at)
    values ('00000000-0000-0000-0000-000000000000', ${userId}, 'authenticated', 'authenticated', ${user.email}, ${JSON.stringify({ name: "Gate" })}::jsonb, now(), now())`);
});

afterAll(async () => {
  await db.delete(workspaces).where(inArray(workspaces.slug, slugs));
  await db.execute(sql`delete from auth.users where id = ${userId}`);
});

describe("workspace creation gate", () => {
  it("open mode creates a workspace (development setting)", async () => {
    expect(await isWorkspaceCreationOpen("open")).toBe(true);
    const ws = await createWorkspaceWithOwner(user, { name: "Gate A", slug: slugs[0] }, "open");
    expect(ws.slug).toBe(slugs[0]);
  });

  it("first-only mode refuses once any workspace exists, and creates nothing", async () => {
    expect(await isWorkspaceCreationOpen("first-only")).toBe(false);
    await expect(createWorkspaceWithOwner(user, { name: "Gate B", slug: slugs[1] }, "first-only")).rejects.toBeInstanceOf(
      WorkspaceCreationClosedError,
    );
    expect(await db.select().from(workspaces).where(eq(workspaces.slug, slugs[1]))).toHaveLength(0);
  });
});
