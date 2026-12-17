import "server-only";

import { redirect } from "next/navigation";
import { connection } from "next/server";
import { cache } from "react";

import { createClient } from "@/lib/supabase/server";

import { isSessionLive } from "./session";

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

type SessionState =
  | { status: "signed_in"; user: SessionUser }
  | { status: "signed_out" }
  /** Valid token, but its session was revoked or the user deleted/banned. */
  | { status: "revoked" };

/**
 * The token's verified claims, memoized per request. The signature is valid,
 * but the session may have been revoked since: only getSessionState() and
 * requireUser() say who is signed in.
 */
export const getVerifiedClaims = cache(async () => {
  // Always verify at request time. With Partial Prefetching, cookie reads can
  // run while prerendering the app shell, and token checks use Date.now().
  await connection();
  const supabase = await createClient();
  const { data, error } = await supabase.auth.getClaims();
  return error || !data?.claims?.sub ? null : data.claims;
});

// Verified current session, memoized per request.
export const getSessionState = cache(async (): Promise<SessionState> => {
  const verified = await getVerifiedClaims();
  if (!verified) return { status: "signed_out" };
  const claims = verified as Record<string, unknown>;
  // The signature only proves the token was issued; check it wasn't revoked since.
  if (!(await isSessionLive(verified.sub, claims.session_id))) return { status: "revoked" };
  return {
    status: "signed_in",
    user: {
      id: verified.sub,
      email: typeof verified.email === "string" ? verified.email : null,
      claims,
    },
  };
});

// Verified current user, or null when signed out (or the session was revoked).
export async function getSessionUser(): Promise<SessionUser | null> {
  const state = await getSessionState();
  return state.status === "signed_in" ? state.user : null;
}

// Use in pages, Server Actions and Route Handlers that need a signed-in user.
export async function requireUser(): Promise<SessionUser> {
  const state = await getSessionState();
  // A revoked session still has cookies, which would bounce /login back to the
  // app; /auth/signout clears them first.
  if (state.status === "revoked") redirect("/auth/signout");
  if (state.status === "signed_out") redirect("/login");
  return state.user;
}
