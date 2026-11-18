import "server-only";

import { redirect } from "next/navigation";
import { connection } from "next/server";
import { cache } from "react";

import { createClient } from "@/lib/supabase/server";

export type SessionUser = {
  id: string;
  email: string | null;
  /**
   * The verified JWT claims (signature checked by getClaims). Used by withRls()
   * to run database queries as this user, so RLS applies. Never sent to the
   * browser.
   */
  claims: Record<string, unknown>;
};

// Verified current user (JWT checked by getClaims), or null when signed out.
export const getSessionUser = cache(async (): Promise<SessionUser | null> => {
  // Always verify at request time. With Partial Prefetching, cookie reads can
  // run while prerendering the app shell, and token checks use Date.now().
  await connection();
  const supabase = await createClient();
  const { data, error } = await supabase.auth.getClaims();
  if (error || !data?.claims?.sub) return null;
  return {
    id: data.claims.sub,
    email: typeof data.claims.email === "string" ? data.claims.email : null,
    claims: data.claims as Record<string, unknown>,
  };
});

// Use in pages, Server Actions and Route Handlers that need a signed-in user.
export async function requireUser(): Promise<SessionUser> {
  const user = await getSessionUser();
  if (!user) redirect("/login");
  return user;
}
