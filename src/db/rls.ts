import "server-only";

import { sql } from "drizzle-orm";

import type { SessionUser } from "@/lib/auth/dal";

import { db } from "./index";

export type RlsTx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/**
 * Run database work AS the signed-in user, so Supabase RLS policies apply to
 * the app's own queries (not only to direct API access).
 *
 * Inside one transaction it:
 *   1. sets request.jwt.claims to the user's VERIFIED claims (from getClaims),
 *      which is what auth.uid() reads, and
 *   2. switches to the `authenticated` role,
 * both with LOCAL scope, so they end with the transaction and can't leak to
 * other requests sharing the pooled connection.
 *
 * Use this for all workspace data (projects, tasks, comments, members,
 * departments). The privileged `db` connection is reserved for:
 *   - resolving the user's own access (memberships, suspension), which must
 *     work even when RLS would hide a suspended workspace
 *   - onboarding (creating a workspace + owner atomically)
 *   - Super Admin actions, always via withAdminAudit()
 */
export async function withRls<T>(
  user: SessionUser,
  run: (tx: RlsTx) => Promise<T>,
): Promise<T> {
  if (user.claims.sub !== user.id) {
    throw new Error("withRls: claims don't match the session user");
  }
  return db.transaction(async (tx) => {
    // One statement, so one round trip; setting "role" locally is SET LOCAL ROLE.
    // Awaited, so nothing can run before the switch.
    await tx.execute(
      sql`select set_config('request.jwt.claims', ${JSON.stringify(user.claims)}, true), set_config('role', 'authenticated', true)`,
    );
    return run(tx);
  });
}
