import "server-only";

import { createClient as createSupabaseClient } from "@supabase/supabase-js";
import { eq, sql } from "drizzle-orm";

import { db } from "@/db";
import type { RlsTx } from "@/db/rls";
import { users } from "@/db/schema";
import { getSupabaseEnv } from "@/lib/supabase/env";

/** Update your own display name. Runs under RLS (users_update_self). */
export async function updateOwnName(tx: RlsTx, userId: string, name: string): Promise<void> {
  const rows = await tx.update(users).set({ name }).where(eq(users.id, userId)).returning({ id: users.id });
  if (rows.length !== 1) throw new Error("Profile not found.");
}

/** Turn your own task emails on or off. Runs under RLS (users_update_self; column grant from 0022). */
export async function setOwnEmailNotifications(tx: RlsTx, userId: string, on: boolean): Promise<void> {
  const rows = await tx.update(users).set({ emailNotifications: on }).where(eq(users.id, userId)).returning({ id: users.id });
  if (rows.length !== 1) throw new Error("Profile not found.");
}

/**
 * Whether you get task emails. The column isn't readable through RLS (users
 * columns are granted one by one, and colleagues needn't see this), so it's
 * read on the server connection, for the signed-in user's own id only.
 */
export async function getOwnEmailNotifications(userId: string, conn: typeof db = db): Promise<boolean> {
  const [row] = await conn.select({ on: users.emailNotifications }).from(users).where(eq(users.id, userId)).limit(1);
  return row?.on ?? true;
}

/** Your own profile row (under RLS). */
export async function getOwnProfile(tx: RlsTx, userId: string) {
  const [row] = await tx
    // Emails aren't readable as a column (migration 0018); yours comes from the function.
    .select({ name: users.name, email: sql<string>`private.visible_email(${users.id})`, createdAt: users.createdAt })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);
  return row ?? null;
}

/** How many live sessions (signed-in browsers/devices) this account has. */
export async function countLiveSessions(userId: string, conn: typeof db = db): Promise<number> {
  const [row] = await conn.execute<{ n: number }>(sql`
    select count(*)::int as n from auth.sessions
    where user_id = ${userId}::uuid and (not_after is null or not_after > now())`);
  return Number(row?.n ?? 0);
}

/**
 * Check a password without touching the caller's cookies: sign in on a
 * throwaway client, then immediately revoke that extra session.
 * Supabase Auth rate-limits these attempts.
 */
export async function verifyPassword(email: string, password: string): Promise<boolean> {
  const { url, publishableKey } = getSupabaseEnv();
  const client = createSupabaseClient(url, publishableKey, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });
  const { data, error } = await client.auth.signInWithPassword({ email, password });
  if (error || !data.session) return false;
  await client.auth.signOut({ scope: "local" }); // revokes only this throwaway session
  return true;
}
