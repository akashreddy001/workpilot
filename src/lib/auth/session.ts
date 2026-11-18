import "server-only";

import { sql } from "drizzle-orm";

import { db } from "@/db";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Is the session behind a verified token still live?
 *
 * Supabase signs access tokens with an asymmetric key, so getClaims() checks
 * them locally and a token stays valid for its whole lifetime (1h), even after
 * the session was revoked ("sign out everywhere", password reset, a Super
 * Admin suspension) or the user was deleted. This asks the auth tables
 * directly, on the server's privileged connection:
 *   - the session exists, belongs to this user and isn't past not_after
 *   - the user isn't deleted (soft or hard) or banned
 * Tokens without a session id are not accepted.
 */
export async function isSessionLive(userId: string, sessionId: unknown, conn: typeof db = db): Promise<boolean> {
  if (typeof sessionId !== "string" || !UUID_RE.test(sessionId) || !UUID_RE.test(userId)) return false;
  const rows = await conn.execute<{ ok: number }>(sql`
    select 1 as ok
    from auth.sessions s
    join auth.users u on u.id = s.user_id
    where s.id = ${sessionId}::uuid
      and s.user_id = ${userId}::uuid
      and (s.not_after is null or s.not_after > now())
      and u.deleted_at is null
      and (u.banned_until is null or u.banned_until <= now())
    limit 1`);
  return rows.length === 1;
}
