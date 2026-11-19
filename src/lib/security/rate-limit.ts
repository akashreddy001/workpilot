import "server-only";

import { sql } from "drizzle-orm";

import type { RlsTx } from "@/db/rls";
import { UserFacingError } from "@/lib/people/mutations";

import { LIMITS, exceeded, type LimitKind } from "./limits";

export { LIMITS, failedLoginGuard, type LimitKind } from "./limits";

// Rate limits for things people create, enforced by counting the caller's own
// recent rows in the tables that already exist (no extra storage, and it works
// across every server instance because the database is shared). Runs inside
// the same RLS transaction as the write, so it only ever counts your own rows.
//
// Sign-in, sign-up and password-reset emails are rate limited by Supabase Auth
// itself (per IP and per address); failedLoginGuard in limits.ts adds an extra,
// best-effort layer on failed sign-ins.

// The table and "who created it" column for each kind. Fixed identifiers only
// (never user input), so building them into SQL is safe.
const SOURCES: Record<LimitKind, { table: string; owner: string }> = {
  comment: { table: "public.task_comments", owner: "author_id" },
  task: { table: "public.tasks", owner: "reporter_id" },
  upload: { table: "public.task_attachments", owner: "uploaded_by" },
  invite: { table: "public.workspace_invites", owner: "invited_by" },
};

/** Throws a friendly UserFacingError when the caller has hit a limit for `kind`. */
export async function enforceRateLimit(tx: RlsTx, kind: LimitKind, userId: string): Promise<void> {
  const hit = exceeded(LIMITS[kind], await recentCounts(tx, kind, userId));
  if (hit) throw new UserFacingError(hit.message);
}

/** The caller's own recent rows for `kind`, one count per window (same order as LIMITS[kind]). */
export async function recentCounts(tx: RlsTx, kind: LimitKind, userId: string): Promise<number[]> {
  const limits = LIMITS[kind];
  const { table, owner } = SOURCES[kind];
  const longest = Math.max(...limits.map((l) => l.seconds));
  const counts = sql.join(
    // Each count gets its own name: unnamed they'd all be "count", and the
    // driver would keep only the last one.
    limits.map((l, i) => sql`count(*) filter (where created_at > now() - make_interval(secs => ${l.seconds}))::int as ${sql.raw(`c${i}`)}`),
    sql`, `,
  );
  const [row] = await tx.execute<Record<string, number>>(sql`
    select ${counts}
    from ${sql.raw(table)}
    where ${sql.raw(owner)} = ${userId}::uuid
      and created_at > now() - make_interval(secs => ${longest})`);
  return limits.map((_, i) => Number(row?.[`c${i}`] ?? 0));
}
