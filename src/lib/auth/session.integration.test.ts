import { randomUUID } from "node:crypto";

import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { db } from "@/db";

import { isSessionLive } from "./session";

const user = randomUUID();
const other = randomUUID();
const live = randomUUID();
const expired = randomUUID();
const othersSession = randomUUID();

beforeAll(async () => {
  for (const id of [user, other]) {
    await db.execute(sql`
      insert into auth.users (instance_id, id, aud, role, email, created_at, updated_at)
      values ('00000000-0000-0000-0000-000000000000', ${id}, 'authenticated', 'authenticated', ${`${id}@itest.workpilot.test`}, now(), now())`);
  }
  await db.execute(sql`
    insert into auth.sessions (id, user_id, created_at, updated_at, not_after) values
      (${live}, ${user}, now(), now(), null),
      (${expired}, ${user}, now(), now(), now() - interval '1 minute'),
      (${othersSession}, ${other}, now(), now(), null)`);
});

afterAll(async () => {
  await db.execute(sql`delete from auth.users where id in (${user}, ${other})`);
});

describe("isSessionLive", () => {
  it("accepts a live session of the same user", async () => {
    expect(await isSessionLive(user, live)).toBe(true);
  });

  it("rejects missing, malformed, expired and someone else's sessions", async () => {
    expect(await isSessionLive(user, undefined)).toBe(false);
    expect(await isSessionLive(user, "not-a-uuid")).toBe(false);
    expect(await isSessionLive(user, randomUUID())).toBe(false);
    expect(await isSessionLive(user, expired)).toBe(false);
    expect(await isSessionLive(user, othersSession)).toBe(false);
  });

  it("rejects banned and soft-deleted users", async () => {
    await db.execute(sql`update auth.users set banned_until = now() + interval '1 day' where id = ${user}`);
    expect(await isSessionLive(user, live)).toBe(false);
    await db.execute(sql`update auth.users set banned_until = null, deleted_at = now() where id = ${user}`);
    expect(await isSessionLive(user, live)).toBe(false);
    await db.execute(sql`update auth.users set deleted_at = null where id = ${user}`);
    expect(await isSessionLive(user, live)).toBe(true);
  });

  it("rejects a revoked session and a deleted user", async () => {
    await db.execute(sql`delete from auth.sessions where id = ${live}`);
    expect(await isSessionLive(user, live)).toBe(false);
    await db.execute(sql`delete from auth.users where id = ${other}`);
    expect(await isSessionLive(other, othersSession)).toBe(false);
  });
});
