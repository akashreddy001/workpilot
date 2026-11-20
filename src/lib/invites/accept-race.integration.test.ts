// One workspace per account, even under simultaneous requests (Stage 12).
// The same person accepts invitations to two different workspaces at the
// same moment, each on its own database connection. Exactly one may succeed;
// the other must be refused with "has_workspace". Repeated several times,
// because a race only shows up some of the time.
import { randomUUID } from "node:crypto";

import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { db } from "@/db";
import * as schema from "@/db/schema";
import type { SessionUser } from "@/lib/auth/dal";

import { InviteAcceptError, acceptInvite } from "./mutations";
import { generateInviteToken } from "./tokens";

const tag = randomUUID().slice(0, 8);
const owner = randomUUID();
const ROUNDS = 5;
const people = Array.from({ length: ROUNDS }, () => randomUUID());
let wsA = "";
let wsB = "";
const clients = [1, 2].map(() => postgres(process.env.DATABASE_URL!, { prepare: false, max: 1, onnotice: () => {} }));
const conns = clients.map((c) => drizzle(c, { schema }));

const email = (id: string) => `${id}@itest.workpilot.test`;
const session = (id: string): SessionUser => ({ id, email: email(id), claims: { sub: id, role: "authenticated", aud: "authenticated" } });

beforeAll(async () => {
  for (const id of [owner, ...people]) {
    await db.execute(sql`
      insert into auth.users (instance_id, id, aud, role, email, email_confirmed_at, raw_user_meta_data, created_at, updated_at)
      values ('00000000-0000-0000-0000-000000000000', ${id}, 'authenticated', 'authenticated', ${email(id)}, now(), '{}'::jsonb, now(), now())`);
  }
  [{ id: wsA }] = await db.execute<{ id: string }>(sql`insert into public.workspaces (name, slug) values ('Race A', ${`arace-a-${tag}`}) returning id`);
  [{ id: wsB }] = await db.execute<{ id: string }>(sql`insert into public.workspaces (name, slug) values ('Race B', ${`arace-b-${tag}`}) returning id`);
  await db.execute(sql`insert into public.workspace_members (workspace_id, user_id, role) values (${wsA}::uuid, ${owner}::uuid, 'owner'), (${wsB}::uuid, ${owner}::uuid, 'owner')`);
});

afterAll(async () => {
  await Promise.all(clients.map((c) => c.end()));
  await db.execute(sql`delete from public.workspaces where id in (${wsA}::uuid, ${wsB}::uuid)`);
  for (const id of [owner, ...people]) await db.execute(sql`delete from auth.users where id = ${id}::uuid`);
});

async function invite(workspaceId: string, person: string) {
  const { token, tokenHash } = generateInviteToken();
  await db.execute(sql`insert into public.workspace_invites (workspace_id, email, role, token_hash, invited_by, expires_at)
    values (${workspaceId}::uuid, ${email(person)}, 'member', ${tokenHash}, ${owner}::uuid, now() + interval '1 day')`);
  return token;
}

describe("accepting two invitations at once", () => {
  it("leaves the account in exactly one workspace, every time", async () => {
    for (const person of people) {
      const [ta, tb] = [await invite(wsA, person), await invite(wsB, person)];
      const results = await Promise.allSettled([
        acceptInvite(session(person), ta, conns[0] as unknown as typeof db),
        acceptInvite(session(person), tb, conns[1] as unknown as typeof db),
      ]);
      const ok = results.filter((r) => r.status === "fulfilled").length;
      const refused = results.filter((r) => r.status === "rejected" && r.reason instanceof InviteAcceptError && r.reason.reason === "has_workspace").length;
      const [{ n }] = await db.execute<{ n: number }>(sql`select count(*)::int as n from public.workspace_members where user_id = ${person}::uuid`);
      expect({ ok, refused, memberships: n }).toEqual({ ok: 1, refused: 1, memberships: 1 });
    }
  });
});
