import { randomBytes, randomUUID } from "node:crypto";

import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { db } from "@/db";
import { withRls } from "@/db/rls";
import { users } from "@/db/schema";
import type { SessionUser } from "@/lib/auth/dal";

import { countLiveSessions, getOwnProfile, updateOwnName, verifyPassword } from "./account";

const me = randomUUID();
const other = randomUUID();
const email = `acct-${me.slice(0, 8)}@itest.workpilot.test`;
const password = randomBytes(18).toString("base64url");
const session = (id: string): SessionUser => ({ id, email: null, claims: { sub: id, role: "authenticated" } });

beforeAll(async () => {
  const [ext] = await db.execute<{ s: string }>(sql`select n.nspname as s from pg_proc p join pg_namespace n on n.oid = p.pronamespace where p.proname = 'crypt' limit 1`);
  const crypt = sql.raw(`"${ext.s}".crypt`);
  const salt = sql.raw(`"${ext.s}".gen_salt('bf')`);
  await db.execute(sql`
    insert into auth.users (instance_id, id, aud, role, email, encrypted_password, email_confirmed_at, raw_app_meta_data, raw_user_meta_data, created_at, updated_at, confirmation_token, recovery_token, email_change_token_new, email_change)
    values ('00000000-0000-0000-0000-000000000000', ${me}, 'authenticated', 'authenticated', ${email}, ${crypt}(${password}, ${salt}), now(),
            '{"provider":"email","providers":["email"]}', '{"name":"Acct Me"}', now(), now(), '', '', '', '')`);
  await db.execute(sql`insert into auth.identities (provider_id, user_id, identity_data, provider, created_at, updated_at)
    values (${me}, ${me}, ${JSON.stringify({ sub: me, email, email_verified: true })}::jsonb, 'email', now(), now())`);
  await db.execute(sql`insert into auth.users (instance_id, id, aud, role, email, raw_user_meta_data, created_at, updated_at)
    values ('00000000-0000-0000-0000-000000000000', ${other}, 'authenticated', 'authenticated', ${`acct-${other.slice(0, 8)}@itest.workpilot.test`}, '{"name":"Acct Other"}'::jsonb, now(), now())`);
});

afterAll(async () => {
  await db.execute(sql`delete from auth.users where id in (${me}, ${other})`);
});

describe("profile", () => {
  it("you can rename yourself", async () => {
    await withRls(session(me), (tx) => updateOwnName(tx, me, "Ada Renamed"));
    expect((await withRls(session(me), (tx) => getOwnProfile(tx, me)))?.name).toBe("Ada Renamed");
  });

  it("RLS stops renaming anyone else, even when called directly", async () => {
    await expect(withRls(session(me), (tx) => updateOwnName(tx, other, "Hijacked"))).rejects.toThrow();
    const [row] = await db.select({ name: users.name }).from(users).where(eq(users.id, other));
    expect(row.name).toBe("Acct Other");
  });
});

describe("password check and sessions", () => {
  it("verifies the password without leaving an extra session behind", async () => {
    expect(await countLiveSessions(me)).toBe(0);
    expect(await verifyPassword(email, "definitely-wrong-password")).toBe(false);
    expect(await verifyPassword(email, password)).toBe(true);
    expect(await countLiveSessions(me)).toBe(0);
  });

  it("counts only live sessions", async () => {
    await db.execute(sql`insert into auth.sessions (id, user_id, created_at, updated_at, not_after) values
      (gen_random_uuid(), ${me}, now(), now(), null),
      (gen_random_uuid(), ${me}, now(), now(), now() - interval '1 minute')`);
    expect(await countLiveSessions(me)).toBe(1);
  });
});
